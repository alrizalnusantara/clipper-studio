const fs = require('fs');
const path = require('path');
module.paths.push(path.join(process.env.LOCALAPPDATA || 'C:\\Users\\alrizal\\AppData\\Local', 'clipper-studio-deps', 'node_modules'));
const { Resvg } = require('@resvg/resvg-js');

const script = JSON.parse(fs.readFileSync(path.join(__dirname, 'script.json'), 'utf8'));
const outDir = path.join(__dirname, 'assets', 'scenes');
fs.mkdirSync(outDir, { recursive: true });

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function palmTree(x, y, scale, flip = 1) {
  return `
    <g transform="translate(${x}, ${y}) scale(${scale * flip}, ${scale})">
      <path d="M0,0 C-15,-120 -35,-240 -20,-380 C-10,-380 5,-380 12,-380 C-2,-240 20,-120 28,0 Z" fill="#0d0618"/>
      <g transform="translate(-4, -375)" fill="#0d0618">
        <path d="M0,0 C-70,-60 -150,-50 -200,-5 C-140,-20 -75,-18 0,10 Z"/>
        <path d="M0,0 C-90,-10 -160,30 -195,95 C-135,55 -70,35 0,15 Z"/>
        <path d="M0,0 C-40,-95 -105,-125 -155,-110 C-100,-85 -50,-50 0,5 Z"/>
        <path d="M0,0 C65,-75 145,-70 205,-25 C140,-35 75,-25 0,10 Z"/>
        <path d="M0,0 C90,-15 165,20 200,85 C135,50 75,30 0,15 Z"/>
        <path d="M0,0 C30,-95 95,-130 150,-115 C95,-85 45,-50 0,5 Z"/>
      </g>
    </g>`;
}

function perspectiveGrid(yStart, color = '#ff2a85', opacity = 0.45) {
  let lines = '';
  // horizontal lines with perspective spacing
  for (let i = 0; i <= 12; i++) {
    const t = Math.pow(i / 12, 1.8);
    const y = Math.round(yStart + t * (1920 - yStart));
    lines += `<line x1="0" y1="${y}" x2="1080" y2="${y}" stroke="${color}" stroke-width="${1.5 + t * 2.5}" opacity="${(opacity * (0.3 + 0.7 * t)).toFixed(2)}"/>`;
  }
  // radiating vertical lines from vanishing point (540, yStart)
  for (let i = -8; i <= 8; i++) {
    const xEnd = 540 + i * 240;
    lines += `<line x1="540" y1="${yStart}" x2="${xEnd}" y2="1920" stroke="${color}" stroke-width="2" opacity="${(opacity * 0.7).toFixed(2)}"/>`;
  }
  return lines;
}

function skylineBuildings(yBase) {
  const specs = [
    [0, 95, 320], [90, 80, 440], [165, 110, 290], [270, 90, 520],
    [355, 70, 380], [420, 120, 470], [535, 85, 560], [615, 100, 410],
    [710, 90, 490], [795, 115, 340], [905, 85, 460], [985, 100, 360]
  ];
  let out = '';
  for (const [x, w, h] of specs) {
    const y = yBase - h;
    out += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#0f0720"/>`;
    // neon windows
    for (let wy = y + 24; wy < yBase - 30; wy += 28) {
      for (let wx = x + 14; wx < x + w - 16; wx += 22) {
        if (((wx * 7 + wy * 13) % 5) !== 0) {
          const col = ((wx + wy) % 3 === 0) ? '#00f5d4' : '#ff4ecd';
          out += `<rect x="${wx}" y="${wy}" width="10" height="14" fill="${col}" opacity="0.55"/>`;
        }
      }
    }
  }
  return out;
}

