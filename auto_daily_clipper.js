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
const MIN_VIEWS = Number(process.env.MIN_VIEWS || 50000);
const MIN_VIRAL_SCORE = Number(process.env.MIN_VIRAL_SCORE || 8);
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

function withCookies(args) {
  if (process.env.YT_COOKIES_FILE && fs.existsSync(process.env.YT_COOKIES_FILE)) {
    args.push('--cookies', process.env.YT_COOKIES_FILE);
  }
  return args;
}

function extractVideoId(url) {
  const m = String(url || '').match(/(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

// Search & rank viral candidates by view_count (highest views first)
function searchCandidateVideos(query, clippedIds) {
  const args = withCookies([
    '--js-runtimes', 'node',
    '--dump-json',
    '--flat-playlist',
    '--no-warnings'
  ]);
  args.push(`ytsearch15:${query}`);

  const out = runCmd(YTDLP, args, { capture: true });
  const lines = out.split(/\r?\n/).filter(Boolean);
  const candidates = [];

  for (const line of lines) {
    let item;
    try { item = JSON.parse(line); } catch { continue; }
    const id = item.id;
    const dur = Number(item.duration || 0);
    const views = Number(item.view_count || 0);
    if (!id || clippedIds.has(id)) continue;
    // Standard videos 4–60 minutes (skip Shorts & ultra-long streams)
    if (dur >= 240 && dur <= 3600) {
      candidates.push({
        videoId: id,
        url: `https://www.youtube.com/watch?v=${id}`,
        title: item.title || '',
        channel: item.channel || item.uploader || '',
        durationSec: dur,
        viewCount: views
      });
    }
  }

  // Sort by highest views first
  candidates.sort((a, b) => b.viewCount - a.viewCount);

  // Prefer videos with >= MIN_VIEWS; fallback to >= 15,000 if all are brand-new uploads
  const highViews = candidates.filter((c) => c.viewCount >= MIN_VIEWS);
  if (highViews.length > 0) return highViews;
  return candidates.filter((c) => c.viewCount >= 15000);
}

// Fetch YouTube "Most Replayed" heatmap & exact metadata via yt-dlp
function fetchVideoHeatmapAndMeta(videoUrl) {
  try {
    const args = withCookies([
      '--js-runtimes', 'node',
      '--dump-single-json',
      '--no-download',
      '--no-warnings',
      videoUrl
    ]);
    const raw = runCmd(YTDLP, args, { capture: true });
    const info = JSON.parse(raw);

    const heatmap = Array.isArray(info.heatmap) ? info.heatmap : [];
    const sorted = [...heatmap]
      .filter((h) => typeof h.start_time === 'number' && typeof h.value === 'number')
      .sort((a, b) => b.value - a.value);

    // Pick top 6 distinct peaks (at least 30s apart)
    const peaks = [];
    for (const h of sorted) {
      if (h.value < 0.45) break;
      const tooClose = peaks.some((p) => Math.abs(p.start - h.start_time) < 30);
      if (!tooClose) {
        peaks.push({
          start: Number(h.start_time.toFixed(1)),
          end: Number((h.end_time || h.start_time + 15).toFixed(1)),
          intensityPct: Math.round(h.value * 100)
        });
      }
      if (peaks.length >= 6) break;
    }

    return {
      title: info.title || '',
      channel: info.channel || info.uploader || '',
      viewCount: Number(info.view_count || 0),
      likeCount: Number(info.like_count || 0),
      heatmapPeaks: peaks
    };
  } catch (err) {
    console.warn(`[WARN] Gagal ambil heatmap metadata: ${err.message}`);
    return { heatmapPeaks: [] };
  }
}

async function selectViralClipsWithGemini({ videoInfo, categoryKey, transcriptText, heatmapPeaks, maxClips }) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY belum di-set di environment / GitHub Secrets.');
  }

  const trimmedTranscript = transcriptText.length > 45000
    ? transcriptText.slice(0, 45000) + '\n... [truncated]'
    : transcriptText;

  const defaultStyle = categoryKey === 'podcast_id' ? 'center' : 'blur';
  const youtubeCategory = categoryKey === 'streamer_gamer' ? '20' : '22';

  const heatmapSection = heatmapPeaks && heatmapPeaks.length > 0
    ? `DATA YOUTUBE "MOST REPLAYED" (Detik yang paling banyak diputar ulang oleh penonton — PRIORITASKAN momen di sekitar titik ini jika kontennya kuat):\n${heatmapPeaks.map((p, idx) => `${idx + 1}. Sekitar ${p.start}s - ${p.end}s (Intensitas Replay: ${p.intensityPct}%)`).join('\n')}`
    : 'DATA HEATMAP: Tidak tersedia (fokus penuh pada hook terkuat & klimaks transkrip).';

  const prompt = `Kamu adalah Senior YouTube Shorts Strategist & Viral Editor Indonesia yang sangat ketat soal kualitas dan RPM.
Analisis transkrip & data Most Replayed video berikut, lalu pilih maksimal ${maxClips} segmen TERBAIK (durasi 30-55 detik) yang BENAR-BENAR layak viral.

Info Video:
- Judul: ${videoInfo.title}
- Channel Sumber: ${videoInfo.channel}
- Views: ${videoInfo.viewCount ? videoInfo.viewCount.toLocaleString('id-ID') : 'N/A'}
- Kategori: ${categoryKey}

${heatmapSection}

ATURAN QUALITY GATE KETAT (ANTI KONTEN SAMPAH):
1. DILARANG KERAS memilih intro/salam pembuka, sponsor/iklan/endorse, basa-basi, outro, atau potongan menggantung yang bikin penonton bingung.
2. Setiap klip WAJIB berdiri sendiri (self-contained) dan punya HOOK KERAS di 3 detik pertama (fakta mengejutkan, angka konkret, konflik/perdebatan tajam, punchline kuat, atau insight bernilai tinggi).
3. Prioritaskan topik HIGH-RPM & HIGH-RETENTION: bisnis, finansial, psikologi, teknologi/AI, ekonomi, fakta mengejutkan, sejarah, atau momen gaming/podcast paling klimaks.
4. Timestamp start dan end (detik) HARUS presisi sesuai transkrip, durasi 30-55 detik, dan antar klip TIDAK BOLEH overlap.
5. Beri nilai jujur "viralScore" (1-10) dan "rpmPotential" ("high", "medium", atau "low"). Jika menurutmu video ini membosankan atau tidak ada momen >= 8/10, beri skor rendah secara jujur — JANGAN memaksakan skor tinggi untuk klip jelek!
6. Judul wajib bahasa Indonesia click-worthy, maksimal 90 karakter, diakhiri #shorts.
7. Deskripsi singkat (2-3 kalimat), CTA komentar, cantumkan "Sumber: ${videoInfo.channel || 'YouTube'}", dan 4-6 hashtag relevan.
8. Style visual: "${defaultStyle}" (atau "center" untuk talking-head/podcast, "blur" untuk gameplay/animasi widescreen).

Kembalikan HANYA JSON valid:
{
  "clips": [
    {
      "start": 66.0,
      "end": 108.5,
      "style": "${defaultStyle}",
      "viralScore": 9,
      "rpmPotential": "high",
      "title": "Judul Viral Indonesia Maks 90 Karakter #shorts",
      "description": "Deskripsi singkat...\\n\\nSumber: ${videoInfo.channel || 'YouTube'}\\n\\n#shorts #youtubeshorts",
      "tags": "tag1,tag2,tag3,shorts,youtubeshorts",
      "category": "${youtubeCategory}",
      "reason": "Alasan spesifik kenapa hook, retensi, dan nilai kontennya kuat"
    }
  ]
}

TRANSKRIP:
${trimmedTranscript}`;

  const primaryModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const modelsToTry = [primaryModel, primaryModel, primaryModel, 'gemini-3.5-flash', 'gemini-3.5-flash'];
  const waitMs = [5000, 10000, 15000, 5000, 10000];

  let data = null;
  let lastErr = null;
  for (let attempt = 0; attempt < modelsToTry.length; attempt++) {
    const model = modelsToTry[attempt];
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.3
        }
      })
    });

    if (res.ok) {
      data = await res.json();
      break;
    }

    const errText = await res.text();
    lastErr = new Error(`Gemini API error (${res.status}) [${model}]: ${errText}`);
    if ((res.status === 503 || res.status === 429 || res.status >= 500) && attempt < modelsToTry.length - 1) {
      const delay = waitMs[attempt];
      console.warn(`[WARN] ${model} mengembalikan ${res.status}, retry dalam ${delay / 1000}s...`);
      await new Promise((r) => setTimeout(r, delay));
      continue;
    }
    if (res.status === 404 && attempt < modelsToTry.length - 1) {
      continue;
    }
    throw lastErr;
  }
  if (!data) throw lastErr;
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error('Gemini API mengembalikan respons kosong.');

  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed.clips)) {
    throw new Error('Gemini API tidak mengembalikan array clips.');
  }

  // Enforce strict quality gate (viralScore >= MIN_VIRAL_SCORE) & sort by highest score
  const qualified = parsed.clips
    .map((c) => {
      const start = Math.max(0, Number(c.start));
      let end = Number(c.end);
      if (!Number.isFinite(end) || end - start < 20) end = start + 40;
      if (end - start > 58) end = start + 55;
      return {
        start: Number(start.toFixed(1)),
        end: Number(end.toFixed(1)),
        style: c.style === 'center' ? 'center' : 'blur',
        viralScore: Number(c.viralScore || 0),
        rpmPotential: String(c.rpmPotential || 'medium'),
        title: String(c.title || 'Klip Viral #shorts').slice(0, 100),
        description: String(c.description || ''),
        tags: String(c.tags || 'shorts,youtubeshorts,viral'),
        category: String(c.category || youtubeCategory),
        reason: String(c.reason || '')
      };
    })
    .filter((c) => c.viralScore >= MIN_VIRAL_SCORE)
    .sort((a, b) => b.viralScore - a.viralScore)
    .slice(0, maxClips);

  return qualified;
}

