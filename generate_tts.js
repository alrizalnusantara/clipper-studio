const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
module.paths.push(path.join(process.env.LOCALAPPDATA || 'C:\\Users\\alrizal\\AppData\\Local', 'clipper-studio-deps', 'node_modules'));
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

const script = JSON.parse(fs.readFileSync(path.join(__dirname, 'script.json'), 'utf8'));
const audioDir = path.join(__dirname, 'assets', 'audio');
fs.mkdirSync(audioDir, { recursive: true });

function getAudioDuration(filePath) {
  const out = execFileSync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    filePath
  ], { encoding: 'utf8' }).trim();
  return parseFloat(out);
}

function formatAssTime(sec) {
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const secs = Math.floor(sec % 60);
  const cs = Math.floor((sec - Math.floor(sec)) * 100);
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  return `${hrs}:${pad(mins)}:${pad(secs)}.${pad(cs)}`;
}

function chunkWords(text, maxWords = 3) {
  const words = text.trim().split(/\s+/);
  const chunks = [];
  for (let i = 0; i < words.length; i += maxWords) {
    chunks.push(words.slice(i, i + maxWords).join(' '));
  }
  return chunks;
}

async function main() {
  const tts = new MsEdgeTTS();
  await tts.setMetadata(
    script.voice || 'id-ID-ArdiNeural',
    OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3
  );

  const manifest = [];
  const assEvents = [];
  let cursor = 0;

  for (const scene of script.scenes) {
    const outFile = path.join(audioDir, `${scene.id}.mp3`);
    console.log(`Synthesizing ${scene.id}...`);
    await tts.toFile(audioDir, scene.narration, { rate: script.rate || '+8%' });
    // msedge-tts writes audio.mp3 inside target dir
    const defaultOut = path.join(audioDir, 'audio.mp3');
    if (fs.existsSync(defaultOut)) {
      if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
      fs.renameSync(defaultOut, outFile);
    }

    const dur = getAudioDuration(outFile);
    const padTail = 0.35; // brief punchy pause between scenes
    const sceneDur = Number((dur + padTail).toFixed(3));
    manifest.push({
      id: scene.id,
      audioPath: outFile,
      speechDuration: dur,
      sceneDuration: sceneDur,
      start: Number(cursor.toFixed(3)),
      end: Number((cursor + sceneDur).toFixed(3))
    });

    // Build energetic 3-word subtitle chunks across the speech duration
    const chunks = chunkWords(scene.narration, 3);
    const totalChars = chunks.reduce((acc, c) => acc + c.length, 0) || 1;
    let t = cursor;
    for (let idx = 0; idx < chunks.length; idx++) {
      const c = chunks[idx];
      const frac = c.length / totalChars;
      const chunkDur = dur * frac;
      const startStr = formatAssTime(t);
      const endStr = formatAssTime(t + chunkDur);
      const upper = c.toUpperCase();
      // Alternate vibrant yellow & crisp white with slight pop-in scale
      const colorTag = idx % 2 === 0 ? '{\\c&H00E6FF&}' : '{\\c&HFFFFFF&}';
      const anim = '{\\fscx85\\fscy85\\t(0,90,\\fscx105\\fscy105)\\t(90,180,\\fscx100\\fscy100)}';
      assEvents.push(`Dialogue: 0,${startStr},${endStr},ViralSub,,0,0,0,,${anim}${colorTag}${upper}`);
      t += chunkDur;
    }

    cursor += sceneDur;
  }

  fs.writeFileSync(
    path.join(audioDir, 'manifest.json'),
    JSON.stringify({ totalDuration: Number(cursor.toFixed(3)), scenes: manifest }, null, 2)
  );

  const assHeader = `[Script Info]
Title: GTA VI Viral Short
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: ViralSub,Arial Black,62,&H00FFFFFF,&H0000FFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,6,3,2,85,85,420,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const assPath = path.join(__dirname, 'assets', 'subtitles.ass');
  fs.writeFileSync(assPath, assHeader + assEvents.join('\n') + '\n', 'utf8');
  console.log(`TTS & subtitles done! Total duration: ${cursor.toFixed(2)}s`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
