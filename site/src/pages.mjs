// The pages. Copy is plain and complete; every price and capability comes from docs/CHARTER.md.
import { PRODUCT, MAKES, LEGAL_SELLER, LEGAL_ADDRESS } from './config.mjs';
import { TIERS } from './tiers.mjs';
import { bounceSheet } from './layout.mjs';

const support = `<a href="mailto:${PRODUCT.support}">${PRODUCT.support}</a>`;

const iconTable = `<svg class="equipment__icon" viewBox="0 0 80 64" aria-hidden="true"><rect x="15" y="8" width="50" height="44" rx="2" class="th"/> <rect x="22" y="14" width="50" height="44" rx="2" class="th"/> <rect x="9" y="20" width="50" height="36" rx="2" class="glass"/> <path d="M22 34c6-10 11 8 17-2s9 6 13-2" class="line"/></svg>`;
const iconSheet = `<svg class="equipment__icon" viewBox="0 0 80 64" aria-hidden="true"><rect x="10" y="8" width="60" height="48" rx="1" class="paper"/><path d="M10 22h60M10 34h60M10 46h60M52 8v48" class="line"/><text x="18" y="19" class="svg-text">1</text><text x="18" y="31" class="svg-text">3</text><text x="18" y="43" class="svg-text">3</text><text x="58" y="19" class="svg-text">BG</text><text x="58" y="31" class="svg-text">BG</text><text x="58" y="43" class="svg-text">BG</text></svg>`;
const iconPeg = `<svg class="equipment__icon" viewBox="0 0 80 64" aria-hidden="true"><rect x="6" y="22" width="68" height="20" rx="4" class="bar"/><rect x="17" y="28" width="12" height="8" rx="4" class="hole"/><circle cx="40" cy="32" r="4.5" class="hole"/><rect x="51" y="28" width="12" height="8" rx="4" class="hole"/><path d="M14 48h52" class="line"/></svg>`;
const iconPencil = `<svg class="equipment__icon" viewBox="0 0 80 64" aria-hidden="true"><path d="M16 50l6-17 29-29 11 11-29 29z" class="paper"/><path d="M22 33l11 11M51 4l11 11" class="line"/><path d="M16 50l4-11 7 7z" class="tip"/><path d="M56 8l16 16" class="line"/></svg>`;

function equipment() {
  const items = [
    ['The light table', iconTable, 'Earlier and later drawings show through in two tints. Flip the stack and the drawing moves.'],
    ['The exposure sheet', iconSheet, 'One row for every frame, one column for every plane, and the drawing’s number in the cell. A hold is the same number down the column.'],
    ['The peg bar', iconPeg, 'Every sheet sits on the same three pegs. A drawing that slips can be nudged back without moving the others.'],
    ['The pencil', iconPencil, 'A round pencil that follows pressure, an eraser, and a fill that closes small gaps in a line.'],
  ];
  return `<div class="equipment">${items
    .map(
      ([title, icon, text], i) => `<article class="equipment__item">
      <div class="equipment__label"><span>${String(i + 1).padStart(2, '0')}</span>${icon}</div>
      <h3>${title}</h3>
      <p>${text}</p>
    </article>`,
    )
    .join('')}</div>`;
}

function exposureTable() {
  const rows = [
    ['1', '1', 'BG 1', 'step'],
    ['2', '1', 'BG 1', ''],
    ['3', '2', 'BG 1', 'step'],
    ['4', '2', 'BG 1', ''],
    ['5', '3', 'BG 1', 'step'],
    ['6', '3', 'BG 1', ''],
    ['7', '4', 'BG 1', 'step'],
    ['8', '4', 'BG 1', ''],
  ];
  return `<div class="exposure-wrap">
  <table class="exposure">
    <caption>A walk on twos: each drawing is held for two frames.</caption>
    <thead><tr><th scope="col">Frame</th><th scope="col">Character</th><th scope="col">Background</th><th scope="col">Cue</th></tr></thead>
    <tbody>${rows.map(([f, d, bg, cue]) => `<tr><th scope="row">${f}</th><td>${d}</td><td>${bg}</td><td>${cue}</td></tr>`).join('')}</tbody>
  </table>
  <p class="exposure-note"><span class="pencil-tick"></span> The character drawing changes every second row. The background is drawn once and held.</p>
</div>`;
}

