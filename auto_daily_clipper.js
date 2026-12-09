const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const DEPS_DIR = process.env.CLIPPER_DEPS_DIR || (
  process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'clipper-studio-deps')
    : path.join(os.tmpdir(), 'clipper-studio-deps')
);
const YTDLP_BIN = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
const YTDLP = fs.existsSync(path.join(DEPS_DIR, YTDLP_BIN))
  ? path.join(DEPS_DIR, YTDLP_BIN)
  : 'yt-dlp';

const CALENDAR_PATH = path.join(__dirname, 'content_calendar.json');
const CHANNELS_PATH = path.join(__dirname, 'target_channels.json');
const HISTORY_PATH = path.join(__dirname, 'clipped_history.json');

const MAX_CLIPS = Math.max(1, Math.min(4, Number(process.env.MAX_CLIPS || 2)));
const DRY_RUN = String(process.env.DRY_RUN || '').toLowerCase() === 'true';

function loadJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function saveJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function runCmd(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: __dirname,
    encoding: 'utf8',
    stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    maxBuffer: 25 * 1024 * 1024
  });
}

function extractVideoId(url) {
  const m = String(url || '').match(/(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

function searchCandidateVideo(query, clippedIds) {
  const args = [
    '--js-runtimes', 'node',
    '--dump-json',
    '--flat-playlist',
    '--no-warnings'
  ];
  if (process.env.YT_COOKIES_FILE && fs.existsSync(process.env.YT_COOKIES_FILE)) {
    args.push('--cookies', process.env.YT_COOKIES_FILE);
  }
  args.push(`ytsearch10:${query}`);

  const out = runCmd(YTDLP, args, { capture: true });
  const lines = out.split(/\r?\n/).filter(Boolean);

  for (const line of lines) {
    let item;
    try { item = JSON.parse(line); } catch { continue; }
    const id = item.id;
    const dur = Number(item.duration || 0);
    if (!id || clippedIds.has(id)) continue;
    // Prefer standard videos between 4 minutes and 60 minutes (skip Shorts & super-long VODs)
    if (dur >= 240 && dur <= 3600) {
      return {
        videoId: id,
        url: `https://www.youtube.com/watch?v=${id}`,
        title: item.title || '',
        channel: item.channel || item.uploader || '',
        durationSec: dur
      };
    }
  }
  return null;
}

async function selectViralClipsWithGemini({ videoInfo, categoryKey, transcriptText, maxClips }) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY belum di-set di environment / GitHub Secrets.');
  }

  // Keep transcript within safe prompt budget (~45k chars)
  const trimmedTranscript = transcriptText.length > 45000
    ? transcriptText.slice(0, 45000) + '\n... [truncated]'
    : transcriptText;

  const defaultStyle = categoryKey === 'podcast_id' ? 'center' : 'blur';
  const youtubeCategory = categoryKey === 'streamer_gamer' ? '20' : '22';

  const prompt = `Kamu adalah editor YouTube Shorts viral profesional Indonesia.
Analisis transkrip video YouTube berikut dan pilih TEPAT ${maxClips} segmen paling viral untuk dijadikan YouTube Shorts (durasi tiap klip 30-55 detik).

Info Video:
- Judul: ${videoInfo.title}
- Channel Sumber: ${videoInfo.channel}
- Kategori: ${categoryKey}

Aturan Wajib:
1. Setiap segmen HARUS punya hook kuat di 3 detik pertama (fakta mengejutkan, punchline lucu, pernyataan kontroversial/penasaran, atau klimaks cerita).
2. Timestamp start dan end (dalam detik, angka desimal boleh) HARUS diambil akurat dari transkrip dan berdurasi antara 30 sampai 55 detik.
3. Antar klip TIDAK BOLEH overlap timestamp-nya.
4. Judul harus bahasa Indonesia yang click-worthy, maksimal 90 karakter, dan diakhiri #shorts.
5. Deskripsi bahasa Indonesia singkat (2-3 kalimat), ajakan komentar (CTA), cantumkan "Sumber: ${videoInfo.channel || 'YouTube'}", dan 4-6 hashtag relevan.
6. Style visual: gunakan "${defaultStyle}" (atau "center" jika talking-head/podcast, "blur" jika gameplay/animasi widescreen).

Kembalikan HANYA JSON valid dengan struktur:
{
  "clips": [
    {
      "start": 66.0,
      "end": 108.5,
      "style": "${defaultStyle}",
      "title": "Judul Viral Indonesia Maks 90 Karakter #shorts",
      "description": "Deskripsi singkat...\\n\\nSumber: ${videoInfo.channel || 'YouTube'}\\n\\n#shorts #youtubeshorts",
      "tags": "tag1,tag2,tag3,shorts,youtubeshorts",
      "category": "${youtubeCategory}",
      "reason": "Alasan singkat kenapa segmen ini viral"
    }
  ]
}

TRANSKRIP:
${trimmedTranscript}`;

  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.4
      }
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API error (${res.status}): ${errText}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error('Gemini API mengembalikan respons kosong.');

  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed.clips) || parsed.clips.length === 0) {
    throw new Error('Gemini API tidak mengembalikan array clips.');
  }

  return parsed.clips.slice(0, maxClips).map((c) => {
    const start = Math.max(0, Number(c.start));
    let end = Number(c.end);
    if (!Number.isFinite(end) || end - start < 20) end = start + 40;
    if (end - start > 58) end = start + 55;
    return {
      start: Number(start.toFixed(1)),
      end: Number(end.toFixed(1)),
      style: c.style === 'center' ? 'center' : 'blur',
      title: String(c.title || 'Klip Viral #shorts').slice(0, 100),
      description: String(c.description || ''),
      tags: String(c.tags || 'shorts,youtubeshorts,viral'),
      category: String(c.category || youtubeCategory),
      reason: String(c.reason || '')
    };
  });
}

