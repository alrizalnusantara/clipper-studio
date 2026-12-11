const fs = require('fs');

function formatAssTime(sec) {
  const s = Math.max(0, sec);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  const cs = Math.floor((s - Math.floor(s)) * 100);
  const pad = (n) => String(n).padStart(2, '0');
  return `${hrs}:${pad(mins)}:${pad(secs)}.${pad(cs)}`;
}

// Split words into short, punchy chunks that never exceed safe horizontal width
function splitSubtitleChunks(text, maxWords = 3, maxChars = 18) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const chunks = [];
  let current = [];
  let currentLen = 0;

  for (const w of words) {
    const nextLen = current.length === 0 ? w.length : currentLen + 1 + w.length;
    if (current.length > 0 && (current.length >= maxWords || nextLen > maxChars)) {
      chunks.push(current.join(' '));
      current = [w];
      currentLen = w.length;
    } else {
      current.push(w);
      currentLen = nextLen;
    }
  }
  if (current.length > 0) {
    chunks.push(current.join(' '));
  }
  return chunks;
}

/**
 * Build Hormozi-style dynamic ASS captions for a specific [clipStart, clipEnd] window.
 * Uses WrapStyle: 0 and safe margins/font size so text never overflows 720x1280 frames.
 */
function buildClipAss(entries, clipStart, clipEnd, outAssPath) {
  const assHeader = `[Script Info]
Title: Zero-Watermark Pro Short
ScriptType: v4.00+
PlayResX: 720
PlayResY: 1280
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: ViralSub,Arial Black,38,&H00FFFFFF,&H0000FFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,4,2,2,60,60,270,1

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

    const chunks = splitSubtitleChunks(e.text, 3, 18);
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

module.exports = { formatAssTime, splitSubtitleChunks, buildClipAss };