function makes() {
  return `<section class="section wrap" id="make" aria-labelledby="make-title">
  <div class="section__number">03</div>
  <div class="section__body">
    <h2 id="make-title">What you can make</h2>
    <p class="lede">Each of these has a page of its own, with the steps in the studio and something that was made that way.</p>
    <ul class="makes">${MAKES.map(
      (m, i) => `<li><a href="${m.path}">
        <span class="makes__n">${String(i + 1).padStart(2, '0')}</span>
        <span class="makes__name">${m.nav}</span>
        <span class="makes__text">${m.text}</span>
      </a></li>`,
    ).join('')}</ul>
  </div>
</section>`;
}

function pricing() {
  return `<section class="section wrap" id="prices" aria-labelledby="prices-title">
  <div class="section__number">06</div>
  <div class="section__body">
    <h2 id="prices-title">Prices</h2>
    <p class="lede">Free is a working studio, Pro is one payment, and Studio is for a team.</p>
    <ol class="tiers">${TIERS.map(
      (t) => `<li class="tier${t.best ? ' tier--best' : ''}">
      <span class="tier__n">${t.n}</span>
      <div class="tier__head">
        <h3>${t.name}</h3>
        <p class="tier__price">${t.price} <span>${t.unit}</span></p>
        <p class="tier__body">${t.body}</p>
      </div>
      <div class="tier__detail">
        ${t.groups
          .map(
            (g) => `<div class="tier__group${g.label === 'Included today' ? ' tier__group--now' : ''}">
          <h4>${g.label}</h4>
          <ul class="tier__includes">${g.items.map((i) => `<li>${i}</li>`).join('')}</ul>
        </div>`,
          )
          .join('')}
        ${t.action ? `<p class="tier__action">${t.action}</p>` : ''}
      </div>
    </li>`,
    ).join('')}</ol>
    <aside class="not-yet" aria-labelledby="not-yet-title">
      <h3 id="not-yet-title">What is not here yet</h3>
      <p>Everything under “Included today” is in the M1 release. Sound, MP4, WebM with alpha, APNG and WebP are M2. Accounts, publishing, 4K, camera moves, rotoscope, lip-sync and the first packs are M3. Scripting, the desktop app and batch rendering are M4. A feature moves into “Included today” when its milestone ships.</p>
    </aside>
    <p class="price-note">Prices are in pounds sterling. Studio is billed per seat each month.</p>
  </div>
</section>`;
}

export function homeLd() {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${PRODUCT.url}/#studio`,
        name: PRODUCT.name,
        url: `${PRODUCT.url}/`,
        logo: `${PRODUCT.url}/og.png`,
      },
      {
        '@type': 'WebSite',
        '@id': `${PRODUCT.url}/#site`,
        url: `${PRODUCT.url}/`,
        name: PRODUCT.name,
        publisher: { '@id': `${PRODUCT.url}/#studio` },
      },
      {
        '@type': 'SoftwareApplication',
        name: PRODUCT.name,
        applicationCategory: 'DesignApplication',
        operatingSystem: 'Web browser',
        url: `${PRODUCT.url}/`,
        image: `${PRODUCT.url}/og.png`,
        description:
          'A hand-drawn animation studio for the browser: sheets, a light table, an exposure sheet and a peg bar.',
        publisher: { '@id': `${PRODUCT.url}/#studio` },
        offers: [
          { '@type': 'Offer', name: 'Free', price: '0', priceCurrency: 'GBP', description: 'The browser studio up to 720p with a small Pegbar mark.' },
          { '@type': 'Offer', name: 'Pro', price: '79', priceCurrency: 'GBP', description: 'One payment for the full studio and export up to 1080p.' },
          { '@type': 'Offer', name: 'Studio', price: '12', priceCurrency: 'GBP', description: 'Per seat per month for a small team.' },
          { '@type': 'AggregateOffer', name: 'Content packs', lowPrice: '9', highPrice: '19', priceCurrency: 'GBP', description: 'Brush packs and paper stocks, each.' },
        ],
      },
    ],
  };
}

