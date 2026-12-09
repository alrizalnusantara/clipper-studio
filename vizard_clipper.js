const fs = require('fs');
const path = require('path');

const API_BASE = 'https://elb-api.vizard.ai/hvizard-server-front/open-api/v1';

// Load .env if present
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

const API_KEY = process.env.VIZARDAI_API_KEY;
const videoUrl = process.argv[2];
const lang = process.argv[3] || 'id'; // 'id', 'en', or 'auto'
const maxDownload = Number(process.argv[4] || 5);

if (!API_KEY) {
  console.error('ERROR: VIZARDAI_API_KEY belum diset. Simpan di .env atau environment variable.');
  process.exit(1);
}
if (!videoUrl) {
  console.error('Usage: node vizard_clipper.js <youtube_or_video_url> [lang=id] [maxDownload=5]');
  process.exit(1);
}

function detectVideoType(url) {
  if (/youtube\.com|youtu\.be/i.test(url)) return 2;
  if (/drive\.google\.com/i.test(url)) return 3;
  if (/vimeo\.com/i.test(url)) return 4;
  if (/twitch\.tv/i.test(url)) return 6;
  return 1; // direct mp4/mov URL
}

async function createProject() {
  const payload = {
    lang,
    preferLength: [2], // 30-60s (ideal for YouTube Shorts)
    videoUrl,
    videoType: detectVideoType(videoUrl),
    ratioOfClip: 1, // 9:16 vertical
    removeSilenceSwitch: 1
  };

  console.log('Submitting video to Vizard.ai API...', payload);
  const res = await fetch(`${API_BASE}/project/create`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'VIZARDAI_API_KEY': API_KEY
    },
    body: JSON.stringify(payload)
  });

  const data = await res.json();
  if (!res.ok || (data.code && data.code !== 2000 && !data.projectId)) {
    throw new Error(`Vizard create failed: ${JSON.stringify(data)}`);
  }
  console.log(`Project created! projectId = ${data.projectId}`);
  return data.projectId;
}

async function pollProject(projectId) {
  const maxAttempts = 60; // up to ~30 min at 30s intervals
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await fetch(`${API_BASE}/project/query/${projectId}`, {
      method: 'GET',
      headers: { 'VIZARDAI_API_KEY': API_KEY }
    });
    const data = await res.json();

    if (data.code === 2000 && Array.isArray(data.videos)) {
      console.log(`Processing complete! Found ${data.videos.length} viral clips.`);
      return data;
    }
    if (data.code && data.code >= 4000) {
      throw new Error(`Vizard processing failed: ${JSON.stringify(data)}`);
    }

    console.log(`[Attempt ${attempt}/${maxAttempts}] Still processing (code=${data.code})... waiting 20s`);
    await new Promise((r) => setTimeout(r, 20000));
  }
  throw new Error('Timed out waiting for Vizard.ai project.');
}

async function downloadFile(url, destPath) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to download ${url}: ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buf);
}

async function main() {
  const projectId = await createProject();
  const result = await pollProject(projectId);

  const outDir = path.join(__dirname, 'output', `vizard_${projectId}`);
  fs.mkdirSync(outDir, { recursive: true });

  // Sort by viralScore descending if available
  const sorted = [...result.videos].sort((a, b) => (Number(b.viralScore) || 0) - (Number(a.viralScore) || 0));
  const selected = sorted.slice(0, maxDownload);

  const summary = [];
  for (let i = 0; i < selected.length; i++) {
    const v = selected[i];
    const safeName = `clip_${String(i + 1).padStart(2, '0')}_${v.videoId || i}.mp4`;
    const dest = path.join(outDir, safeName);
    console.log(`Downloading ${safeName} (${v.title || 'Untitled'})...`);
    await downloadFile(v.videoUrl, dest);
    summary.push({
      file: dest,
      title: v.title || '',
      viralScore: v.viralScore || null,
      viralReason: v.viralReason || '',
      durationSec: v.videoMsDuration ? Number((v.videoMsDuration / 1000).toFixed(1)) : null,
      transcript: v.transcript || ''
    });
  }

  fs.writeFileSync(
    path.join(outDir, 'clips_metadata.json'),
    JSON.stringify({ projectId, shareLink: result.shareLink || '', clips: summary }, null, 2),
    'utf8'
  );
  console.log(`\nDONE! Downloaded ${summary.length} clips to ${outDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