function renderArtwork(theme) {
  if (theme === 'sunset_highway') {
    return `
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#120428"/>
          <stop offset="42%" stop-color="#4c0b5f"/>
          <stop offset="68%" stop-color="#ff2a85"/>
          <stop offset="82%" stop-color="#ff8c42"/>
          <stop offset="100%" stop-color="#0b031a"/>
        </linearGradient>
        <linearGradient id="sun" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#fff066"/>
          <stop offset="55%" stop-color="#ff5e62"/>
          <stop offset="100%" stop-color="#ff1e8e"/>
        </linearGradient>
        <clipPath id="sunClip">
          <rect x="200" y="650" width="680" height="290"/>
          <rect x="200" y="956" width="680" height="36"/>
          <rect x="200" y="1008" width="680" height="28"/>
          <rect x="200" y="1052" width="680" height="22"/>
          <rect x="200" y="1090" width="680" height="16"/>
        </clipPath>
      </defs>
      <rect width="1080" height="1920" fill="url(#bg)"/>
      <circle cx="540" cy="950" r="290" fill="url(#sun)" clip-path="url(#sunClip)" opacity="0.95"/>
      ${skylineBuildings(1300)}
      <rect x="0" y="1300" width="1080" height="620" fill="#090218"/>
      ${perspectiveGrid(1300, '#ff2a85', 0.6)}
      <!-- Highway glow -->
      <polygon points="480,1300 600,1300 840,1920 240,1920" fill="#140826" opacity="0.9"/>
      <line x1="540" y1="1300" x2="540" y2="1920" stroke="#ffe600" stroke-width="8" stroke-dasharray="40 30"/>
      <line x1="480" y1="1300" x2="240" y2="1920" stroke="#00f5d4" stroke-width="6"/>
      <line x1="600" y1="1300" x2="840" y2="1920" stroke="#ff2a85" stroke-width="6"/>
      ${palmTree(110, 1480, 1.15, 1)}
      ${palmTree(970, 1480, 1.15, -1)}
    `;
  }

  if (theme === 'npc_ai') {
    return `
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#071a2f"/>
          <stop offset="50%" stop-color="#0d3b66"/>
          <stop offset="100%" stop-color="#1a0933"/>
        </linearGradient>
        <radialGradient id="glow" cx="50%" cy="52%" r="45%">
          <stop offset="0%" stop-color="#00f5d4" stop-opacity="0.35"/>
          <stop offset="100%" stop-color="#00f5d4" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <rect width="1080" height="1920" fill="url(#bg)"/>
      <rect width="1080" height="1920" fill="url(#glow)"/>
      ${perspectiveGrid(1260, '#00f5d4', 0.35)}
      <!-- AI Radar / Neural HUD Rings -->
      <g transform="translate(540, 1000)">
        <circle r="330" fill="none" stroke="#00f5d4" stroke-width="3" stroke-dasharray="18 14" opacity="0.5"/>
        <circle r="245" fill="none" stroke="#ff2a85" stroke-width="4" stroke-dasharray="60 20" opacity="0.7"/>
        <circle r="160" fill="none" stroke="#00f5d4" stroke-width="3" opacity="0.8"/>
        <!-- Stylized NPC Silhouette -->
        <circle cx="0" cy="-65" r="52" fill="#00f5d4" opacity="0.9"/>
        <path d="M-95,125 C-95,35 -55,5 0,5 C55,5 95,35 95,125 Z" fill="#00f5d4" opacity="0.85"/>
        <!-- Memory Nodes -->
        <line x1="110" y1="-110" x2="250" y2="-210" stroke="#ffe600" stroke-width="3"/>
        <circle cx="250" cy="-210" r="14" fill="#ffe600"/>
        <rect x="270" y="-238" width="210" height="54" rx="10" fill="#091529" stroke="#ffe600" stroke-width="2"/>
        <text x="375" y="-203" text-anchor="middle" fill="#ffe600" font-family="Arial Black, sans-serif" font-size="22">MEMORY: ON</text>

        <line x1="-115" y1="-90" x2="-245" y2="-185" stroke="#ff2a85" stroke-width="3"/>
        <circle cx="-245" cy="-185" r="14" fill="#ff2a85"/>
        <rect x="-470" y="-213" width="210" height="54" rx="10" fill="#091529" stroke="#ff2a85" stroke-width="2"/>
        <text x="-365" y="-178" text-anchor="middle" fill="#ff2a85" font-family="Arial Black, sans-serif" font-size="22">AI REACTION</text>
      </g>
    `;
  }

  if (theme === 'storm_water') {
    let rain = '';
    for (let i = 0; i < 65; i++) {
      const rx = (i * 97) % 1080;
      const ry = (i * 173) % 1400;
      rain += `<line x1="${rx}" y1="${ry}" x2="${rx - 22}" y2="${ry + 90}" stroke="#72efdd" stroke-width="2.5" opacity="0.45"/>`;
    }
    return `
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#050b18"/>
          <stop offset="55%" stop-color="#0d2547"/>
          <stop offset="100%" stop-color="#041226"/>
        </linearGradient>
      </defs>
      <rect width="1080" height="1920" fill="url(#bg)"/>
      <!-- Lightning bolt -->
      <polyline points="720,420 650,620 715,640 610,890 675,905 585,1120" fill="none" stroke="#9bf6ff" stroke-width="10" opacity="0.85"/>
      <polyline points="720,420 650,620 715,640 610,890 675,905 585,1120" fill="none" stroke="#ffffff" stroke-width="4"/>
      ${skylineBuildings(1340)}
      <!-- Ocean / Flooded waves -->
      <path d="M0,1340 Q180,1280 360,1340 T720,1340 T1080,1340 L1080,1920 L0,1920 Z" fill="#063970" opacity="0.9"/>
      <path d="M0,1450 Q220,1380 440,1450 T880,1450 T1080,1430 L1080,1920 L0,1920 Z" fill="#0077b6" opacity="0.75"/>
      <path d="M0,1580 Q270,1510 540,1580 T1080,1580 L1080,1920 L0,1920 Z" fill="#00b4d8" opacity="0.55"/>
      ${rain}
      ${palmTree(130, 1520, 1.05, 1)}
    `;
  }

  if (theme === 'neon_interior') {
    return `
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#19052b"/>
          <stop offset="50%" stop-color="#3a0ca3"/>
          <stop offset="100%" stop-color="#10002b"/>
        </linearGradient>
      </defs>
      <rect width="1080" height="1920" fill="url(#bg)"/>
      ${perspectiveGrid(1280, '#f72585', 0.5)}
      <!-- Neon Portal / Club Entrance -->
      <g transform="translate(540, 1020)">
        <rect x="-260" y="-340" width="520" height="620" rx="28" fill="#0b031a" stroke="#f72585" stroke-width="10"/>
        <rect x="-220" y="-300" width="440" height="540" rx="18" fill="#15072e" stroke="#4cc9f0" stroke-width="6"/>
        <rect x="-150" y="-210" width="300" height="390" rx="12" fill="#240046" stroke="#ffe600" stroke-width="5"/>
        <!-- Neon Sign -->
        <rect x="-210" y="-420" width="420" height="72" rx="14" fill="#090218" stroke="#00f5d4" stroke-width="5"/>
        <text x="0" y="-372" text-anchor="middle" fill="#00f5d4" font-family="Arial Black, sans-serif" font-size="38" letter-spacing="6">VICE CLUB</text>
        <!-- Spotlights -->
        <polygon points="-220,-300 -40,240 -140,240" fill="#f72585" opacity="0.22"/>
        <polygon points="220,-300 40,240 140,240" fill="#4cc9f0" opacity="0.22"/>
      </g>
    `;
  }

  if (theme === 'aerial_city') {
    let blocks = '';
    for (let row = 0; row < 6; row++) {
      for (let col = 0; col < 5; col++) {
        const bx = 110 + col * 185;
        const by = 640 + row * 175;
        const accent = ((row + col) % 2 === 0) ? '#ff2a85' : '#00f5d4';
        blocks += `<rect x="${bx}" y="${by}" width="130" height="120" rx="10" fill="#14092d" stroke="${accent}" stroke-width="3" opacity="0.85"/>`;
      }
    }
    return `
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#10002b"/>
          <stop offset="50%" stop-color="#240046"/>
          <stop offset="100%" stop-color="#03071e"/>
        </linearGradient>
      </defs>
      <rect width="1080" height="1920" fill="url(#bg)"/>
      ${blocks}
      <!-- Glowing Highway Cross -->
      <line x1="0" y1="1080" x2="1080" y2="1080" stroke="#ffe600" stroke-width="10" opacity="0.85"/>
      <line x1="540" y1="540" x2="540" y2="1780" stroke="#00f5d4" stroke-width="10" opacity="0.85"/>
      <circle cx="540" cy="1080" r="110" fill="#090218" stroke="#ff2a85" stroke-width="8"/>
      <circle cx="540" cy="1080" r="45" fill="#ff2a85" opacity="0.85"/>
    `;
  }

  // gaming_pc
  return `
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#090418"/>
        <stop offset="50%" stop-color="#2a0845"/>
        <stop offset="100%" stop-color="#071a2f"/>
      </linearGradient>
    </defs>
    <rect width="1080" height="1920" fill="url(#bg)"/>
    ${perspectiveGrid(1320, '#00f5d4', 0.4)}
    <!-- RGB PC Case + Monitor -->
    <g transform="translate(540, 1020)">
      <!-- Monitor -->
      <rect x="-340" y="-260" width="440" height="270" rx="18" fill="#0d061c" stroke="#00f5d4" stroke-width="7"/>
      <rect x="-315" y="-235" width="390" height="220" rx="8" fill="#ff2a85" opacity="0.3"/>
      <text x="-120" y="-110" text-anchor="middle" fill="#ffffff" font-family="Arial Black, sans-serif" font-size="64">GTA VI</text>
      <rect x="-150" y="10" width="60" height="65" fill="#1e1538"/>
      <rect x="-220" y="70" width="200" height="18" rx="9" fill="#00f5d4"/>
      <!-- PC Tower -->
      <rect x="140" y="-240" width="200" height="330" rx="18" fill="#0f0722" stroke="#ff2a85" stroke-width="7"/>
      <circle cx="240" cy="-145" r="48" fill="none" stroke="#00f5d4" stroke-width="8"/>
      <circle cx="240" cy="-35" r="48" fill="none" stroke="#ff2a85" stroke-width="8"/>
      <circle cx="240" cy="40" r="18" fill="#ffe600"/>
    </g>
  `;
}