export function home() {
  const body = `<section class="hero wrap">
  <div class="hero__copy">
    <p class="kicker"><span class="pencil-line" aria-hidden="true"></span>A hand-drawn animation studio</p>
    <h1>A film is a stack of paper.</h1>
    <p class="lede">Pegbar is a studio for drawing animation frame by frame. You draw on sheets, flip them on a light table, and time them on an exposure sheet. It runs in a browser tab, and the drawings stay on your machine until you export the film.</p>
    <p class="hero__price">Free to use, and Pro is ${PRODUCT.prices.pro} once.</p>
    <div class="actions"><a class="buy" href="${PRODUCT.appPath}">Start drawing</a><a class="link-arrow" href="#prices">See the prices</a></div>
  </div>
  ${bounceSheet()}
</section>
<div class="peg-strip" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span><span></span><span></span></div>
<section class="section wrap" id="studio" aria-labelledby="studio-title">
  <div class="section__number">01</div>
  <div class="section__body">
    <h2 id="studio-title">The tools on the desk</h2>
    <p class="lede">The interface is the equipment an animator already knows.</p>
    ${equipment()}
  </div>
</section>
<section class="section wrap" id="draw" aria-labelledby="draw-title">
  <div class="section__number">02</div>
  <div class="section__body">
    <h2 id="draw-title">What you can do in the studio</h2>
    <div class="two-col">
      <div>
        <h3>Draw and flip</h3>
        <ul class="ticks">
          <li>Draw with a pencil that follows pen pressure, an eraser, and a fill that closes small gaps in a line.</li>
          <li>Add a sheet, duplicate it, or hold the current drawing for one or two more frames.</li>
          <li>Turn on the light table to see the drawings either side in two tints.</li>
        </ul>
      </div>
      <div>
        <h3>Time and send</h3>
        <ul class="ticks">
          <li>Play at 12 or 24 frames a second, step one frame at a time, and undo the last stroke.</li>
          <li>Save a <code>.pegbar</code> project, open it again, and export a GIF, a PNG sequence or a sprite sheet.</li>
          <li>Import a PNG drawing and place it on the current frame.</li>
        </ul>
      </div>
    </div>
  </div>
</section>
${makes()}
<section class="section wrap" id="film" aria-labelledby="film-title">
  <div class="section__number">04</div>
  <div class="section__body">
    <h2 id="film-title">A film is a stack of sheets</h2>
    <div class="two-col two-col--wide">
      <div>
        <p>A film is one or more planes. Each plane is a stack of drawings, and each drawing is held for as many frames as the timing needs. A background is drawn once and held for the whole scene; a character changes drawing by drawing.</p>
        <p>The exposure sheet is the timeline: one row for every frame, one column for every plane, and the drawing’s number in the cell. A run of the same number is a hold.</p>
        <p>When the stack plays, the drawings become a film. Save the project to keep the drawings and the timing together, then export a GIF, a sprite sheet or a PNG sequence.</p>
      </div>
      ${exposureTable()}
    </div>
  </div>
</section>
<section class="section wrap" id="who" aria-labelledby="who-title">
  <div class="section__number">05</div>
  <div class="section__body">
    <h2 id="who-title">Who it is for</h2>
    <div class="three-col">
      <article>
        <h3>People who draw animation</h3>
        <p>Indie animators, motion designers and anyone making a short film, a loop for a social feed or a pencil test. The studio is built around drawing and timing, so the first frame is a pencil stroke.</p>
      </article>
      <article>
        <h3>Students and teachers</h3>
        <p>The free tier is a complete studio for drawing, flipping and timing. A class can learn the exposure sheet on the same model a studio uses, without a licence for every seat.</p>
      </article>
      <article>
        <h3>Small studios</h3>
        <p>Studio is planned for M3 and M4, with a shared library, review links with comments pinned to a frame, 8K export and batch rendering. Pro is a one-off licence for the people who draw the frames.</p>
      </article>
    </div>
  </div>
</section>
${pricing()}
<section class="section section--last wrap" id="start" aria-labelledby="start-title">
  <div class="section__number">07</div>
  <div class="section__body">
    <div class="closing">
      <div>
        <h2 id="start-title">The first exercise is a bouncing ball.</h2>
        <p>Draw the ball at the top, then at the bottom with a squash. Add the in-between drawings, hold each one for two frames and play it. The getting-started page walks through it in order.</p>
      </div>
      <div class="actions actions--stack">
        <a class="buy" href="/start/">Get started</a>
        <a class="link-arrow" href="/manual/">Read the manual</a>
      </div>
    </div>
  </div>
</section>`;
  return body;
}

