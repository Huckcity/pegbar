// The page shell: one head, one header, one footer. Company details live on the legal pages only.
import { PRODUCT, PAGES, MAKES } from './config.mjs';

export const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const ld = (o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`;

export function mark() {
  return `<svg class="mark" viewBox="0 0 44 24" aria-hidden="true" focusable="false"><rect x="1.5" y="4.5" width="41" height="15" rx="3" stroke="currentColor" stroke-width="2" fill="none"/><rect x="9" y="9.5" width="7" height="5" rx="2.5" stroke="currentColor" stroke-width="1.6" fill="none"/><circle cx="22" cy="12" r="2.8" stroke="currentColor" stroke-width="1.6" fill="none"/><rect x="28" y="9.5" width="7" height="5" rx="2.5" stroke="currentColor" stroke-width="1.6" fill="none"/></svg>`;
}

function navLinks(current) {
  return PAGES.filter((p) => p.nav)
    .map((p) => `<a href="${p.path}"${p.path === current ? ' aria-current="page"' : ''}>${esc(p.nav)}</a>`)
    .join('');
}

export function page({ path, title, description, body, jsonld = [], noindex = false }) {
  const url = `${PRODUCT.url}${path}`;
  const canonical = path === '/' ? `${PRODUCT.url}/` : url;
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${noindex ? '<meta name="robots" content="noindex">\n' : ''}<link rel="canonical" href="${esc(canonical)}">
<meta property="og:site_name" content="${esc(PRODUCT.name)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="website">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${esc(PRODUCT.url)}/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="A Pegbar exposure sheet with a bouncing ball drawn on twos.">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${esc(PRODUCT.url)}/og.png">
<meta name="theme-color" content="#f4efe4">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preload" href="/fonts/familjen-grotesk-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/familjen-grotesk-latin-700-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/styles.css">
${jsonld.map(ld).join('\n')}${jsonld.length ? '\n' : ''}<script src="/err.js" defer></script>
<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"${esc(PRODUCT.analyticsToken)}"}'></script>
</head>
<body>
<a class="skip" href="#main">Skip to the content</a>
<header class="bar">
  <div class="wrap bar__inner">
    <a class="brand" href="/">${mark()}<span>${esc(PRODUCT.name)}</span></a>
    <nav class="bar__nav" aria-label="Site">${navLinks(path)}<a href="/#prices">Prices</a><a href="${esc(PRODUCT.gallery)}">Gallery</a></nav>
    <a class="buy buy--small" href="${esc(PRODUCT.proLink)}">Buy Pro, ${esc(PRODUCT.prices.pro)}</a>
  </div>
</header>
<main id="main">
${body}
</main>
<footer class="foot">
  <div class="wrap foot__inner">
    <div class="foot__brand">
      <a class="brand" href="/">${mark()}<span>${esc(PRODUCT.name)}</span></a>
      <p>A hand-drawn animation studio for the browser.</p>
    </div>
    <nav class="foot__nav" aria-label="What you can make">
      <p class="foot__head">What you can make</p>
      ${MAKES.map((m) => `<a href="${m.path}"${m.path === path ? ' aria-current="page"' : ''}>${esc(m.nav)}</a>`).join('\n      ')}
    </nav>
    <nav class="foot__nav" aria-label="Footer">
      <p class="foot__head">Pegbar</p>
      <a href="/start/">Getting started</a>
      <a href="/manual/">Manual</a>
      <a href="/switch/">Moving from Harmony or Animate</a>
      <a href="/#prices">Prices</a><a href="${esc(PRODUCT.gallery)}">Gallery</a>
      <a href="/terms/">Terms</a>
      <a href="/privacy/">Privacy</a>
      <a href="mailto:${esc(PRODUCT.support)}">${esc(PRODUCT.support)}</a>
    </nav>
    <p class="foot__note">© 2026 ${esc(PRODUCT.name)}. Made for people who draw.</p>
  </div>
</footer>
</body>
</html>
`;
}

/** The ruled paper figure in the hero: six drawings of a bounce pinned across one sheet. */
export function bounceSheet() {
  const rows = [
    { frame: 1, x: 120, y: 172, previous: null, squash: false },
    { frame: 3, x: 194, y: 242, previous: 172, squash: false },
    { frame: 5, x: 268, y: 312, previous: 242, squash: false },
    { frame: 7, x: 342, y: 320, previous: 312, squash: true },
    { frame: 9, x: 416, y: 250, previous: 320, squash: false },
    { frame: 11, x: 490, y: 172, previous: 250, squash: false },
  ];
  const cells = rows
    .map((row) => {
      const ball = row.squash
        ? `<ellipse class="ball" cx="${row.x}" cy="${row.y + 6}" rx="20" ry="11"/>`
        : `<circle class="ball" cx="${row.x}" cy="${row.y}" r="15"/>`;
      const ghost =
        row.previous === null
          ? ''
          : `<circle class="ghost" cx="${row.x - 34}" cy="${row.previous}" r="15"/>`;
      return `<g>
        ${ghost}${ball}
        <text class="frame-no" x="${row.x - 18}" y="384">${String(row.frame).padStart(2, '0')}</text>
        <text class="hold" x="${row.x + 12}" y="384">· 2</text>
      </g>`;
    })
    .join('');
  const arc = rows.map((row) => `${row.x},${row.y}`).join(' ');
  return `<figure class="drawing" aria-labelledby="film-caption">
  <div class="drawing__table">
    <svg class="sheet" viewBox="0 0 640 470" role="img" aria-label="A peg-registered sheet with six drawings of a bouncing ball. The drawings are numbered 1, 3, 5, 7, 9 and 11, and each is held for two frames.">
      <rect x="28" y="22" width="556" height="426" fill="#ded4bf" transform="rotate(-1 306 235)"/>
      <rect x="36" y="14" width="556" height="426" fill="#fbf8f0" stroke="#1d1a16" stroke-width="1.5"/>
      <g class="peg-holes"><rect x="190" y="20" width="28" height="13" rx="6.5"/><circle cx="320" cy="27" r="6.5"/><rect x="422" y="20" width="28" height="13" rx="6.5"/></g>
      <text class="sheet-label" x="64" y="56">BOUNCE / 12 DRAWINGS / ON TWOS</text>
      <line class="rule" x1="62" y1="70" x2="566" y2="70"/>
      <polyline class="arc" points="${arc}"/>
      <line class="ground" x1="92" y1="340" x2="548" y2="340"/>
      <ellipse class="shadow" cx="342" cy="341" rx="25" ry="5"/>
      ${cells}
      <line class="rule" x1="62" y1="400" x2="566" y2="400"/>
      <text class="sheet-label" x="64" y="424">24 FPS · HELD TWO FRAMES</text>
      <text class="pencil-note" x="436" y="424">one second</text>
    </svg>
  </div>
  <figcaption id="film-caption">Six of the twelve drawings of a bouncing ball on twos. The whole film is twenty-four frames, one second.</figcaption>
</figure>`;
}
