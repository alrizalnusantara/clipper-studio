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

function formatAssTime(sec) {
  const s = Math.max(0, sec);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  const cs = Math.floor((s - Math.floor(s)) * 100);
  const pad = (n) => String(n).padStart(2, '0');
  return `${hrs}:${pad(mins)}:${pad(secs)}.${pad(cs)}`;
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

function buildClipAss(entries, clipStart, clipEnd, outAssPath) {
  const assHeader = `[Script Info]
Title: Zero-Watermark Pro Short
ScriptType: v4.00+
PlayResX: 720
PlayResY: 1280
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: ViralSub,Arial Black,46,&H00FFFFFF,&H0000FFFF,&H00000000,&H96000000,-1,0,0,0,100,100,1,0,1,5,3,2,45,45,270,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const relevant = entries
    .filter((e) => e.end > clipStart && e.start < clipEnd)
    .map((e) => ({
      start: Math.max(0, e.start - clipStart),
      end: Math.min(clipEnd - clipStart, e.end - clipStart),
      text: e.text
    }))
    .sort((a, b) => a.start - b.start);

  const clamped = [];
  for (let i = 0; i < relevant.length; i++) {
    const cur = { ...relevant[i] };
    if (i + 1 < relevant.length) {
      cur.end = Math.min(cur.end, relevant[i + 1].start - 0.02);
    }
    if (cur.end - cur.start >= 0.12) clamped.push(cur);
  }

  const lines = [];
  let idx = 0;
  let lastEnd = 0;
  for (const e of clamped) {
    const segStart = Math.max(e.start, lastEnd + 0.01);
    const segEnd = e.end;
    if (segEnd - segStart < 0.12) continue;
    const words = e.text.split(/\s+/).filter(Boolean);
    const chunks = [];
    for (let i = 0; i < words.length; i += 3) {
      chunks.push(words.slice(i, i + 3).join(' '));
    }
    const dur = segEnd - segStart;
    const totalChars = chunks.reduce((a, c) => a + c.length, 0) || 1;
    let t = segStart;
    for (let k = 0; k < chunks.length; k++) {
      const c = chunks[k];
      const frac = c.length / totalChars;
      const cEnd = (k === chunks.length - 1) ? segEnd : Math.min(segEnd, t + dur * frac);
      if (cEnd - t < 0.08) continue;
      const color = idx % 2 === 0 ? '{\\c&H00E6FF&}' : '{\\c&HFFFFFF&}';
      const anim = '{\\fscx90\\fscy90\\t(0,70,\\fscx104\\fscy104)\\t(70,140,\\fscx100\\fscy100)}';
      const safeText = c.toUpperCase().replace(/[{}]/g, '');
      lines.push(`Dialogue: 0,${formatAssTime(t)},${formatAssTime(cEnd - 0.01)},ViralSub,,0,0,0,,${anim}${color}${safeText}`);
      lastEnd = cEnd;
      t = cEnd;
      idx++;
    }
  }
  fs.writeFileSync(outAssPath, assHeader + lines.join('\n') + '\n', 'utf8');
}

const planPath = path.resolve(__dirname, process.argv[2]);
const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
const workDir = path.join(DEPS_DIR, 'cache', plan.videoId);
fs.mkdirSync(workDir, { recursive: true });
const files = fs.readdirSync(workDir);
const subFile = files.find((f) => f.endsWith(`.${plan.lang || 'id'}.json3`)) || files.find((f) => f.endsWith('.json3'));
const entries = subFile ? parseJson3(path.join(workDir, subFile)) : [];

const outDir = path.join(__dirname, 'output', plan.outDirName || `local_${plan.videoId}`);
fs.mkdirSync(outDir, { recursive: true });

const metaClips = [];
for (let i = 0; i < plan.clips.length; i++) {
  const c = plan.clips[i];
  const clipNum = String(i + 1).padStart(2, '0');
  const rawSlice = path.join(workDir, `raw_${clipNum}.mp4`);
  const assFile = path.join(workDir, `clip_${clipNum}.ass`);
  const tmpMp4 = path.join(workDir, `clip_${clipNum}.mp4`);
  const outMp4 = path.join(outDir, `clip_${clipNum}.mp4`);
  const dur = Number((c.end - c.start).toFixed(2));

  console.log(`\n[${clipNum}/${plan.clips.length}] Downloading section ${c.start}s-${c.end}s (${dur}s)...`);
  execFileSync(YTDLP, [
    '--js-runtimes', 'node',
    '--download-sections', `*${c.start}-${c.end}`,
    '--force-keyframes-at-cuts',
    '-f', 'bestvideo[height<=720][vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/best[height<=720]',
    '--merge-output-format', 'mp4',
    '-o', rawSlice,
    plan.sourceUrl
  ], { stdio: 'inherit', cwd: workDir });

  buildClipAss(entries, c.start, c.end, assFile);

  const baseVf = (c.style || 'blur') === 'blur'
    ? `[0:v]split=2[bg][fg];[bg]scale=90:160:force_original_aspect_ratio=increase,crop=90:160,boxblur=3:2,scale=720:1280[bgb];[fg]scale=720:-2[fg2];[bgb][fg2]overlay=(W-w)/2:(H-h)/2[v0]`
    : `[0:v]scale=-2:1280,crop=720:1280[v0]`;

  const filterComplex = `${baseVf};[v0]ass=clip_${clipNum}.ass[vout];[0:a]loudnorm=I=-14:TP=-1.5:LRA=11[aout]`;

  console.log(`[${clipNum}/${plan.clips.length}] Rendering 9:16 + subtitles...`);
  execFileSync('ffmpeg', [
    '-y',
    '-i', rawSlice,
    '-filter_complex', filterComplex,
    '-map', '[vout]',
    '-map', '[aout]',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-preset', 'ultrafast',
    '-crf', '22',
    '-c:a', 'aac',
    '-b:a', '160k',
    '-movflags', '+faststart',
    tmpMp4
  ], { stdio: 'inherit', cwd: workDir });

  fs.copyFileSync(tmpMp4, outMp4);
  metaClips.push({
    file: outMp4,
    title: c.title,
    viralReason: c.reason || '',
    durationSec: dur,
    start: c.start,
    end: c.end
  });
}

fs.writeFileSync(
  path.join(outDir, 'clips_metadata.json'),
  JSON.stringify({ projectId: `local_${plan.videoId}`, sourceUrl: plan.sourceUrl, clips: metaClips }, null, 2),
  'utf8'
);
console.log(`\nSEMUA ${metaClips.length} KLIP WINDAH SELESAI -> ${outDir}`);