export function start() {
  const step = (n, title, text, extra = '') => `<li>
    <span class="step-n">${n}</span>
    <div>
      <h2>${title}</h2>
      <p>${text}</p>
      ${extra}
    </div>
  </li>`;
  return `<section class="page-head wrap">
  <p class="kicker">Getting started</p>
  <h1>Your first drawing</h1>
  <p class="lede">This page takes you from a blank tab to a GIF you can send to someone. Open the studio and follow the steps in order.</p>
</section>
<div class="wrap prose-page">
  <ol class="steps">
    ${step('01', 'Open the studio', 'Pegbar opens with one sheet, one drawing and a field of 1920 by 1080 pixels at 24 frames a second. The paper is in the middle, the tools are on the left and the film strip runs along the bottom.', `<p><a class="link-arrow" href="${PRODUCT.appPath}">Open Pegbar</a></p>`)}
    ${step('02', 'Draw the first pose', 'The pencil is selected to start. Set a size and a colour, then draw on the paper. A pen tablet gives you pressure; a mouse or a finger draws at one weight. The eraser rubs out, and Fill drops colour into a closed shape.')}
    ${step('03', 'Draw the next pose', 'Choose New sheet to add a sheet after this one. Draw the next position of the same figure. The light table is on, so the drawings either side show through in two tints; turn it off to see the current drawing alone.')}
    ${step('04', 'Time it', 'Hold 1 and Hold 2 keep the drawing on screen for one or two more frames. The film strip shows the drawing’s number in every cell, so a held drawing repeats down the column. Delete removes one frame at the current position.')}
    ${step('05', 'Play it', 'Play runs the film at 12 or 24 frames a second and loops back to the start. Space does the same. The left and right arrow keys step one frame at a time.')}
    ${step('06', 'Save the film', 'Save downloads a <code>.pegbar</code> project file. Open loads a project back into the studio. Keep the file; it holds the drawings and the timing together.')}
    ${step('07', 'Export a film', 'Export GIF writes an animated GIF. PNG sequence writes one file per frame. Sprite sheet writes every frame into one image, in order. Size chooses field size, half or quarter. On the free tier, exports stop at 720 lines and carry a small Pegbar mark.')}
  </ol>
  <aside class="recipe" aria-labelledby="recipe-title">
    <div class="recipe__head">
      <p class="kicker">First film</p>
      <h2 id="recipe-title">A bouncing ball on twos</h2>
    </div>
    <div class="recipe__stats">
      <div><b>12</b><span>drawings</span></div>
      <div><b>2</b><span>frames each</span></div>
      <div><b>1 s</b><span>at 24 fps</span></div>
    </div>
    <ol class="recipe__steps">
      <li>Draw the ball at the top of the frame.</li>
      <li>Draw it a little lower, then hold that drawing for two frames.</li>
      <li>Draw the ball touching the ground with a squash at the bottom.</li>
      <li>Draw the ball on the way back up, then a second, smaller bounce.</li>
      <li>Turn the light table on and play the stack. Change the holds until the weight looks right.</li>
      <li>Export a GIF.</li>
    </ol>
    <p>Twelve drawings held for two frames each make one second of film at 24 frames a second.</p>
  </aside>
  <div class="next-links">
    <div>
      <h2>Every control</h2>
      <p>The manual covers the tools, the sheets, the timing, saving and exporting.</p>
      <p><a class="link-arrow" href="/manual/">Read the manual</a></p>
    </div>
    <div>
      <h2>Coming from another studio</h2>
      <p>The switching page maps Harmony and Animate to Pegbar and gives the export path for each.</p>
      <p><a class="link-arrow" href="/switch/">Move a film across</a></p>
    </div>
  </div>
</div>`;
}

