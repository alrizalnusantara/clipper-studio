const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { buildClipAss } = require('./ass_helper');
const { generateClipThumbnail, prependThumbnailIntro } = require('./thumbnail_helper');

const DEPS_DIR = process.env.CLIPPER_DEPS_DIR || (
  process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'clipper-studio-deps')
    : path.join(os.tmpdir(), 'clipper-studio-deps')
);
const YTDLP_BIN = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
const YTDLP = fs.existsSync(path.join(DEPS_DIR, YTDLP_BIN))
  ? path.join(DEPS_DIR, YTDLP_BIN)
  : 'yt-dlp';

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

  const clipEntries = Array.isArray(c.subs) && c.subs.length > 0 ? c.subs : entries;
  buildClipAss(clipEntries, c.start, c.end, assFile);

  const baseVf = (c.style || 'blur') === 'blur'
    ? `[0:v]split=2[bg][fg];[bg]scale=90:160:force_original_aspect_ratio=increase,crop=90:160,boxblur=3:2,scale=720:1280[bgb];[fg]crop=iw*0.88:ih*0.88:iw*0.06:ih*0.06,scale=720:-2[fg2];[bgb][fg2]overlay=(W-w)/2:(H-h)/2[v0]`
    : `[0:v]scale=-2:1360,crop=720:1280:(iw-720)/2:40[v0]`;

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

  const outThumb = path.join(outDir, `thumb_${clipNum}.jpg`);
  const generatedThumb = generateClipThumbnail({
    videoFile: rawSlice,
    clipStart: 0,
    clipEnd: dur,
    style: c.style || 'blur',
    hookText: c.title,
    workDir,
    clipNum,
    outJpgPath: outThumb
  });

  if (generatedThumb && fs.existsSync(generatedThumb)) {
    const withThumbMp4 = path.join(workDir, `clip_${clipNum}_thumb.mp4`);
    prependThumbnailIntro(generatedThumb, tmpMp4, withThumbMp4);
    fs.copyFileSync(withThumbMp4, outMp4);
  } else {
    fs.copyFileSync(tmpMp4, outMp4);
  }

  metaClips.push({
    file: outMp4,
    thumbnail: generatedThumb || null,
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
