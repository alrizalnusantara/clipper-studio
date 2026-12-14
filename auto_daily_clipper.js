const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

// Load .env locally if present (without overriding existing env vars)
const ENV_PATH = path.join(__dirname, '.env');
if (fs.existsSync(ENV_PATH)) {
  for (const line of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}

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

const MAX_CLIPS = Math.max(1, Math.min(10, Number(process.env.MAX_CLIPS || 6)));
const CLIPS_PER_VIDEO = Math.min(4, MAX_CLIPS);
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

function parseJson3(filePath) {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const entries = [];
  for (const ev of (raw.events || [])) {
    if (!ev.segs || typeof ev.tStartMs !== 'number') continue;
    const text = ev.segs.map((s) => s.utf8 || '').join('').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const start = ev.tStartMs / 1000;
    const dur = (ev.dDurationMs || 2000) / 1000;
    entries.push({ start, end: start + dur, text });
  }
  return entries;
}

async function callGeminiJson(prompt) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY belum di-set di environment / GitHub Secrets.');
  }

  const primaryModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const modelsToTry = [primaryModel, primaryModel, primaryModel, 'gemini-3.5-flash', 'gemini-3.5-flash'];
  const waitMs = [5000, 10000, 15000, 5000, 10000];

  let data = null;
  let lastErr = null;
  for (let attempt = 0; attempt < modelsToTry.length; attempt++) {
    const model = modelsToTry[attempt];
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    let res;
    try {
      res = await fetch(endpoint, {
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
    } catch (netErr) {
      lastErr = netErr;
      if (attempt < modelsToTry.length - 1) {
        const delay = waitMs[attempt];
        console.warn(`[WARN] Network error (${netErr.message}) [${model}], retry dalam ${delay / 1000}s...`);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      throw netErr;
    }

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
  return JSON.parse(text);
}

const WATERMARK_CHANNEL_BLOCKLIST = /kompas|metro\s*tv|tvone|inews|cnn\s*indonesia|cnbc|tribun|liputan\s*6|sctv|rcti|indosiar|trans\s*7|trans\s*tv|antv|net\.\s*tv|nusantara\s*tv|berita\s*satu|beterindo|suratnet|kumparan|detik|tempo|tvri|mnc|guru\s*gembul/i;

// Search & rank viral candidates by view_count (highest views first), strictly excluding TV/watermarked sources and existing Shorts
function searchCandidateVideos(query, clippedIds, opts = {}) {
  const minDur = opts.minDuration || 240;
  const minViewsFallback = opts.minViewsFallback || 15000;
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
    const chName = String(item.channel || item.uploader || '');
    const titleStr = String(item.title || '');
    if (!id || clippedIds.has(id)) continue;
    if (WATERMARK_CHANNEL_BLOCKLIST.test(chName) || /guru\s*gembul/i.test(titleStr)) continue;
    if (/#shorts\b/i.test(titleStr)) continue;
    if (item.width && item.height && Number(item.width) < Number(item.height)) continue;
    if (dur >= minDur && dur <= 3600) {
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

  candidates.sort((a, b) => b.viewCount - a.viewCount);
  const highViews = candidates.filter((c) => c.viewCount >= MIN_VIEWS);
  if (highViews.length > 0) return highViews;
  return candidates.filter((c) => c.viewCount >= minViewsFallback);
}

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
      if (peaks.length >= 8) break;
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
  const trimmedTranscript = transcriptText.length > 45000
    ? transcriptText.slice(0, 45000) + '\n... [truncated]'
    : transcriptText;

  const defaultStyle = (categoryKey === 'podcast_id' || categoryKey === 'berita_viral_hari_ini') ? 'center' : 'blur';
  const youtubeCategory = categoryKey === 'streamer_gamer' ? '20' : (categoryKey === 'berita_viral_hari_ini' ? '25' : '22');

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

ATURAN QUALITY GATE KETAT (ANTI KONTEN SAMPAH, ANTI WATERMARK & AMAN MONETISASI YPP):
1. DILARANG KERAS memilih intro/salam pembuka, sponsor/iklan/endorse, basa-basi, outro, atau potongan menggantung yang bikin penonton bingung.
2. AMAN MONETISASI & ZERO WATERMARK: Tolak segmen yang bersifat siaran berita mentah, kompilasi tanpa narasi, atau berisiko Reused Content. Pilih segmen dengan pembahasan/opini/edukasi kuat yang bernilai tinggi bagi penonton.
3. Setiap klip WAJIB berdiri sendiri (self-contained) dan punya HOOK KERAS di 3 detik pertama (fakta mengejutkan, angka konkret, konflik/perdebatan tajam, punchline kuat, atau insight bernilai tinggi).
4. Prioritaskan topik HIGH-RPM & HIGH-RETENTION: bisnis, finansial, psikologi, teknologi/AI, ekonomi, fakta mengejutkan, sejarah, atau momen gaming/podcast/sepak bola paling klimaks.
5. Timestamp start dan end (detik) HARUS presisi sesuai transkrip, durasi 30-55 detik, dan antar klip TIDAK BOLEH overlap.
6. Beri nilai jujur "viralScore" (1-10) dan "rpmPotential" ("high", "medium", atau "low"). Jika menurutmu video ini membosankan atau tidak ada momen >= 8/10, beri skor rendah secara jujur — JANGAN memaksakan skor tinggi untuk klip jelek!
7. Judul wajib bahasa Indonesia click-worthy, maksimal 90 karakter, diakhiri #shorts.
8. Deskripsi singkat (2-3 kalimat), CTA komentar, cantumkan "Sumber: ${videoInfo.channel || 'YouTube'}", dan 4-6 hashtag relevan.
9. Style visual: "${defaultStyle}" ("center" untuk talking-head/podcast/komentar, "blur" untuk gameplay/animasi widescreen — keduanya otomatis memotong pinggiran agar bebas watermark).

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

  const parsed = await callGeminiJson(prompt);
  if (!Array.isArray(parsed.clips)) {
    throw new Error('Gemini API tidak mengembalikan array clips.');
  }

  return parsed.clips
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
}

// Translate clip subtitle lines into natural Indonesian while preserving exact timestamps
async function translateClipSubsToIndonesian(entries, clipStart, clipEnd) {
  const relevant = entries
    .filter((e) => e.end > clipStart && e.start < clipEnd)
    .map((e, i) => ({
      i,
      start: Number(e.start.toFixed(2)),
      end: Number(e.end.toFixed(2)),
      text: e.text
    }));

  if (relevant.length === 0) return [];

  const prompt = `Terjemahkan baris subtitle berikut ke Bahasa Indonesia yang natural, singkat, dan enak dibaca sebagai subtitle YouTube Shorts (tetap pertahankan makna, angka, dan istilah populer).
JANGAN gabungkan atau kurangi jumlah baris! Kembalikan JSON dengan array "lines" berisi objek { "i": number, "text": string } untuk setiap index.

INPUT:
${JSON.stringify(relevant.map((r) => ({ i: r.i, text: r.text })))}`;

  const parsed = await callGeminiJson(prompt);
  const map = new Map();
  for (const item of (parsed.lines || [])) {
    if (typeof item.i === 'number' && item.text) {
      map.set(item.i, String(item.text).trim());
    }
  }

  return relevant.map((r) => ({
    start: r.start,
    end: r.end,
    text: map.get(r.i) || r.text
  }));
}

function getNextOpenSlots(calendar, count) {
  const occupied = new Set((calendar.slots || []).map((s) => s.publishAt));
  const nowWibMs = Date.now() + 7 * 3600 * 1000;
  const baseDate = new Date(nowWibMs);
  baseDate.setUTCHours(0, 0, 0, 0);

  const chosen = [];
  for (let dayOffset = 1; dayOffset <= 90 && chosen.length < count; dayOffset++) {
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

    const isBreaking = categoryKey === 'berita_viral_hari_ini';
    const searchOpts = isBreaking
      ? { minDuration: 90, minViewsFallback: 1500 }
      : { minDuration: 240, minViewsFallback: 15000 };

    console.log(`\n=== [1/5] Riset video viral (>= ${(isBreaking ? searchOpts.minViewsFallback : MIN_VIEWS).toLocaleString('id-ID')} views) kategori: ${cat.label} | Target total: ${MAX_CLIPS} klip ===`);
    for (const ch of shuffled) {
      console.log(`Mencari & ranking views di channel: ${ch.name} ...`);
      try {
        const foundList = searchCandidateVideos(ch.query, clippedIds, searchOpts);
        for (const f of foundList.slice(0, 2)) {
          candidateQueue.push({
            ...f,
            channel: f.channel || ch.name,
            lang: ch.region === 'Global' ? 'en' : 'id'
          });
        }
        if (candidateQueue.length >= 6) break;
      } catch (e) {
        console.warn(`  Gagal cari ${ch.name}: ${e.message}`);
      }
    }
    candidateQueue.sort((a, b) => b.viewCount - a.viewCount);
    history.lastCategoryIndex = nextIdx;
  }

  if (candidateQueue.length === 0) {
    throw new Error(`Tidak menemukan kandidat video viral baru di kategori ${categoryKey}.`);
  }

  const allPreparedClips = [];

  for (const cand of candidateQueue) {
    if (allPreparedClips.length >= MAX_CLIPS) break;
    const remaining = MAX_CLIPS - allPreparedClips.length;
    const wantFromThisVideo = Math.min(CLIPS_PER_VIDEO, remaining);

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

    const workDir = path.join(DEPS_DIR, 'cache', enriched.videoId);
    const transcriptPath = path.join(workDir, 'transcript.txt');
    if (!fs.existsSync(transcriptPath)) {
      console.warn(`[SKIP] Transkrip tidak ditemukan untuk ${enriched.videoId}.`);
      continue;
    }
    const transcriptText = fs.readFileSync(transcriptPath, 'utf8');
    if (transcriptText.trim().length < 200) {
      console.warn(`[SKIP] Transkrip terlalu pendek untuk ${enriched.videoId}.`);
      continue;
    }

    console.log(`\n=== [3/5] Analisis Quality Gate (skor >= ${MIN_VIRAL_SCORE}/10) via Gemini API (target ${wantFromThisVideo} klip) ===`);
    const clips = await selectViralClipsWithGemini({
      videoInfo: enriched,
      categoryKey,
      transcriptText,
      heatmapPeaks: meta.heatmapPeaks,
      maxClips: wantFromThisVideo
    });

    if (clips.length === 0) {
      console.warn(`[SKIP] Tidak ada klip dari "${enriched.title}" yang lolos Quality Gate (>= ${MIN_VIRAL_SCORE}/10).`);
      continue;
    }

    // Translate subtitle lines to Indonesian when source video is not Indonesian
    if (cand.lang !== 'id') {
      const files = fs.readdirSync(workDir);
      const subFile = files.find((f) => f.endsWith(`.${cand.lang}.json3`)) || files.find((f) => f.endsWith('.json3'));
      const rawEntries = subFile ? parseJson3(path.join(workDir, subFile)) : [];
      if (rawEntries.length > 0) {
        console.log(`Menerjemahkan subtitle ${cand.lang.toUpperCase()} -> Bahasa Indonesia untuk ${clips.length} klip...`);
        for (const c of clips) {
          try {
            c.subs = await translateClipSubsToIndonesian(rawEntries, c.start, c.end);
          } catch (e) {
            console.warn(`  [WARN] Gagal translate subtitle (${c.title}): ${e.message}`);
          }
        }
      }
    }

    const planPath = path.join(__dirname, `plan_${enriched.videoId}.json`);
    const plan = {
      videoId: enriched.videoId,
      sourceUrl: enriched.url,
      lang: enriched.lang,
      viewCount: enriched.viewCount,
      clips: clips.map((c) => ({
        start: c.start,
        end: c.end,
        style: c.style,
        viralScore: c.viralScore,
        rpmPotential: c.rpmPotential,
        title: c.title,
        reason: c.reason,
        ...(Array.isArray(c.subs) && c.subs.length > 0 ? { subs: c.subs } : {})
      }))
    };
    saveJson(planPath, plan);

    console.log(`\n=== [4/5] Render ${clips.length} klip lokal (subtitle Indonesia, zero-watermark) ===`);
    runCmd('node', [path.join(__dirname, 'local_clipper.js'), 'render', planPath]);

    for (let i = 0; i < clips.length; i++) {
      const clipNum = String(i + 1).padStart(2, '0');
      const relThumb = `output/local_${enriched.videoId}/thumb_${clipNum}.jpg`;
      allPreparedClips.push({
        clip: clips[i],
        relFile: `output/local_${enriched.videoId}/clip_${clipNum}.mp4`,
        relThumb: fs.existsSync(path.join(__dirname, relThumb)) ? relThumb : null
      });
    }

    history.clippedVideos.push({
      videoId: enriched.videoId,
      url: enriched.url,
      title: enriched.title,
      channel: enriched.channel,
      viewCount: enriched.viewCount,
      category: categoryKey,
      clippedAt: new Date().toISOString(),
      clipsCount: clips.length
    });
  }

  if (allPreparedClips.length === 0) {
    throw new Error('Tidak ada kandidat video yang lolos Quality Gate pada run ini.');
  }

  console.log(`\n=== [5/5] Upload langsung (Public) ${allPreparedClips.length} klip ke YouTube (DRY_RUN=${DRY_RUN}) ===`);
  const makeId = nextSlotId(calendar);

  let uploadedCount = 0;
  let hitQuotaLimit = false;

  for (let i = 0; i < allPreparedClips.length; i++) {
    const { clip: c, relFile, relThumb } = allPreparedClips[i];
    const slot = {
      id: makeId(i + 1),
      type: 'local_file',
      file: relFile,
      thumbnail: relThumb || null,
      title: c.title,
      description: c.description,
      tags: c.tags,
      category: c.category,
      viralScore: c.viralScore,
      rpmPotential: c.rpmPotential,
      publishAt: null,
      status: 'pending',
      videoId: null,
      url: null
    };

    if (!DRY_RUN && !hitQuotaLimit) {
      try {
        const uploadArgs = [
          path.join(__dirname, 'upload_youtube.js'),
          '--file', relFile,
          '--title', slot.title,
          '--desc', slot.description,
          '--tags', slot.tags,
          '--category', slot.category,
          '--privacy', 'public'
        ];
        if (relThumb) uploadArgs.push('--thumbnail', relThumb);
        const out = runCmd('node', uploadArgs, { capture: true });
        console.log(out);
        const idMatch = out.match(/Video ID\s*:\s*(\S+)/);
        const urlMatch = out.match(/URL\s*:\s*(\S+)/);
        slot.publishAt = new Date().toISOString();
        slot.status = 'published';
        slot.videoId = idMatch ? idMatch[1] : null;
        slot.url = urlMatch ? urlMatch[1] : null;
        uploadedCount++;

        // Auto cross-post to Facebook Page Reels if configured in .env
        if (process.env.FB_PAGE_ID && process.env.FB_PAGE_ACCESS_TOKEN) {
          try {
            const fbCaption = `${slot.title}\n\n${slot.description || ''}`.trim();
            const fbArgs = [
              path.join(__dirname, 'upload_facebook.js'),
              '--file', relFile,
              '--desc', fbCaption
            ];
            if (relThumb) fbArgs.push('--thumbnail', relThumb);
            const fbOut = runCmd('node', fbArgs, { capture: true });
            console.log(fbOut);
            const fbIdMatch = fbOut.match(/Video ID\s*:\s*(\S+)/);
            const fbUrlMatch = fbOut.match(/URL\s*:\s*(\S+)/);
            slot.fbVideoId = fbIdMatch ? fbIdMatch[1] : null;
            slot.fbUrl = fbUrlMatch ? fbUrlMatch[1] : null;
            slot.fbStatus = 'published';
            const fbHistPath = path.join(__dirname, 'fb_uploaded_history.json');
            const fbHist = fs.existsSync(fbHistPath) ? JSON.parse(fs.readFileSync(fbHistPath, 'utf8')) : { uploaded: {} };
            fbHist.uploaded[slot.id] = { file: relFile, fbVideoId: slot.fbVideoId, fbUrl: slot.fbUrl, uploadedAt: new Date().toISOString() };
            saveJson(fbHistPath, fbHist);
          } catch (fbErr) {
            console.error(`[FB CROSS-POST WARN] ${slot.id}:`, fbErr.message || fbErr);
          }
        }

        // Auto cross-post to Instagram Reels if IG_USER_ID is configured in .env
        if (process.env.IG_USER_ID && (process.env.IG_ACCESS_TOKEN || process.env.FB_PAGE_ACCESS_TOKEN)) {
          try {
            const igCaption = `${slot.title}\n\n${slot.description || ''}`.trim();
            const igArgs = [
              path.join(__dirname, 'upload_instagram.js'),
              '--file', relFile,
              '--desc', igCaption
            ];
            if (relThumb) igArgs.push('--thumbnail', relThumb);
            const igOut = runCmd('node', igArgs, { capture: true });
            console.log(igOut);
            const igIdMatch = igOut.match(/Media ID\s*:\s*(\S+)/);
            const igUrlMatch = igOut.match(/URL\s*:\s*(\S+)/);
            slot.igMediaId = igIdMatch ? igIdMatch[1] : null;
            slot.igUrl = igUrlMatch ? igUrlMatch[1] : null;
            slot.igStatus = 'published';
          } catch (igErr) {
            console.error(`[IG CROSS-POST WARN] ${slot.id}:`, igErr.message || igErr);
          }
        }

        // Auto cross-post to TikTok if tiktok_token.json exists
        if (fs.existsSync(path.join(__dirname, 'tiktok_token.json'))) {
          try {
            const ttArgs = [
              path.join(__dirname, 'upload_tiktok.js'),
              '--file', relFile,
              '--title', slot.title
            ];
            if (relThumb) ttArgs.push('--thumbnail', relThumb);
            if (process.env.TIKTOK_DIRECT_PUBLIC === 'true') ttArgs.push('--direct');
            const ttOut = runCmd('node', ttArgs, { capture: true });
            console.log(ttOut);
            const ttIdMatch = ttOut.match(/Publish ID\s*:\s*(\S+)/);
            slot.tiktokPublishId = ttIdMatch ? ttIdMatch[1] : null;
            slot.tiktokStatus = process.env.TIKTOK_DIRECT_PUBLIC === 'true' ? 'published' : 'inbox_draft';
          } catch (ttErr) {
            console.error(`[TIKTOK CROSS-POST WARN] ${slot.id}:`, ttErr.message || ttErr);
          }
        }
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

  saveJson(CALENDAR_PATH, calendar);
  saveJson(HISTORY_PATH, history);

  console.log(`\nSELESAI! Total klip dirender: ${allPreparedClips.length} | Tayang langsung (Public) di YouTube: ${uploadedCount}`);
}

main().catch((err) => {
  console.error('[AUTO CLIPPER ERROR]', err.message || err);
  process.exit(1);
});