const manualSections = [
  {
    id: 'studio',
    title: 'The studio',
    body: `<p>The paper sits on the light table in the middle of the window. The tools are in the left column, the film strip runs under the paper, and the status line above the paper says what just happened.</p>
<p>The field is 1920 by 1080 pixels unless the project says otherwise. The studio draws at that size and scales the paper to fit the window, so a stroke is stored in film pixels however large the paper looks on screen.</p>`,
  },
  {
    id: 'tools',
    title: 'The tools',
    body: `<h3>Pencil</h3><p>The pencil is a round brush. A pen tablet adds pressure to the width; a mouse or a finger draws at one weight. Size sets the width from 1 to 120 pixels.</p>
<h3>Eraser</h3><p>The eraser takes pixels out of the channel you are working on. Size sets its width.</p>
<h3>Fill</h3><p>Fill drops colour into the shape you click. It closes small gaps in the line first, so a shape drawn with a pencil still fills when the outline has a break in it.</p>
<h3>Colour and channels</h3><p>Colour opens the colour picker. The three channel buttons choose what the pencil, eraser and fill work on: Pencil for the drawing, Ink for the cleaned-up line, Paint for flat colour. A drawing keeps the three channels separately, so you can paint under a line without rubbing it out.</p>`,
  },
  {
    id: 'sheets',
    title: 'Sheets and timing',
    body: `<p>A sheet is one drawing shown at one point in the film. The film strip has one cell for every frame; the small number is the frame and the larger number is the drawing shown there. Click a cell to go to that frame.</p>
<h3>New sheet</h3><p>Adds a blank sheet after the current drawing and goes to it.</p>
<h3>Duplicate</h3><p>Adds a copy of the current drawing after it and goes to the copy. Use it when the next pose starts from the last one.</p>
<h3>Hold 1 and Hold 2</h3><p>Keep the current drawing on screen for one or two more frames. A held drawing is the same number repeated down the film strip.</p>
<h3>Delete</h3><p>Removes one frame at the current position. The drawings on either side close up.</p>`,
  },
  {
    id: 'light-table',
    title: 'The light table',
    body: `<p>The Light table button shows the drawings either side of the current one through the paper. The previous drawing is one tint and the next is another. Turn it off to see the current drawing alone.</p>
<p>The light table does not change the film. It is a view while you draw, and every drawing on the sheet keeps its own pixels.</p>`,
  },
  {
    id: 'playback',
    title: 'Playback and stepping',
    body: `<p>Play runs the film at 12 or 24 frames a second and loops. Stop stops it on the current frame. The left and right arrow keys step one frame at a time, and Space plays or stops.</p>
<p>Playback follows the exposure sheet, so a drawing held for two frames stays on screen for two frames and a drawing held for ten stays for ten.</p>`,
  },
  {
    id: 'undo',
    title: 'Undo and redo',
    body: `<p>Undo takes back the last change to a drawing, a sheet or the timing. Redo puts it back. The buttons show what will happen next in their tooltip, and the keyboard shortcuts are listed below.</p>`,
  },
  {
    id: 'saving',
    title: 'Saving and opening',
    body: `<p>Save downloads a <code>.pegbar</code> project file. It holds the film, the drawings, the palettes and the exposure sheet. Open asks for a <code>.pegbar</code> file and loads it into the studio, replacing the open film.</p>
<p>Keep the project file somewhere you back up. The browser does not keep a copy for you after the tab closes.</p>`,
  },
  {
    id: 'exporting',
    title: 'Exporting',
    body: `<p>Export GIF writes an animated GIF of the whole film. PNG sequence writes one PNG per frame. Sprite sheet writes one image with every frame in a grid, with a JSON atlas beside it. Size chooses the field size, half or quarter.</p>
<p>The tools column shows the tier and the largest export. On Free, exports stop at 720 lines and carry a small Pegbar mark. Pro exports go to 1080p and leave the mark off. 4K export is M3.</p>`,
  },
  {
    id: 'importing',
    title: 'Importing a drawing',
    body: `<p>Import PNG places a PNG image on the current frame and holds it for two frames. Transparent areas stay transparent. The image keeps its own pixel size, so make it 1920 by 1080 if you want it to sit exactly on the field.</p>
<p>Import is for one image at a time. For a sequence from another application, import the drawings one by one and rebuild the holds on the film strip.</p>`,
  },
  {
    id: 'keyboard',
    title: 'Keyboard',
    body: `<div class="table-wrap"><table class="keys"><thead><tr><th scope="col">Key</th><th scope="col">What it does</th></tr></thead><tbody>
<tr><td><kbd>Space</kbd></td><td>Play or stop</td></tr>
<tr><td><kbd>←</kbd> <kbd>→</kbd></td><td>Previous or next frame</td></tr>
<tr><td><kbd>Ctrl</kbd> or <kbd>Cmd</kbd> + <kbd>Z</kbd></td><td>Undo</td></tr>
<tr><td><kbd>Shift</kbd> + <kbd>Ctrl</kbd> or <kbd>Cmd</kbd> + <kbd>Z</kbd></td><td>Redo</td></tr>
<tr><td><kbd>Ctrl</kbd> or <kbd>Cmd</kbd> + <kbd>Y</kbd></td><td>Redo</td></tr>
</tbody></table></div>`,
  },
  {
    id: 'licence',
    title: 'Licence and tiers',
    body: `<p>Free is the browser studio. Pro is ${PRODUCT.prices.pro} once and arrives as an offline licence key by email after checkout. The key unlocks the Pro exports, including 1080p and the mark-free output, and the app checks it on your machine.</p>
<p>Studio is ${PRODUCT.prices.studio} per seat per month. Studio billing, the shared library, review links, 8K export and 100 GB per seat are M3; batch rendering is M4.</p>`,
  },
  {
    id: 'files',
    title: 'Files this release reads',
    body: `<p>Pegbar reads PNG images and <code>.pegbar</code> projects. It writes GIF, PNG sequences, sprite sheets with a JSON atlas, and <code>.pegbar</code> projects. It does not read PSD, OpenRaster, Harmony or Animate project files. The switching page has the export path for Harmony and Animate.</p>`,
  },
];

