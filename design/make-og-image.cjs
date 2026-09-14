const sharp = require('sharp');
const fs = require('fs');
const path = require('path');

// Brambletally palette (from src/pages/index.astro :root, light mode)
const BG = '#f3ecdc';
const CARD = '#fbf6ea';
const BORDER = '#e0d4b8';
const BORDER_STRONG = '#a89670';
const TEXT = '#2a2230';
const TEXT_SUB = '#4a3f4e';
const TEXT_MUTED = '#6f6374';
const ACCENT = '#6b3457';
const ACCENT2 = '#4b6b3a';
const GOLD = '#9a7526';

const W = 1200, H = 630;

// Vine-and-berry divider path, lifted verbatim from emptyVine()/.hero-ornament
// in the real site (public/app.js + src/pages/index.astro), scaled up.
function vine(x, y, scale, opacity = 1) {
  return `
  <g transform="translate(${x},${y}) scale(${scale})" opacity="${opacity}">
    <path d="M 0 14 Q 50 6, 100 14 T 200 14" fill="none" stroke="${BORDER_STRONG}" stroke-width="1.4" opacity="0.6"/>
    <circle cx="100" cy="10" r="5" fill="${ACCENT}" opacity="0.7"/>
    <circle cx="93" cy="14" r="4" fill="${ACCENT}" opacity="0.5"/>
    <circle cx="107" cy="14" r="4" fill="${ACCENT}" opacity="0.5"/>
  </g>`;
}

// Tally-mark progress glyph, lifted verbatim from the "who" section preview
// cards (src/pages/index.astro ~line 436): 4 bundled strokes + a diagonal
// closing the 5th, then a couple of "ghost" (not-yet-made) marks.
function tally(x, y, scale, made, ghost) {
  const inkPaths = [
    'M3.2 4.7 2.9 19.5', 'M9.7 4.4 10.1 19.6', 'M14.6 4.8 14.3 19.3',
    'M20.1 4.5 19.8 19.6', 'M2.3 19.8 21 4.3',
  ];
  const ghostPaths = ['M29.2 4.7 28.9 19.5', 'M35.7 4.4 36.1 19.6', 'M40.6 4.8 40.3 19.3'];
  let d = '';
  for (let i = 0; i < made; i++) d += `<path d="${inkPaths[i]}" stroke="${ACCENT2}"/>`;
  for (let i = 0; i < ghost; i++) d += `<path d="${ghostPaths[i]}" stroke="${BORDER_STRONG}" opacity="0.6"/>`;
  return `<g transform="translate(${x},${y}) scale(${scale})" fill="none" stroke-width="2.4" stroke-linecap="round">${d}</g>`;
}

function previewCard(x, y, rotate, title, cat, made, ghost, stepsLabel, due) {
  const cw = 380, ch = 92;
  const pillW = Math.max(70, cat.length * 7.4 + 30);
  const pillX = cw - pillW - 18;
  return `
  <g transform="translate(${x},${y}) rotate(${rotate} ${cw / 2} ${ch / 2})" filter="url(#cardShadow)">
    <rect x="0" y="0" width="${cw}" height="${ch}" rx="14" fill="${CARD}" stroke="${BORDER}"/>
    <text x="20" y="33" font-family="Georgia, 'Times New Roman', serif" font-size="17" font-weight="700" fill="${TEXT}">${title}</text>
    <rect x="${pillX}" y="16" width="${pillW}" height="24" rx="12" fill="none" stroke="${BORDER_STRONG}"/>
    <text x="${pillX + pillW / 2}" y="32" font-family="Verdana, sans-serif" font-size="12" fill="${TEXT_MUTED}" text-anchor="middle">${cat}</text>
    ${tally(20, 54, 1.15, made, ghost)}
    <text x="83" y="76" font-family="Verdana, sans-serif" font-size="14" fill="${TEXT_SUB}">${stepsLabel}</text>
    <text x="${cw - 16}" y="76" font-family="Verdana, sans-serif" font-size="13" fill="${TEXT_MUTED}" text-anchor="end">${due}</text>
  </g>`;
}

const svg = `
<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <radialGradient id="wash" cx="30%" cy="20%" r="90%">
      <stop offset="0%" stop-color="#faf5e8"/>
      <stop offset="100%" stop-color="${BG}"/>
    </radialGradient>
    <filter id="cardShadow" x="-20%" y="-20%" width="140%" height="160%">
      <feDropShadow dx="0" dy="3" stdDeviation="6" flood-color="#000000" flood-opacity="0.16"/>
    </filter>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#wash)"/>
  <rect x="18" y="18" width="${W - 36}" height="${H - 36}" fill="none" stroke="${BORDER}" stroke-width="2"/>

  <!-- Wordmark + tagline -->
  <text x="72" y="200" font-family="Georgia, 'Times New Roman', serif" font-size="72" fill="${ACCENT2}">brambletally<tspan fill="${GOLD}">.</tspan></text>
  <text x="74" y="234" font-family="Consolas, 'Courier New', monospace" font-size="18" letter-spacing="4" fill="${TEXT_MUTED}">A KEEPING-BOOK FOR MAKERS</text>

  ${vine(74, 258, 1.5)}

  <text x="72" y="330" font-family="Verdana, sans-serif" font-size="25" fill="${TEXT_SUB}">Track the projects you're actually</text>
  <text x="72" y="364" font-family="Verdana, sans-serif" font-size="25" fill="${TEXT_SUB}">working on — steps, supplies,</text>
  <text x="72" y="398" font-family="Verdana, sans-serif" font-size="25" fill="${TEXT_SUB}">deadlines, and where you left off.</text>

  <rect x="72" y="440" width="300" height="52" rx="10" fill="${ACCENT}"/>
  <text x="222" y="473" font-family="Verdana, sans-serif" font-size="19" font-weight="bold" fill="#ffffff" text-anchor="middle">Get started — it's free</text>

  <!-- Three example project cards, same content/layout as the real landing page -->
  ${previewCard(700, 118, -3, 'Solstice feast garb', 'Making', 6, 3, '6 of 9 steps', 'Due Dec 20')}
  ${previewCard(736, 268, 2.5, 'Herbal tincture research', 'Research', 2, 3, '2 of 5 steps', 'No deadline')}
  ${previewCard(700, 418, -2, 'Kitchen shelving', 'Household', 4, 1, '4 of 5 steps', 'This weekend')}
</svg>`;

// Run with `node design/make-og-image.cjs` from the repo root to regenerate
// public/og-image.png (the social-share hero used by og:image/twitter:image
// in src/pages/index.astro).
const outFile = path.join(__dirname, '..', 'public', 'og-image.png');

sharp(Buffer.from(svg))
  .png()
  .toFile(outFile)
  .then(() => console.log('wrote', outFile))
  .catch((e) => { console.error(e); process.exit(1); });