function getNextOpenSlots(calendar, count) {
  const occupied = new Set((calendar.slots || []).map((s) => s.publishAt));
  // Start checking from tomorrow in WIB (UTC+7) so publishAt is always safely in the future
  const nowWibMs = Date.now() + 7 * 3600 * 1000;
  const baseDate = new Date(nowWibMs);
  baseDate.setUTCHours(0, 0, 0, 0);

  const chosen = [];
  for (let dayOffset = 1; dayOffset <= 60 && chosen.length < count; dayOffset++) {
    const d = new Date(baseDate.getTime() + dayOffset * 86400 * 1000);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    for (const hour of ['12:00:00', '19:00:00']) {
      const iso = `${yyyy}-${mm}-${dd}T${hour}+07:00`;
      if (!occupied.has(iso)) {
        chosen.push(iso);
        occupied.add(iso);
        if (chosen.length >= count) break;
      }
    }
  }
  return chosen;
}

function nextSlotId(calendar) {
  let maxNum = 0;
  for (const s of (calendar.slots || [])) {
    const m = String(s.id || '').match(/slot_(\d+)/);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  return (offset) => `slot_${String(maxNum + offset).padStart(2, '0')}`;
}

async function main() {
  const calendar = loadJson(CALENDAR_PATH, { timezone: 'Asia/Jakarta (WIB, UTC+7)', slots: [] });
  const channelsCfg = loadJson(CHANNELS_PATH, null);
  const history = loadJson(HISTORY_PATH, { lastCategoryIndex: -1, clippedVideos: [] });

  const clippedIds = new Set(history.clippedVideos.map((v) => v.videoId));
  // Also protect videos already present in plan_*.json
  for (const f of fs.readdirSync(__dirname)) {
    const m = f.match(/^plan_([A-Za-z0-9_-]{11})\.json$/);
    if (m) clippedIds.add(m[1]);
  }

  let videoInfo = null;
  let categoryKey = process.env.CATEGORY || '';
  let lang = 'id';

  if (process.env.VIDEO_URL) {
    const vid = extractVideoId(process.env.VIDEO_URL);
    if (!vid) throw new Error(`URL YouTube tidak valid: ${process.env.VIDEO_URL}`);
    videoInfo = { videoId: vid, url: process.env.VIDEO_URL, title: 'Manual Video', channel: 'YouTube', durationSec: 0 };
    categoryKey = categoryKey || 'manual';
  } else {
    if (!channelsCfg) throw new Error('target_channels.json tidak ditemukan.');
    const order = channelsCfg.rotation_order || Object.keys(channelsCfg.categories);
    const nextIdx = categoryKey && order.includes(categoryKey)
      ? order.indexOf(categoryKey)
      : (history.lastCategoryIndex + 1) % order.length;

    categoryKey = order[nextIdx];
    const cat = channelsCfg.categories[categoryKey];
    const shuffled = [...cat.channels].sort(() => Math.random() - 0.5);

    console.log(`\n=== [1/5] Riset video viral kategori: ${cat.label} (${categoryKey}) ===`);
    for (const ch of shuffled) {
      console.log(`Mencari di channel: ${ch.name} ...`);
      try {
        const found = searchCandidateVideo(ch.query, clippedIds);
        if (found) {
          videoInfo = { ...found, channel: found.channel || ch.name };
          lang = ch.region === 'Global' ? 'en' : 'id';
          history.lastCategoryIndex = nextIdx;
          break;
        }
      } catch (e) {
        console.warn(`  Gagal cari ${ch.name}: ${e.message}`);
      }
    }
    if (!videoInfo) {
      throw new Error(`Tidak menemukan video baru di kategori ${categoryKey}.`);
    }
  }

  console.log(`\nVideo terpilih: ${videoInfo.title} (${videoInfo.url})`);

  console.log(`\n=== [2/5] Download video & transkrip (${lang}) ===`);
  runCmd('node', [path.join(__dirname, 'local_clipper.js'), 'fetch', videoInfo.url, lang]);

  const transcriptPath = path.join(DEPS_DIR, 'cache', videoInfo.videoId, 'transcript.txt');
  if (!fs.existsSync(transcriptPath)) {
    throw new Error(`Transkrip tidak ditemukan di ${transcriptPath} (video tidak punya subtitle).`);
  }
  const transcriptText = fs.readFileSync(transcriptPath, 'utf8');
  if (transcriptText.trim().length < 100) {
    throw new Error('Transkrip terlalu pendek untuk dianalisis.');
  }

  console.log(`\n=== [3/5] Analisis segmen viral dengan Gemini API (${MAX_CLIPS} klip) ===`);
  const selectedClips = await selectViralClipsWithGemini({
    videoInfo,
    categoryKey,
    transcriptText,
    maxClips: MAX_CLIPS
  });

  const planPath = path.join(__dirname, `plan_${videoInfo.videoId}.json`);
  const plan = {
    videoId: videoInfo.videoId,
    sourceUrl: videoInfo.url,
    lang,
    clips: selectedClips.map((c) => ({
      start: c.start,
      end: c.end,
      style: c.style,
      title: c.title,
      reason: c.reason
    }))
  };
  saveJson(planPath, plan);

  console.log(`\n=== [4/5] Render ${selectedClips.length} klip lokal (zero-watermark) ===`);
  runCmd('node', [path.join(__dirname, 'local_clipper.js'), 'render', planPath]);

  console.log(`\n=== [5/5] Jadwalkan & upload ke YouTube (DRY_RUN=${DRY_RUN}) ===`);
  const openPublishTimes = getNextOpenSlots(calendar, selectedClips.length);
  const makeId = nextSlotId(calendar);

  let uploadedCount = 0;
  let hitQuotaLimit = false;

  for (let i = 0; i < selectedClips.length; i++) {
    const c = selectedClips[i];
    const clipNum = String(i + 1).padStart(2, '0');
    const relFile = `output/local_${videoInfo.videoId}/clip_${clipNum}.mp4`;
    const publishAt = openPublishTimes[i];
    const slot = {
      id: makeId(i + 1),
      type: 'local_file',
      file: relFile,
      title: c.title,
      description: c.description,
      tags: c.tags,
      category: c.category,
      publishAt,
      status: 'pending',
      videoId: null,
      url: null
    };

    if (!DRY_RUN && !hitQuotaLimit) {
      try {
        const out = runCmd('node', [
          path.join(__dirname, 'upload_youtube.js'),
          '--file', relFile,
          '--title', slot.title,
          '--desc', slot.description,
          '--tags', slot.tags,
          '--category', slot.category,
          '--publish-at', slot.publishAt
        ], { capture: true });
        console.log(out);
        const idMatch = out.match(/Video ID\s*:\s*(\S+)/);
        const urlMatch = out.match(/URL\s*:\s*(\S+)/);
        slot.status = 'scheduled';
        slot.videoId = idMatch ? idMatch[1] : null;
        slot.url = urlMatch ? urlMatch[1] : null;
        uploadedCount++;
      } catch (err) {
        const msg = `${err.stdout || ''}\n${err.stderr || ''}\n${err.message || ''}`;
        console.error(`[UPLOAD SKIP/LIMIT] ${slot.id}:`, msg);
        if (/exceeded|quota/i.test(msg)) {
          hitQuotaLimit = true;
          console.log('Limit harian YouTube tercapai — sisa klip disimpan sebagai pending.');
        }
      }
    }

    calendar.slots.push(slot);
  }

  history.clippedVideos.push({
    videoId: videoInfo.videoId,
    url: videoInfo.url,
    title: videoInfo.title,
    channel: videoInfo.channel,
    category: categoryKey,
    clippedAt: new Date().toISOString(),
    clipsCount: selectedClips.length
  });

  saveJson(CALENDAR_PATH, calendar);
  saveJson(HISTORY_PATH, history);

  console.log(`\nSELESAI! Klip dirender: ${selectedClips.length} | Terjadwal ke YouTube: ${uploadedCount}`);
}

main().catch((err) => {
  console.error('[AUTO CLIPPER ERROR]', err.message || err);
  process.exit(1);
});