export function manual() {
  return `<section class="page-head wrap page-head--small">
  <p class="kicker">Manual</p>
  <h1>Every control in the studio</h1>
  <p class="lede">The tools, the sheets, the timing and the files. Read it once, then keep it open beside the studio.</p>
</section>
<div class="wrap manual">
  <nav class="manual__contents" aria-label="Manual contents">
    <p class="kicker">Contents</p>
    <ol>${manualSections.map((s) => `<li><a href="#${s.id}">${s.title}</a></li>`).join('')}</ol>
  </nav>
  <div class="manual__body">
    ${manualSections.map((s) => `<section id="${s.id}" aria-labelledby="${s.id}-title">
      <h2 id="${s.id}-title">${s.title}</h2>
      ${s.body}
    </section>`).join('')}
  </div>
</div>`;
}

const mapping = [
  ['Scene', 'Document and scene', 'Film'],
  ['Layer', 'Layer', 'Plane'],
  ['Drawing or cell', 'Keyframe or drawing', 'Drawing'],
  ['Exposure or timeline', 'Timeline', 'Exposure sheet'],
  ['Onion skin', 'Onion skin', 'Light table'],
  ['Peg', 'Registration point', 'Peg bar'],
  ['Camera', 'Camera layer', 'Rostrum camera'],
  ['Symbol', 'Symbol', 'Not carried across'],
  ['Tween', 'Motion tween', 'Not carried across'],
];

// What the two applications cost, from the price pages read for docs/PICK.md.
const costs = [
  ['Adobe Animate', 'US$22.99 a month, billed annually', 'In maintenance mode, with no new features. Windows and macOS.'],
  ['Toon Boom Harmony', 'Essentials £25 a month or £207 a year. Advanced £63 a month or £484 a year. Premium £114 a month or £926 a year.', 'Subscription only, with no free tier.'],
  ['Pegbar', `Free to use. Pro is ${PRODUCT.prices.pro} once.`, 'Runs in a browser tab, in Chrome or Chromium.'],
];

