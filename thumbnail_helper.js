const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const CHANNEL_HANDLE = process.env.CHANNEL_HANDLE || '@ClippersIndonesia';

function escapeAssText(s) {
  return String(s || '').replace(/[{}]/g, '').replace(/\r?\n/g, ' ').trim();
}

// Wrap text into up to 4 balanced lines for the white thumbnail card
function wrapCardLines(text, maxCharsPerLine = 28, maxLines = 4) {
  const clean = String(text || '').replace(/#\w+/g, '').replace(/\s+/g, ' ').trim();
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

// Highlight the first quoted phrase or key middle words in crimson red (#C62828 -> BGR &H2828C6&)
function formatCardTextWithHighlight(lines) {
  const full = lines.join('\n');
  const words = full.split(' ');
  const total = words.length;
  const hiStart = Math.max(1, Math.floor(total * 0.25));
  const hiEnd = Math.min(total - 1, Math.ceil(total * 0.65));

  let idx = 0;
  return lines.map((line) => {
    const lineWords = line.split(' ');
    const styled = lineWords.map((w) => {
      const isHi = idx >= hiStart && idx <= hiEnd;
      idx++;
      const safe = escapeAssText(w);
      return isHi ? `{\\c&H2828C6&}${safe}{\\c&H141414&}` : safe;
    });
    return styled.join(' ');
  }).join('\\N');
}

// Rounded rectangle ASS vector path (\p1) at origin (0,0) with width w, height h, radius r
function roundedRectPath(w, h, r) {
  const k = Math.round(r * 0.55);
  return [
    `m ${r} 0`,
    `l ${w - r} 0`,
    `b ${w - r + k} 0 ${w} ${r - k} ${w} ${r}`,
    `l ${w} ${h - r}`,
    `b ${w} ${h - r + k} ${w - r + k} ${h} ${w - r} ${h}`,
    `l ${r} ${h}`,
    `b ${r - k} ${h} 0 ${h - r + k} 0 ${h - r}`,
    `l 0 ${r}`,
    `b 0 ${r - k} ${r - k} 0 ${r} 0`
  ].join(' ');
}

function buildThumbnailAss(hookText, outAssPath) {
  const lines = wrapCardLines(hookText, 27, 4);
  const styledText = formatCardTextWithHighlight(lines);

  const cardX = 56;
  const cardW = 608;
  const lineH = 38;
  const cardH = Math.max(116, 40 + lines.length * lineH);
  const cardY = 720;

  const pillX = 56;
  const pillY = cardY - 44;
  const pillW = Math.min(340, Math.round(32 + CHANNEL_HANDLE.length * 10.5));
  const pillH = 36;

  const cardPath = roundedRectPath(cardW, cardH, 18);
  const pillPath = roundedRectPath(pillW, pillH, 16);

  const ass = `[Script Info]
Title: Shorts Hook Thumbnail
ScriptType: v4.00+
PlayResX: 720
PlayResY: 1280
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: CardText,Arial,33,&H00141414,&H000000FF,&H00FFFFFF,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: PillText,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:05.00,CardText,,0,0,0,,{\\an7\\pos(${cardX + 4},${cardY + 5})\\bord0\\shad0\\1c&H000000&\\1a&HA8&\\p1}${cardPath}{\\p0}
Dialogue: 1,0:00:00.00,0:00:05.00,CardText,,0,0,0,,{\\an7\\pos(${cardX},${cardY})\\bord0\\shad0\\1c&HFFFFFF&\\1a&H0A&\\p1}${cardPath}{\\p0}
Dialogue: 2,0:00:00.00,0:00:05.00,PillText,,0,0,0,,{\\an7\\pos(${pillX},${pillY})\\bord0\\shad0\\1c&H141414&\\1a&H28&\\p1}${pillPath}{\\p0}
Dialogue: 3,0:00:00.00,0:00:05.00,PillText,,0,0,0,,{\\an7\\pos(${pillX + 16},${pillY + 8})\\bord0\\shad0}${escapeAssText(CHANNEL_HANDLE)}
Dialogue: 3,0:00:00.00,0:00:05.00,CardText,,0,0,0,,{\\an7\\pos(${cardX + 24},${cardY + 24})\\bord0\\shad0\\1c&H141414&}${styledText}
`;
  fs.writeFileSync(outAssPath, ass, 'utf8');
}

/**
 * Sample 5 frames inside [clipStart, clipEnd], pick the sharpest/richest frame,
 * and render a 720x1280 Shorts thumbnail with the white hook card + red highlights.
 */
function generateClipThumbnail({ videoFile, clipStart, clipEnd, style, hookText, workDir, clipNum, outJpgPath }) {
  const dur = Math.max(2, clipEnd - clipStart);
  const fracs = [0.15, 0.30, 0.45, 0.60, 0.75];
  const baseVf = style === 'blur'
    ? `[0:v]split=2[bg][fg];[bg]scale=90:160:force_original_aspect_ratio=increase,crop=90:160,boxblur=3:2,scale=720:1280[bgb];[fg]scale=720:-2[fg2];[bgb][fg2]overlay=(W-w)/2:(H-h)/2[v0]`
    : `[0:v]scale=-2:1280,crop=720:1280[v0]`;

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
 * YouTube Shorts' auto-frame picker & grid display the hook card thumbnail.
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