function buildSvg(scene, idx) {
  const artwork = renderArtwork(scene.theme);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
  ${artwork}
  <!-- Top & bottom cinematic vignette for readability -->
  <defs>
    <linearGradient id="topVig" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#05010d" stop-opacity="0.92"/>
      <stop offset="100%" stop-color="#05010d" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="botVig" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#05010d" stop-opacity="0"/>
      <stop offset="100%" stop-color="#05010d" stop-opacity="0.95"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="1080" height="580" fill="url(#topVig)"/>
  <rect x="0" y="1350" width="1080" height="570" fill="url(#botVig)"/>

  <!-- Top Pill Badge -->
  <rect x="290" y="175" width="500" height="68" rx="34" fill="#ff2a85" opacity="0.95"/>
  <text x="540" y="222" text-anchor="middle" fill="#ffffff" font-family="Arial Black, Impact, sans-serif" font-size="34" font-weight="900" letter-spacing="3">${escapeXml(scene.badge)}</text>

  <!-- Main Hook Headline -->
  <text x="540" y="345" text-anchor="middle" fill="#ffffff" font-family="Arial Black, Impact, sans-serif" font-size="60" font-weight="900">${escapeXml(scene.headline)}</text>
  <text x="540" y="418" text-anchor="middle" fill="#00f5d4" font-family="Arial, sans-serif" font-size="38" font-weight="700">${escapeXml(scene.sub)}</text>

  <!-- Scene Progress Dots -->
  ${script.scenes.map((_, i) => {
    const cx = 540 - ((script.scenes.length - 1) * 34) / 2 + i * 34;
    const fill = i === idx ? '#ffe600' : '#ffffff';
    const op = i === idx ? '1' : '0.35';
    return `<circle cx="${cx}" cy="480" r="${i === idx ? 10 : 7}" fill="${fill}" opacity="${op}"/>`;
  }).join('')}
</svg>`;
}

for (let i = 0; i < script.scenes.length; i++) {
  const scene = script.scenes[i];
  const svg = buildSvg(scene, i);
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1080 },
    font: { loadSystemFonts: true }
  });
  const pngData = resvg.render();
  const outPath = path.join(outDir, `${scene.id}.png`);
  fs.writeFileSync(outPath, pngData.asPng());
  console.log(`Generated ${outPath}`);
}