export function switching() {
  return `<section class="page-head wrap">
  <p class="kicker">An Adobe Animate alternative</p>
  <h1>Moving from Adobe Animate or Toon Boom Harmony to Pegbar</h1>
  <p class="lede">Pegbar is a hand-drawn animation studio that runs in a browser tab, built from paper and pegs. If your work in Animate or Harmony is drawn frame by frame, the drawings move across and the names change. This page gives the prices, maps the parts and shows how to bring the drawings in.</p>
  <div class="actions"><a class="buy" href="${PRODUCT.appPath}">Open the studio</a><a class="link-arrow" href="#bring">Bring the drawings across</a></div>
</section>
<div class="wrap prose-page">
  <section aria-labelledby="cost-title">
    <h2 id="cost-title">What each one costs</h2>
    <div class="table-wrap">
      <table class="map map--costs">
        <thead><tr><th scope="col">Application</th><th scope="col">Price</th><th scope="col">Worth knowing</th></tr></thead>
        <tbody>${costs.map(([name, price, note]) => `<tr><td data-label="Application">${name}</td><td data-label="Price">${price}</td><td data-label="Worth knowing">${note}</td></tr>`).join('')}</tbody>
      </table>
    </div>
    <p class="exposure-note"><span class="pencil-tick"></span> <span>Adobe’s and Toon Boom’s prices are from their own price pages, <a href="https://www.adobe.com/products/animate.html">adobe.com</a> and <a href="https://shop.toonboom.com/en/products/harmony">shop.toonboom.com</a>, in December 2026. Adobe’s <a href="https://helpx.adobe.com/animate/desktop/kb/maintenance-mode.html">maintenance mode notice</a> is on its help site.</span></p>
    <p>Pegbar is for drawing every frame. Symbols, motion tweens and rigs have no counterpart in it, so a film built from tweened symbols comes across as finished frames. A film that was drawn frame by frame comes across as the drawings it is made of.</p>
  </section>
  <section aria-labelledby="map-title">
    <h2 id="map-title">What maps to what</h2>
    <div class="table-wrap">
      <table class="map">
        <thead><tr><th scope="col">Toon Boom Harmony</th><th scope="col">Adobe Animate</th><th scope="col">Pegbar</th></tr></thead>
        <tbody>${mapping.map(([h, a, p]) => `<tr><td data-label="Harmony">${h}</td><td data-label="Animate">${a}</td><td data-label="Pegbar">${p}</td></tr>`).join('')}</tbody>
      </table>
    </div>
    <p class="exposure-note"><span class="pencil-tick"></span> The first three rows are the ones to learn. A plane is a stack of drawings, and the exposure sheet is where the drawings are timed.</p>
  </section>
  <section id="bring" aria-labelledby="bring-title">
    <h2 id="bring-title">Bring the drawings across</h2>
    <div class="two-col">
      <div>
        <h3>From Toon Boom Harmony</h3>
        <ol class="numbered">
          <li>Open the scene and choose File, then Export, then Movie.</li>
          <li>Choose PNG Sequence. Turn on a transparent background if the artwork needs it.</li>
          <li>Write the frames to a folder at 1920 by 1080 pixels.</li>
          <li>Put the PNG files into one <code>.zip</code> file.</li>
          <li>In Pegbar, choose Import sequence in the Film panel and pick the zip. Each PNG becomes a drawing, in file-name order, held for two frames.</li>
        </ol>
      </div>
      <div>
        <h3>From Adobe Animate</h3>
        <ol class="numbered">
          <li>Choose File, then Export, then Export Movie.</li>
          <li>Choose PNG Sequence and a folder for the frames.</li>
          <li>Export at 1920 by 1080 if the document allows it. Resize the PNGs before import if it does not.</li>
          <li>Put the PNG files into one <code>.zip</code> file.</li>
          <li>In Pegbar, choose Import sequence and pick the zip. For a single drawing, Import image takes one PNG.</li>
        </ol>
      </div>
    </div>
    <p>Then rebuild the timing on the exposure sheet. <kbd>H</kbd> holds a drawing for one more frame, the Add frames box takes any number, and Delete frame takes one away.</p>
    <p>Pixels come across as PNG. Timing comes across when you rebuild it on the exposure sheet. Rigs, symbols, tweens and camera moves are not read from a Harmony or Animate project file.</p>
  </section>
  <section aria-labelledby="keep-title">
    <h2 id="keep-title">Keep the original</h2>
    <p>Keep Harmony or Animate and the original project files until the film is finished in Pegbar. Nothing on this page changes your files, and the PNG exports are copies.</p>
    <p>Pegbar’s field is 1920 by 1080 pixels at 24 frames a second. Export at that size, or resize the PNGs before import, and the drawings sit on the paper without a scale step.</p>
  </section>
  <div class="next-links">
    <div>
      <h2>What the studio does</h2>
      <p>The frame-by-frame page goes through the light table, the exposure sheet, the brushes, the planes and the camera.</p>
      <p><a class="link-arrow" href="/frame-by-frame-animation/">Frame-by-frame animation</a></p>
    </div>
    <div>
      <h2>Start with a clean sheet</h2>
      <p>The getting-started page walks through a first drawing and a first film.</p>
      <p><a class="link-arrow" href="/start/">Get started</a></p>
    </div>
  </div>
</div>`;
}

