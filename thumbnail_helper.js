const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function escapeAssText(s) {
  return String(s || '').replace(/[{}]/g, '').replace(/\r?\n/g, ' ').trim();
}

// Wrap uppercase headline into up to 4 punchy lines for 52px Arial Black
function wrapCardLines(text, maxCharsPerLine = 19, maxLines = 4) {
  const clean = String(text || '')
    .replace(/#\w+/g, '')
    .replace(/['"`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
  const words = clean.split(' ').filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length > maxCharsPerLine && cur) {
      lines.push(cur);
      cur = w;
      if (lines.length >= maxLines) break;
    } else {
      cur = next;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}

// Highlight key words in Gold (#FFD44F -> BGR &H4FD4FF&) and Crimson (#FF3B4A -> BGR &H4A3BFF&)
function formatEditorialHeadline(lines) {
  const words = lines.join(' ').split(' ').filter(Boolean);
  const total = words.length;
  const goldStart = Math.max(1, Math.floor(total * 0.2));
  const goldEnd = Math.min(total - 2, Math.ceil(total * 0.65));
  const redStart = Math.max(goldEnd + 1, total - Math.max(1, Math.floor(total * 0.25)));

  let idx = 0;
  return lines.map((line) => {
    const lineWords = line.split(' ');
    const styled = lineWords.map((w) => {
      let colorTag = '{\\c&HFFFFFF&}';
      if (idx >= redStart) {
        colorTag = '{\\c&H4A3BFF&}';
      } else if (idx >= goldStart && idx <= goldEnd) {
        colorTag = '{\\c&H4FD4FF&}';
      }
      idx++;
      return `${colorTag}${escapeAssText(w)}`;
    });
    return styled.join(' ');
  }).join('\\N');
}

function buildThumbnailAss(hookText, outAssPath) {
  const lines = wrapCardLines(hookText, 19, 4);
  const styledText = formatEditorialHeadline(lines);

  const lineH = 58;
  const textH = Math.max(116, lines.length * lineH);
  const headlineY = 985 - textH;
  const barY = headlineY + 4;
  const barH = Math.max(108, textH - 6);
  const dividerY = headlineY + textH + 20;

  const gradEvents = [
    { y: 600, h: 680, a: 'EE' },
    { y: 650, h: 630, a: 'DC' },
    { y: 700, h: 580, a: 'C4' },
    { y: 760, h: 520, a: 'A4' },
    { y: 830, h: 450, a: '7C' },
    { y: 910, h: 370, a: '4E' },
    { y: 1000, h: 280, a: '22' }
  ].map((g, idx) =>
    `Dialogue: ${idx},0:00:00.00,0:00:05.00,Gfx,,0,0,0,,{\\an7\\pos(0,${g.y})\\bord0\\shad0\\1c&H08080C&\\1a&H${g.a}&\\p1}m 0 0 l 720 0 l 720 ${g.h} l 0 ${g.h}{\\p0}`
  ).join('\n');

  const ass = `[Script Info]
Title: Premium Editorial Thumbnail
ScriptType: v4.00+
PlayResX: 720
PlayResY: 1280
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Gfx,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: Headline,Arial Black,50,&H00FFFFFF,&H000000FF,&H00000000,&H99000000,-1,0,0,0,100,100,0,0,1,3,4,7,0,0,0,1
Style: Sub,Arial,21,&H00CCCCCC,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,2,0,1,0,0,7,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${gradEvents}
Dialogue: 9,0:00:00.00,0:00:05.00,Gfx,,0,0,0,,{\\an7\\pos(44,${barY})\\bord0\\shad0\\1c&H37AFD4&\\p1}m 0 0 l 8 0 l 8 ${barH} l 0 ${barH}{\\p0}
Dialogue: 10,0:00:00.00,0:00:05.00,Headline,,0,0,0,,{\\an7\\pos(68,${headlineY})\\fsp-1}${styledText}
Dialogue: 9,0:00:00.00,0:00:05.00,Gfx,,0,0,0,,{\\an7\\pos(44,${dividerY})\\bord0\\shad0\\1c&HFFFFFF&\\1a&HB0&\\p1}m 0 0 l 632 0 l 632 2 l 0 2{\\p0}
Dialogue: 10,0:00:00.00,0:00:05.00,Sub,,0,0,0,,{\\an7\\pos(44,${dividerY + 14})\\bord0\\shad0\\1c&HD4D4DC&}SHORTS EKSKLUSIF  •  TONTON SEKARANG
`;
  fs.writeFileSync(outAssPath, ass, 'utf8');
}

/**
 * Sample 5 frames inside [clipStart, clipEnd], pick the sharpest/richest frame,
 * and render a 720x1280 Dark Editorial Shorts thumbnail without channel branding.
 */
function generateClipThumbnail({ videoFile, clipStart, clipEnd, style, hookText, workDir, clipNum, outJpgPath }) {
  const dur = Math.max(2, clipEnd - clipStart);
  const fracs = [0.15, 0.30, 0.45, 0.60, 0.75];
  const baseVf = style === 'blur'
    ? `[0:v]split=2[bg][fg];[bg]scale=90:160:force_original_aspect_ratio=increase,crop=90:160,boxblur=3:2,scale=720:1280[bgb];[fg]crop=iw*0.88:ih*0.88:iw*0.06:ih*0.06,scale=720:-2[fg2];[bgb][fg2]overlay=(W-w)/2:(H-h)/2,eq=contrast=1.10:saturation=1.20:brightness=-0.02[v0]`
    : `[0:v]scale=-2:1360,crop=720:1280:(iw-720)/2:40,eq=contrast=1.10:saturation=1.20:brightness=-0.02[v0]`;

  let bestFrame = null;
  let bestSize = -1;

  for (let i = 0; i < fracs.length; i++) {
    const ts = (clipStart + dur * fracs[i]).toFixed(2);
    const candPath = path.join(workDir, `thumb_cand_${clipNum}_${i}.jpg`);
    try {
      execFileSync('ffmpeg', [
        '-y', '-ss', ts, '-i', videoFile,
        '-frames:v', '1',
        '-filter_complex', baseVf,
        '-map', '[v0]',
        '-q:v', '3',
        candPath
      ], { stdio: 'ignore' });
      if (fs.existsSync(candPath)) {
        const sz = fs.statSync(candPath).size;
        if (sz > bestSize) {
          bestSize = sz;
          bestFrame = candPath;
        }
      }
    } catch { /* ignore single frame error */ }
  }

  if (!bestFrame) return null;

  const assName = `thumb_${clipNum}.ass`;
  const assPath = path.join(workDir, assName);
  buildThumbnailAss(hookText, assPath);

  const absOut = path.resolve(outJpgPath);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  execFileSync('ffmpeg', [
    '-y', '-i', bestFrame,
    '-vf', `ass=${assName}`,
    '-q:v', '2',
    absOut
  ], { cwd: workDir, stdio: 'ignore' });

  for (let i = 0; i < fracs.length; i++) {
    const p = path.join(workDir, `thumb_cand_${clipNum}_${i}.jpg`);
    if (fs.existsSync(p)) try { fs.unlinkSync(p); } catch {}
  }

  return fs.existsSync(absOut) ? absOut : null;
}

/**
 * Prepend a crisp 0.16s thumbnail frame at frame 0 of the Short MP4 so
 * YouTube Shorts' auto-frame picker & grid display the hook thumbnail.
 */
function prependThumbnailIntro(thumbJpg, rawMp4, finalMp4) {
  execFileSync('ffmpeg', [
    '-y',
    '-loop', '1', '-t', '0.16', '-framerate', '30', '-i', path.resolve(thumbJpg),
    '-f', 'lavfi', '-t', '0.16', '-i', 'anullsrc=r=44100:cl=stereo',
    '-i', path.resolve(rawMp4),
    '-filter_complex', '[0:v]scale=720:1280,setsar=1[v0];[2:v]scale=720:1280,setsar=1[v1];[v0][1:a][v1][2:a]concat=n=2:v=1:a=1[vout][aout]',
    '-map', '[vout]',
    '-map', '[aout]',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-preset', 'ultrafast',
    '-crf', '22',
    '-c:a', 'aac',
    '-b:a', '160k',
    '-movflags', '+faststart',
    path.resolve(finalMp4)
  ], { stdio: 'ignore' });
}

module.exports = { generateClipThumbnail, buildThumbnailAss, prependThumbnailIntro };
