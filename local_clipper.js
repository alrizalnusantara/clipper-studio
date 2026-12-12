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

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: opts.silent ? 'pipe' : 'inherit', cwd: opts.cwd || __dirname });
}

// Parse YouTube json3 subtitle file into clean timed word/phrase events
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

// Mode 1: Download video + json3 subtitles and dump readable transcript
function fetchVideo(videoUrl, lang = 'id') {
  const idMatch = videoUrl.match(/(?:v=|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  const vidId = idMatch ? idMatch[1] : `vid_${Date.now()}`;
  const workDir = path.join(DEPS_DIR, 'cache', vidId);
  fs.mkdirSync(workDir, { recursive: true });

  console.log(`[1/2] Downloading video & ${lang} subtitles (${vidId})...`);
  const ytdlpArgs = [
    '--js-runtimes', 'node',
    '-f', 'bestvideo[height<=720][vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/best[height<=720]',
    '--merge-output-format', 'mp4',
    '--write-auto-subs', '--write-subs',
    '--sub-langs', lang,
    '--sub-format', 'json3',
    '--sleep-subtitles', '2',
    '-o', path.join(workDir, 'source.%(ext)s')
  ];
  if (process.env.YT_COOKIES_FILE && fs.existsSync(process.env.YT_COOKIES_FILE)) {
    ytdlpArgs.push('--cookies', process.env.YT_COOKIES_FILE);
  }
  ytdlpArgs.push(videoUrl);
  run(YTDLP, ytdlpArgs);

  const files = fs.readdirSync(workDir);
  const subFile = files.find((f) => f.endsWith(`.${lang}.json3`)) || files.find((f) => f.endsWith('.json3'));
  const videoFile = path.join(workDir, 'source.mp4');

  if (!fs.existsSync(videoFile)) throw new Error('source.mp4 gagal didownload');

  let entries = [];
  if (subFile) {
    entries = parseJson3(path.join(workDir, subFile));
    const readable = entries
      .map((e) => `[${e.start.toFixed(1)}s - ${e.end.toFixed(1)}s] ${e.text}`)
      .join('\n');
    fs.writeFileSync(path.join(workDir, 'transcript.txt'), readable, 'utf8');
  }

  console.log(`\nREADY! Workdir: ${workDir}`);
  console.log(`Video     : ${videoFile}`);
  console.log(`Subtitles : ${subFile ? path.join(workDir, subFile) : 'NONE'} (${entries.length} lines)`);
}

// Mode 2: Render zero-watermark 9:16 clips from a clips plan JSON
function renderClips(planPath) {
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  const workDir = path.join(DEPS_DIR, 'cache', plan.videoId);
  const videoFile = path.join(workDir, 'source.mp4');
  const files = fs.readdirSync(workDir);
  const subFile = files.find((f) => f.endsWith(`.${plan.lang || 'id'}.json3`)) || files.find((f) => f.endsWith('.json3'));
  const entries = subFile ? parseJson3(path.join(workDir, subFile)) : [];

  const outDir = path.join(__dirname, 'output', plan.outDirName || `local_${plan.videoId}`);
  fs.mkdirSync(outDir, { recursive: true });

  const metaClips = [];
  for (let i = 0; i < plan.clips.length; i++) {
    const c = plan.clips[i];
    const clipNum = String(i + 1).padStart(2, '0');
    const outMp4 = path.join(outDir, `clip_${clipNum}.mp4`);
    const assFile = path.join(workDir, `clip_${clipNum}.ass`);
    const dur = Number((c.end - c.start).toFixed(2));
    const clipEntries = Array.isArray(c.subs) && c.subs.length > 0 ? c.subs : entries;

    buildClipAss(clipEntries, c.start, c.end, assFile);

    // Style: 'center' (9:16 slightly zoomed to strip top/bottom edge bars) or 'blur' (6% edge-cropped 16:9 over blurred 9:16 bg to strip corner watermarks)
    const style = c.style || 'center';
    const baseVf = style === 'blur'
      ? `[0:v]split=2[bg][fg];[bg]scale=90:160:force_original_aspect_ratio=increase,crop=90:160,boxblur=3:2,scale=720:1280[bgb];[fg]crop=iw*0.88:ih*0.88:iw*0.06:ih*0.06,scale=720:-2[fg2];[bgb][fg2]overlay=(W-w)/2:(H-h)/2[v0]`
      : `[0:v]scale=-2:1360,crop=720:1280:(iw-720)/2:40[v0]`;

    const tmpMp4 = path.join(workDir, `clip_${clipNum}.mp4`);
    // Run ffmpeg from workDir so ass=clip_XX.ass needs zero Windows path escaping!
    const filterComplex = `${baseVf};[v0]ass=clip_${clipNum}.ass[vout];[0:a]loudnorm=I=-14:TP=-1.5:LRA=11[aout]`;

    console.log(`\n[Clip ${clipNum}/${plan.clips.length}] Rendering ${dur}s (${c.title}) [ZERO WATERMARK]...`);
    run('ffmpeg', [
      '-y',
      '-ss', String(c.start),
      '-t', String(dur),
      '-i', videoFile,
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
    ], { cwd: workDir });

    const outThumb = path.join(outDir, `thumb_${clipNum}.jpg`);
    const generatedThumb = generateClipThumbnail({
      videoFile,
      clipStart: c.start,
      clipEnd: c.end,
      style,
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
  console.log(`\nSEMUA ${metaClips.length} KLIP TANPA WATERMARK SELESAI -> ${outDir}`);
}

const cmd = process.argv[2];
if (cmd === 'fetch') {
  fetchVideo(process.argv[3], process.argv[4] || 'id');
} else if (cmd === 'render') {
  renderClips(process.argv[3]);
} else {
  console.log('Usage:');
  console.log('  node local_clipper.js fetch <youtube_url> [lang=id]');
  console.log('  node local_clipper.js render <clips_plan.json>');
}