export function terms() {
  return `<article class="legal wrap">
  <p class="kicker">Terms</p>
  <h1>Terms of use and sale</h1>
  <p class="legal__meta">Last updated ${PRODUCT.effective}</p>
  <p>${PRODUCT.name} is provided by ${LEGAL_SELLER}. Contact ${support}.</p>

  <h2>The service</h2>
  <p>Pegbar is a hand-drawn animation studio that runs in a web browser and, with a Pro licence, as a desktop application. The service is provided on a best-efforts basis and is not a substitute for your own professional judgement. Check exports before you rely on them.</p>

  <h2>Your work</h2>
  <p>You own the drawings, films and project files you make with Pegbar. We do not claim a licence to your work. When you publish a share link, you give us permission to store and serve that film to anyone with the link.</p>

  <h2>Prices and payment</h2>
  <p>Free costs ${PRODUCT.prices.free}. Pro costs ${PRODUCT.prices.pro} once. Studio costs ${PRODUCT.prices.studio} per seat per month. Content packs cost ${PRODUCT.prices.packs} each. Prices are in pounds sterling. Payments are handled by Stripe, Inc. We never see your card details.</p>

  <h2>Pro licence</h2>
  <p>A Pro licence is issued as an offline key. The app checks it on your machine, so the desktop application works without a connection. Keep the key private; anyone with the key can use the licence.</p>

  <h2>Studio subscription</h2>
  <p>Studio is billed per seat each month in advance through Stripe until you cancel. Cancel any time from the billing portal or by writing to ${support}. Studio stays on to the end of the paid month.</p>

  <h2>Refunds</h2>
  <p>We refund the current month in full if you cancel within 14 days of a charge, and pro-rata for any month where the service was unavailable for more than 48 hours due to our fault. Failed payments are retried for 7 days with notice; after that the account becomes read-only until payment succeeds. A Pro licence is refunded in full within 14 days of purchase. Content packs are digital content delivered at once; once you download a pack, the right to cancel it is lost.</p>

  <h2>Retention and cancellation</h2>
  <p>We keep service records while your account is open. When you cancel and ask us to delete them, we remove them within 30 days. Backups age out within 7 days. You can export your films at any time before deletion.</p>

  <h2>Use</h2>
  <p>Only publish work you have the right to use. Do not try to get around the free limits or the payment system, share a licence key, or overload the service.</p>

  <h2>Liability and law</h2>
  <p>To the extent the law allows, our total liability is limited to the fees paid in the 12 months before the claim, and we exclude liability for consequential loss. These terms are governed by the laws of Northern Ireland. Nothing in these terms limits liability that cannot be limited by law.</p>

  <h2>Changes</h2>
  <p>We may update these terms when the service changes. The date at the top changes with them.</p>

  <h2>Contact</h2>
  <p>${LEGAL_ADDRESS}. Company number NI744090. Email ${support}.</p>
</article>`;
}

export function privacy() {
  return `<article class="legal wrap">
  <p class="kicker">Privacy</p>
  <h1>Privacy and your files</h1>
  <p class="legal__meta">Last updated ${PRODUCT.effective}</p>
  <p>Controller: ${LEGAL_SELLER}. Data-protection contact: ${support}.</p>

  <h2>Your files</h2>
  <p>Files you open in Pegbar are read in your browser and are not sent to us. Project files stay on your device unless you send one to support. When you publish a share link, the film you choose is stored on our servers and served to anyone with the link.</p>

  <h2>Purchases</h2>
  <p>Payments are handled by Stripe, Inc. We receive your email address, what you bought and the amount, and keep these records as UK tax rules require. We never see your card details. Your licence key is kept in your browser’s local storage so you do not have to enter it again.</p>

  <h2>Cookies and analytics</h2>
  <p>There is one session cookie and no analytics cookies. The session cookie keeps a visit together while the browser is open. We count visits with Cloudflare Web Analytics, which uses no cookies and does not follow you across sites. There are no advertising trackers or third-party embeds. If a page hits an error, the browser sends the error message, the file and line, and the page address to our error log on Cloudflare so we can fix it.</p>

  <h2>Where data lives</h2>
  <p>The site and the studio run on Cloudflare’s network. Payments are handled by Stripe, Inc. If a service is hosted on Fly.io, it runs in US Virginia. We use ExtensionPay where a browser-extension payment is involved.</p>

  <h2>Retention</h2>
  <p>We keep service records while your account is open. When you cancel and ask us to delete them, we remove them within 30 days. Backups age out within 7 days.</p>

  <h2>Your rights</h2>
  <p>Under UK data protection law you can ask what personal data ALGD LTD holds about you, and ask for it to be corrected or deleted. You can also complain to the Information Commissioner’s Office. Email ${support}.</p>

  <h2>Changes</h2>
  <p>We may update this policy when the service changes. The date at the top changes with it.</p>
</article>`;
}

export function notFound() {
  return `<section class="page-head wrap">
  <p class="kicker">404</p>
  <h1>That page is not here</h1>
  <p class="lede">The address may be old, or a drawing may have moved. The studio is on the home page.</p>
  <p><a class="link-arrow" href="/">Go to Pegbar</a></p>
</section>`;
}

