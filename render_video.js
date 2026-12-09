const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const manifestPath = path.join(__dirname, 'assets', 'audio', 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const clipsDir = path.join(__dirname, 'assets', 'clips');
const outDir = path.join(__dirname, 'output');
fs.mkdirSync(clipsDir, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

function runFfmpeg(args, label) {
  console.log(`[FFmpeg] ${label}...`);
  execFileSync('ffmpeg', ['-y', ...args], {
    cwd: __dirname,
    stdio: 'inherit'
  });
}

// 1. Render each animated 9:16 scene clip with synced padded audio
const clipFiles = [];
for (let i = 0; i < manifest.scenes.length; i++) {
  const s = manifest.scenes[i];
  const imgRel = `assets/scenes/${s.id}.png`;
  const audRel = `assets/audio/${s.id}.mp3`;
  const clipRel = `assets/clips/${s.id}.mp4`;
  const frames = Math.max(1, Math.round(s.sceneDuration * 30));

  // Alternate subtle zoom-in and zoom-out Ken Burns motion
  const zoomExpr = i % 2 === 0
    ? `min(zoom+0.0012,1.14)`
    : `if(eq(on,1),1.12,max(zoom-0.0010,1.0))`;

  const vf = [
    `scale=1080:1920`,
    `zoompan=z='${zoomExpr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1080x1920:fps=30`,
    `fade=t=in:st=0:d=0.18`,
    `fade=t=out:st=${Math.max(0, s.sceneDuration - 0.18).toFixed(3)}:d=0.18`
  ].join(',');

  runFfmpeg([
    '-i', imgRel,
    '-i', audRel,
    '-vf', vf,
    '-af', `apad=whole_dur=${s.sceneDuration.toFixed(3)}`,
    '-t', s.sceneDuration.toFixed(3),
    '-r', '30',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-preset', 'veryfast',
    '-crf', '20',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-ar', '48000',
    '-ac', '2',
    clipRel
  ], `Rendering ${s.id} (${s.sceneDuration}s)`);

  clipFiles.push(clipRel);
}

// 2. Concatenate all scenes into raw merged video
const concatListPath = path.join(clipsDir, 'concat.txt');
fs.writeFileSync(
  concatListPath,
  clipFiles.map((f) => `file '${path.resolve(__dirname, f).replace(/\\/g, '/')}'`).join('\n') + '\n',
  'utf8'
);

const mergedRel = 'assets/clips/merged.mp4';
runFfmpeg([
  '-f', 'concat',
  '-safe', '0',
  '-i', 'assets/clips/concat.txt',
  '-c', 'copy',
  mergedRel
], 'Concatenating all scenes');

// 3. Synthesize subtle copyright-free Vice City synthwave ambient pad BGM
const totalDur = manifest.totalDuration.toFixed(3);
const bgmRel = 'assets/audio/bgm_synthwave.wav';
// Warm minor 7th synthwave chord (A2=110, C3=130.81, E3=164.81, G3=196) with gentle 2Hz pulse
const synthExpr = [
  '0.28*sin(2*PI*110*t)*(0.65+0.35*sin(2*PI*2*t))',
  '0.22*sin(2*PI*130.81*t)',
  '0.18*sin(2*PI*164.81*t)',
  '0.14*sin(2*PI*196*t)*(0.5+0.5*sin(2*PI*0.5*t))',
  '0.12*sin(2*PI*55*t)*(0.6+0.4*sin(2*PI*2*t))'
].join('+');

runFfmpeg([
  '-f', 'lavfi',
  '-i', `aevalsrc=${synthExpr}:s=48000:d=${totalDur}`,
  '-af', `lowpass=f=900,volume=0.14,afade=t=in:st=0:d=1.0,afade=t=out:st=${Math.max(0, manifest.totalDuration - 1.5).toFixed(3)}:d=1.5`,
  '-ac', '2',
  bgmRel
], 'Synthesizing copyright-free synthwave BGM');

// 4. Burn in viral dynamic ASS subtitles + mix voiceover & BGM -> final YouTube Short
const finalRel = 'output/gta6_short_01.mp4';
runFfmpeg([
  '-i', mergedRel,
  '-i', bgmRel,
  '-filter_complex',
  `[0:v]ass=assets/subtitles.ass[vout];[0:a]volume=1.15[vo];[1:a]volume=0.85[bgm];[vo][bgm]amix=inputs=2:duration=first:dropout_transition=2,loudnorm=I=-14:TP=-1.5:LRA=11[aout]`,
  '-map', '[vout]',
  '-map', '[aout]',
  '-c:v', 'libx264',
  '-pix_fmt', 'yuv420p',
  '-preset', 'medium',
  '-crf', '19',
  '-c:a', 'aac',
  '-b:a', '192k',
  '-movflags', '+faststart',
  finalRel
], 'Burning dynamic subtitles & mixing final YouTube Short');

console.log(`SUCCESS! Final video saved to ${path.join(__dirname, finalRel)}`);