function getNextOpenSlots(calendar, count) {
  const occupied = new Set((calendar.slots || []).map((s) => s.publishAt));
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
  for (const f of fs.readdirSync(__dirname)) {
    const m = f.match(/^plan_([A-Za-z0-9_-]{11})\.json$/);
    if (m) clippedIds.add(m[1]);
  }

  let candidateQueue = [];
  let categoryKey = process.env.CATEGORY || '';

  if (process.env.VIDEO_URL) {
    const vid = extractVideoId(process.env.VIDEO_URL);
    if (!vid) throw new Error(`URL YouTube tidak valid: ${process.env.VIDEO_URL}`);
    categoryKey = categoryKey || 'manual';
    candidateQueue.push({
      videoId: vid,
      url: process.env.VIDEO_URL,
      title: 'Manual Video',
      channel: 'YouTube',
      durationSec: 0,
      viewCount: 0,
      lang: 'id'
    });
  } else {
    if (!channelsCfg) throw new Error('target_channels.json tidak ditemukan.');
    const order = channelsCfg.rotation_order || Object.keys(channelsCfg.categories);
    const nextIdx = categoryKey && order.includes(categoryKey)
      ? order.indexOf(categoryKey)
      : (history.lastCategoryIndex + 1) % order.length;

    categoryKey = order[nextIdx];
    const cat = channelsCfg.categories[categoryKey];
    const shuffled = [...cat.channels].sort(() => Math.random() - 0.5);

    console.log(`\n=== [1/5] Riset video viral (>= ${MIN_VIEWS.toLocaleString('id-ID')} views) kategori: ${cat.label} ===`);
    for (const ch of shuffled) {
      console.log(`Mencari & ranking views di channel: ${ch.name} ...`);
      try {
        const foundList = searchCandidateVideos(ch.query, clippedIds);
        for (const f of foundList.slice(0, 2)) {
          candidateQueue.push({
            ...f,
            channel: f.channel || ch.name,
            lang: ch.region === 'Global' ? 'en' : 'id'
          });
        }
        if (candidateQueue.length >= 4) break;
      } catch (e) {
        console.warn(`  Gagal cari ${ch.name}: ${e.message}`);
      }
    }
    // Re-sort all gathered candidates by highest views
    candidateQueue.sort((a, b) => b.viewCount - a.viewCount);
    history.lastCategoryIndex = nextIdx;
  }

  if (candidateQueue.length === 0) {
    throw new Error(`Tidak menemukan kandidat video viral baru di kategori ${categoryKey}.`);
  }

  let chosenVideo = null;
  let selectedClips = [];

  for (const cand of candidateQueue.slice(0, 3)) {
    console.log(`\n--- Evaluasi kandidat: "${cand.title}" (${cand.viewCount.toLocaleString('id-ID')} views | ${cand.url}) ---`);
    const meta = fetchVideoHeatmapAndMeta(cand.url);
    const enriched = {
      ...cand,
      title: meta.title || cand.title,
      channel: meta.channel || cand.channel,
      viewCount: meta.viewCount || cand.viewCount
    };
    console.log(`Heatmap Most Replayed peaks ditemukan: ${meta.heatmapPeaks.length}`);

    console.log(`\n=== [2/5] Download video & transkrip (${cand.lang}) ===`);
    try {
      runCmd('node', [path.join(__dirname, 'local_clipper.js'), 'fetch', enriched.url, cand.lang]);
    } catch (e) {
      console.warn(`[SKIP] Gagal download ${enriched.videoId}: ${e.message}`);
      continue;
    }

    const transcriptPath = path.join(DEPS_DIR, 'cache', enriched.videoId, 'transcript.txt');
    if (!fs.existsSync(transcriptPath)) {
      console.warn(`[SKIP] Transkrip tidak ditemukan untuk ${enriched.videoId}.`);
      continue;
    }
    const transcriptText = fs.readFileSync(transcriptPath, 'utf8');
    if (transcriptText.trim().length < 200) {
      console.warn(`[SKIP] Transkrip terlalu pendek untuk ${enriched.videoId}.`);
      continue;
    }

    console.log(`\n=== [3/5] Analisis Quality Gate (skor >= ${MIN_VIRAL_SCORE}/10) + Heatmap via Gemini API ===`);
    const clips = await selectViralClipsWithGemini({
      videoInfo: enriched,
      categoryKey,
      transcriptText,
      heatmapPeaks: meta.heatmapPeaks,
      maxClips: MAX_CLIPS
    });

    if (clips.length === 0) {
      console.warn(`[SKIP] Tidak ada klip dari "${enriched.title}" yang lolos Quality Gate (>= ${MIN_VIRAL_SCORE}/10). Mencari kandidat berikutnya...`);
      continue;
    }

    console.log(`LOLOS QUALITY GATE: ${clips.length} klip terpilih:`);
    for (const c of clips) {
      console.log(`  - [Skor ${c.viralScore}/10 | RPM: ${c.rpmPotential}] ${c.title} (${c.start}s - ${c.end}s)`);
    }
    chosenVideo = enriched;
    selectedClips = clips;
    break;
  }

  if (!chosenVideo || selectedClips.length === 0) {
    throw new Error('Tidak ada kandidat video yang lolos Quality Gate pada run ini.');
  }

  const planPath = path.join(__dirname, `plan_${chosenVideo.videoId}.json`);
  const plan = {
    videoId: chosenVideo.videoId,
    sourceUrl: chosenVideo.url,
    lang: chosenVideo.lang,
    viewCount: chosenVideo.viewCount,
    clips: selectedClips.map((c) => ({
      start: c.start,
      end: c.end,
      style: c.style,
      viralScore: c.viralScore,
      rpmPotential: c.rpmPotential,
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
    const relFile = `output/local_${chosenVideo.videoId}/clip_${clipNum}.mp4`;
    const publishAt = openPublishTimes[i];
    const slot = {
      id: makeId(i + 1),
      type: 'local_file',
      file: relFile,
      title: c.title,
      description: c.description,
      tags: c.tags,
      category: c.category,
      viralScore: c.viralScore,
      rpmPotential: c.rpmPotential,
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
    videoId: chosenVideo.videoId,
    url: chosenVideo.url,
    title: chosenVideo.title,
    channel: chosenVideo.channel,
    viewCount: chosenVideo.viewCount,
    category: categoryKey,
    clippedAt: new Date().toISOString(),
    clipsCount: selectedClips.length
  });

  saveJson(CALENDAR_PATH, calendar);
  saveJson(HISTORY_PATH, history);

  console.log(`\nSELESAI! Klip lolos Quality Gate & dirender: ${selectedClips.length} | Terjadwal ke YouTube: ${uploadedCount}`);
}

main().catch((err) => {
  console.error('[AUTO CLIPPER ERROR]', err.message || err);
  process.exit(1);
});
