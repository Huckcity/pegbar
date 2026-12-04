// The pages. Copy is plain and complete. Prices come from config.mjs, and every capability is
// one the studio in app/src has today; what is only planned is said to be planned.
import { PRODUCT, MAKES, LEGAL_SELLER, LEGAL_ADDRESS } from './config.mjs';
import { TIERS, TODAY, FREE_LINES, PRO_LINES } from './tiers.mjs';
import { bounceSheet } from './layout.mjs';

const support = `<a href="mailto:${PRODUCT.support}">${PRODUCT.support}</a>`;
const k = (key) => `<kbd>${key}</kbd>`;

const iconTable = `<svg class="equipment__icon" viewBox="0 0 80 64" aria-hidden="true"><rect x="15" y="8" width="50" height="44" rx="2" class="th"/> <rect x="22" y="14" width="50" height="44" rx="2" class="th"/> <rect x="9" y="20" width="50" height="36" rx="2" class="glass"/> <path d="M22 34c6-10 11 8 17-2s9 6 13-2" class="line"/></svg>`;
const iconSheet = `<svg class="equipment__icon" viewBox="0 0 80 64" aria-hidden="true"><rect x="10" y="8" width="60" height="48" rx="1" class="paper"/><path d="M10 22h60M10 34h60M10 46h60M52 8v48" class="line"/><text x="18" y="19" class="svg-text">1</text><text x="18" y="31" class="svg-text">3</text><text x="18" y="43" class="svg-text">3</text><text x="58" y="19" class="svg-text">BG</text><text x="58" y="31" class="svg-text">BG</text><text x="58" y="43" class="svg-text">BG</text></svg>`;
const iconPeg = `<svg class="equipment__icon" viewBox="0 0 80 64" aria-hidden="true"><rect x="6" y="22" width="68" height="20" rx="4" class="bar"/><rect x="17" y="28" width="12" height="8" rx="4" class="hole"/><circle cx="40" cy="32" r="4.5" class="hole"/><rect x="51" y="28" width="12" height="8" rx="4" class="hole"/><path d="M14 48h52" class="line"/></svg>`;
const iconPencil = `<svg class="equipment__icon" viewBox="0 0 80 64" aria-hidden="true"><path d="M16 50l6-17 29-29 11 11-29 29z" class="paper"/><path d="M22 33l11 11M51 4l11 11" class="line"/><path d="M16 50l4-11 7 7z" class="tip"/><path d="M56 8l16 16" class="line"/></svg>`;

function equipment() {
  const items = [
    ['The light table', iconTable, 'Earlier and later drawings show through in two tints. Flip the stack and the drawing moves.'],
    ['The exposure sheet', iconSheet, 'One row for every frame, one column for every plane, and the drawing’s number on the frame where it starts. A hold is the mark that runs down the column under it.'],
    ['The peg bar', iconPeg, 'Every sheet sits on the same three pegs, so each drawing lines up with the one before it and the one after.'],
    ['The pencil', iconPencil, 'Sixteen brushes, from a hard pencil to a dry brush, that follow a pen’s pressure. An eraser, and a fill that closes small gaps in a line.'],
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
    ['2', '‖', '‖', ''],
    ['3', '2', '‖', 'step'],
    ['4', '‖', '‖', ''],
    ['5', '3', '‖', 'step'],
    ['6', '‖', '‖', ''],
    ['7', '4', '‖', 'step'],
    ['8', '‖', '‖', ''],
  ];
  return `<div class="exposure-wrap">
  <table class="exposure">
    <caption>A walk on twos: each drawing is held for two frames.</caption>
    <thead><tr><th scope="col">Frame</th><th scope="col">Character</th><th scope="col">Background</th><th scope="col">Cue</th></tr></thead>
    <tbody>${rows.map(([f, d, bg, cue]) => `<tr><th scope="row">${f}</th><td>${d}</td><td>${bg}</td><td>${cue}</td></tr>`).join('')}</tbody>
  </table>
  <p class="exposure-note"><span class="pencil-tick"></span> The character drawing changes every second row, and the mark under each number is its hold. The background is drawn once and held.</p>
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
    <p class="lede">The whole studio is free. Pro is one payment that takes the mark off exports and raises their size. Studio is planned and not on sale yet.</p>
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
            (g) => `<div class="tier__group${g.label === TODAY ? ' tier__group--now' : ''}">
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
      <p>Everything under “Included today” is in the studio now. Four things are planned and not built: accounts with films synced across devices, review comments pinned to a frame, the desktop app, and scripting. The Studio tier and paid content packs are not on sale. A feature moves into “Included today” when it is in the studio.</p>
    </aside>
    <p class="price-note">Prices are in pounds sterling. Pro is a single payment, with no subscription.</p>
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
          // Only what can be had today is an offer. Studio and paid packs are not on sale.
          { '@type': 'Offer', name: 'Free', price: '0', priceCurrency: 'GBP', description: `The whole studio in the browser. Exports are up to ${FREE_LINES} pixels high with a small Pegbar mark.` },
          { '@type': 'Offer', name: 'Pro', price: '79', priceCurrency: 'GBP', description: `One payment. Exports have no mark and go up to ${PRO_LINES} pixels high.` },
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
    <p class="lede">Pegbar is a studio for drawing animation frame by frame. You draw on sheets, flip them on a light table, and time them on an exposure sheet. It runs in a browser tab, and the drawings stay on your machine until you export or publish the film.</p>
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
          <li>Draw with sixteen brushes that follow pen pressure, an eraser, and a fill that closes small gaps in a line.</li>
          <li>Keep pencil, ink and paint on separate channels, and a background on a plane of its own.</li>
          <li>Add a sheet, duplicate it, or hold a drawing for as many frames as the timing needs.</li>
          <li>Turn on the light table to see up to three drawings either side in two tints.</li>
        </ul>
      </div>
      <div>
        <h3>Time and send</h3>
        <ul class="ticks">
          <li>Play at 12, 24, 25 or 30 frames a second, step one frame at a time, and undo the last change.</li>
          <li>Put sound under the frames, key a camera move, and write dialogue cues that show as captions.</li>
          <li>Export a GIF, APNG, animated WebP, PNG sequence, sprite sheet, PSD, OpenRaster, WebM or MP4, or publish the film to a link.</li>
          <li>Save a <code>.pegbar</code> project and open it again. Import a PNG, a PSD, an OpenRaster file, a zip of frames, or a video to trace over.</li>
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
        <p>The exposure sheet is the timeline: one row for every frame, one column for every plane, and the drawing’s number on the frame where it starts. The frames it is held for carry a hold mark under it.</p>
        <p>When the stack plays, the drawings become a film. Save the project to keep the drawings and the timing together, then export the film or publish it to a link.</p>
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
        <p>The free studio has every tool, with no account to make. A class can learn the exposure sheet on the same model a studio uses, without a licence for every seat.</p>
      </article>
      <article>
        <h3>Small studios</h3>
        <p>The Studio tier is planned and not on sale yet: a shared library, review links with comments pinned to a frame, and batch rendering. Today each person works in the free studio, and Pro is a one-off licence for the people who need full-size exports without the mark.</p>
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
        <p>Draw the ball at the top, then at the bottom with a squash. Add the in-between drawings, hold each one for two frames and play it. The getting-started page walks through it in order, and the studio has a practice sheet with the path marked.</p>
      </div>
      <div class="actions actions--stack">
        <a class="buy" href="/start/">Get started</a>
        <a class="link-arrow" href="${PRODUCT.appPath}?template=bouncing-ball">Open the bouncing ball sheet</a>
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
    ${step('01', 'Open the studio', 'Pegbar opens with one sheet on the light table, a field of 1920 by 1080 pixels and 24 frames a second. The paper is in the middle with a row of buttons under it. The tools are in the Draw tab on the left, the exposure sheet is on the right and the film strip runs along the bottom. On a first visit a note above the paper lists the first keys, with three buttons: Start drawing, Start from a template and All the keys.', `<p><a class="link-arrow" href="${PRODUCT.appPath}">Open Pegbar</a></p>`)}
    ${step('02', 'Draw the first pose', `The pencil is in hand. In the Draw tab, Size sets its width and the Palette sets its colour. Draw on the paper. A pen tablet gives you pressure, and a mouse draws an even line. ${k('E')} is the eraser, ${k('F')} is Fill, which drops colour into a closed shape, and ${k('P')} picks the pencil up again.`)}
    ${step('03', 'Draw the next pose', `Press ${k('N')}, or New sheet under the paper, to add a sheet after this one. Draw the next position of the same figure. The light table is on, so the drawings either side show through the paper in two tints. ${k('L')} turns it off and on. ${k('D')}, or Duplicate, starts the next sheet from a copy of this one.`)}
    ${step('04', 'Time it', `${k('H')}, or Hold under the paper, keeps the drawing on screen for one more frame. On the exposure sheet, the Add frames box takes any number, +1 and +2 add one or two, and Delete frame takes one away. The sheet writes a drawing’s number on the frame where it starts and a hold mark on each frame after it.`)}
    ${step('05', 'Play it', `${k('Space')}, or Play under the paper, runs the scene in a loop. The frame rate is beside the film strip: 12, 24, 25 or 30 frames a second. ${k('←')} and ${k('→')}, or the arrows either side of Play, step one frame at a time.`)}
    ${step('06', 'Save the film', 'The studio writes the film to the browser after every step, and the chip at the top says when it last did. For a file of your own, open the Film tab and press Save .pegbar. Open, beside it, loads a project back and replaces the film on the table.')}
    ${step('07', 'Export a GIF', `Press Export at the top right. The Format list starts on GIF, and Export size starts at the largest size your tier writes: on the free tier that is Two-thirds, 1280 by 720. Tick Transparent background if you want one, then press Export. Free exports are up to ${FREE_LINES} pixels high and carry a small “Made with Pegbar” mark.`)}
    ${step('08', 'Or send a link', 'Publish, beside Export, puts the film on a share link that plays on a phone. It also gives you a manage link, which is the only way to take the film down, so keep it.')}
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
      <li>Draw the ball at the top of the frame, then press ${k('H')} to hold it for a second frame.</li>
      <li>Press ${k('N')} for the next sheet, draw the ball a little lower, and hold that drawing too.</li>
      <li>Draw the ball touching the ground with a squash at the bottom.</li>
      <li>Draw the ball on the way back up, then a second, smaller bounce.</li>
      <li>Press ${k('Space')} to play the stack. Change the holds until the weight looks right.</li>
      <li>Open Export and press Export for a GIF.</li>
    </ol>
    <p>Twelve drawings held for two frames each make one second of film at 24 frames a second. The <a href="${PRODUCT.appPath}?template=bouncing-ball">bouncing ball practice sheet</a> has the twelve sheets, the path and the ground line ready, at 12 frames a second.</p>
  </aside>
  <div class="next-links">
    <div>
      <h2>Every control</h2>
      <p>The manual covers each tab, the exposure sheet, sound, the camera, exporting and publishing.</p>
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

// The keyboard table. test/site.test.mjs checks it against app/src/shortcuts.ts, so a key the
// studio gains or loses fails the build until this list says the same.
const keys = [
  ['Playback', [
    [k('Space'), 'Play or stop the scene'],
    [`${k('←')} ${k('→')}`, 'Step back or forward one frame'],
    [`${k(',')} ${k('.')}`, 'Step back or forward one drawing'],
  ]],
  ['Sheets and history', [
    [`${k('Ctrl')} or ${k('⌘')} + ${k('Z')}`, 'Undo the last change'],
    [`${k('Ctrl')} or ${k('⌘')} + ${k('Shift')} + ${k('Z')}`, 'Redo the last undone change'],
    [`${k('Ctrl')} or ${k('⌘')} + ${k('Y')}`, 'Redo, as well'],
    [k('N'), 'New sheet after this drawing'],
    [k('D'), 'Duplicate this drawing as a new sheet'],
    [k('H'), 'Hold this drawing one more frame'],
  ]],
  ['Tools and channels', [
    [k('P'), 'Pencil'],
    [k('E'), 'Eraser'],
    [k('F'), 'Fill'],
    [k('1'), 'Draw on the pencil channel'],
    [k('2'), 'Draw on the ink channel'],
    [k('3'), 'Draw on the paint channel'],
  ]],
  ['View', [
    [k('L'), 'Light table on or off'],
    [k('?'), 'The list of keys, in the studio'],
  ]],
];

const manualSections = [
  {
    id: 'studio',
    title: 'The studio',
    body: `<p>The studio is one window. The paper lies on the light table in the middle, with a row of buttons under it for stepping, playing and adding sheets, and the camera folded away under that. The left column has four tabs: Draw, Film, Sound and Library. The exposure sheet is on the right. The scenes and the film strip run along the bottom.</p>
<p>The row at the top holds the film’s title, which you can type over, the scene’s name and length, a chip that says when the film was last saved to the browser, and a status line that says what just happened. To the right of those are four buttons: Templates, Keyboard, Export and Publish.</p>
<p>The field is 1920 by 1080 pixels. The studio draws at that size and scales the paper to fit the window, so a stroke is stored in film pixels however large the paper looks on screen. A new film plays at 24 frames a second.</p>
<p>The first time the studio opens, a note above the paper lists four keys and offers Start drawing, Start from a template and All the keys. It goes away when you draw or add a sheet.</p>`,
  },
  {
    id: 'draw',
    title: 'The Draw tab',
    body: `<h3>In hand</h3><p>Three tools: Pencil (${k('P')}), Eraser (${k('E')}) and Fill (${k('F')}). Fill drops colour into the shape you click, and closes small gaps in the line first, so a shape drawn with a pencil still fills when its outline has a break in it.</p>
<h3>Pencil or Eraser</h3><p>The settings of the tool in hand. Size runs from 1 to 120 pixels. Opacity, Hardness and Spacing shape the mark. Pressure chooses how the line answers a pen: Natural, Soft start, Firm, Tapered or Linear, drawn as a small graph. A pen’s pressure, tilt and speed are read as you draw, and a mouse draws at half pressure. The eraser keeps a size of its own.</p>
<h3>Channel</h3><p>Each drawing keeps three channels: Pencil (${k('1')}) for the drawing, Ink (${k('2')}) for the cleaned-up line and Paint (${k('3')}) for the colour underneath. The tool in hand works on the channel you choose, so you can paint under a line without rubbing it out.</p>
<h3>Palette</h3><p>Eight working colours are always there, followed by the film’s own swatches. Click a swatch to take it in hand. Add colour saves the colour in hand to the film’s palette, and Remove takes the selected swatch off it. Colour opens the colour picker, and the Hex box takes a value such as <code>#d9773f</code>.</p>
<h3>Light table</h3><p>The onion skin. The switch, or ${k('L')}, shows the sheets before and after the current one through the paper. Before and After choose how many, from none to three each way. Faintness sets how strongly they show, and the two colour wells set the tint of earlier and later sheets. The light table is a view while you draw. It does not change the film, and it is off during playback and in every export.</p>`,
  },
  {
    id: 'transport',
    title: 'Under the paper',
    body: `<p>The line under the paper says where you are: the frame, the length of the scene and the drawing on screen, such as “Frame 5 of 16 · drawing A3”.</p>
<p>The row of buttons under it has three groups, and each button shows its key.</p>
<h3>Step and play</h3><p>The two arrows step back and forward one frame (${k('←')} and ${k('→')}). Play runs the scene in a loop and becomes Stop while it plays (${k('Space')}). ${k(',')} and ${k('.')} step to the previous and next drawing, skipping the frames a drawing is held for.</p>
<h3>Sheets</h3><p>New sheet (${k('N')}) adds a blank drawing after the current one and goes to it. Duplicate (${k('D')}) adds a copy of the current drawing instead, for when the next pose starts from this one. Hold (${k('H')}) keeps the current drawing on screen for one more frame.</p>
<h3>Undo and redo</h3><p>Undo takes back the last change to a drawing, the timing, a plane, a cue or the camera, and Redo puts it back. Hover over either button to see what it will do.</p>
<h3>Captions</h3><p>The Captions switch at the end of the row shows the film’s dialogue cues over the paper as it plays.</p>`,
  },
  {
    id: 'sheet',
    title: 'The exposure sheet',
    body: `<p>The exposure sheet is the timeline. It has a row for every frame and a column for every plane, with a Cue column beside the frame numbers. A drawing’s number is written on the frame where it starts, and each frame it is held for carries a hold mark. An empty frame shows a dot.</p>
<p>Click a cell to go to that frame on that plane. Click a column’s heading to work on that plane: the pencil draws on it and the timing buttons act on it.</p>
<h3>Timing</h3><p>The timing buttons are always under the sheet. Type a number in Add frames and press the button beside it to hold the current drawing for that many more frames. +1 and +2 add one or two. The line under the box says how long the drawing is held now and how long it will be. Slip back and Slip forward move the whole plane one frame earlier or later. Delete frame removes the current frame from the scene. A hold is made shorter with Delete frame, one frame at a time.</p>
<h3>Planes</h3><p>Click Planes to open the section. Add plane behind adds a plane for a background, drawn once and held while the character changes in front of it. Remove plane removes the plane you are working on. Send back and Bring forward move it through the stack. Renumber numbers the plane’s drawings again in the order they appear.</p>
<p>A reference plane is a plane of guides. Its column is marked “guides · no export”. It shows on the light table while you draw and is left out of every export.</p>`,
  },
  {
    id: 'cues',
    title: 'Cues, lip-sync and captions',
    body: `<p>Click Cues and lip-sync under the exposure sheet to open the section. It opens by itself on a scene that already has cues.</p>
<h3>Cues</h3><p>Put the playhead on a frame, choose Dialogue, Sound, Music or Note, type the text and press Add cue. The cue appears in the Cue column on that frame, and the × beside it removes it.</p>
<h3>Lip-sync</h3><p>A dialogue cue has a Lip-sync button. It turns the line into one mouth shape for each sound the mouth makes, marked V on the sheet: rest, ah, ee, oh, oo, closed, teeth or tongue, with a frame between words. Mouth pace sets how many frames each shape lasts, from one to four. The mouths themselves are drawn by hand, on the frames the shapes land on.</p>
<h3>Captions</h3><p>Dialogue cues are also the film’s captions. The Captions switch under the paper shows them over the picture. Captions (.vtt) in the Export menu downloads them as a WebVTT file, and a published film carries them to its player page. A caption stays up until the next dialogue cue.</p>`,
  },
  {
    id: 'scenes',
    title: 'Scenes and the film strip',
    body: `<p>A film is one or more scenes, and each scene has its own length, planes, cues and camera. The scene buttons are at the bottom left, each with its length and its number of planes. + Scene adds one after the current scene and Remove scene removes the current one. Active scene chooses the scene on the light table, and This scene renames it.</p>
<p>The film strip has a cell for every frame of the scene, with a small picture where a drawing starts. Click a cell to go to that frame. The frame rate is at the right of the strip: 12, 24, 25 or 30 frames a second, with the scene’s running time beside it.</p>`,
  },
  {
    id: 'camera',
    title: 'The camera',
    body: `<p>The camera is a rostrum camera over the paper. Its lane is folded under the Camera heading below the row of buttons. Click Camera to open it. It opens by itself on a scene that already has a camera move.</p>
<p>Key camera here writes a key on the current frame, and Remove key takes it away. Zoom runs from 25 to 400 per cent, where 100 per cent frames the whole field. Turn runs from 180 degrees one way to 180 the other. Centre across and Centre down place the middle of the shot, in field pixels. Moving any of these writes a key at the playhead, so a move is two keys: set the shot on one frame, go to another and set it again.</p>
<p>Ease chooses how the camera travels into a key: Linear, Hold, Ease in, Ease out, Ease in and out, Slow in, Slow out, Slow both ends, or Sine in and out. The numbered buttons beside the lane jump to each key.</p>
<p>Deleting frames can take a camera key with them. The status line says so when it happens.</p>`,
  },
  {
    id: 'film',
    title: 'The Film tab',
    body: `<h3>Save and open</h3><p>Save .pegbar downloads the project as a file: the drawings, the timing, the planes, the sound, the camera and the palette. Open loads a <code>.pegbar</code> file and replaces the film on the table.</p>
<h3>Import</h3><p>Import image takes a PNG, a layered PSD or an OpenRaster file. A PNG lands on the current frame. A PSD or OpenRaster file exported from Pegbar comes back with its planes. A PSD has to be 8-bit RGB.</p>
<p>Import sequence takes a <code>.zip</code> of PNG frames. Each PNG becomes a drawing, in file-name order, held for two frames.</p>
<p>Import video takes a WebM, MP4, MOV or OGV file that your browser can play. Each frame of the clip becomes a drawing on a reference plane, up to 600 frames, so you can trace over it. Reference plane adds an empty reference plane to import onto.</p>
<h3>New film</h3><p>Start from a template opens the template list, the same one as the Templates button at the top.</p>
<h3>Licence</h3><p>The Licence panel shows the tier the studio is on and the tallest export it writes. Paste a Pro key into Licence key and press Apply key. The browser remembers the key, and Remove key takes it out again.</p>`,
  },
  {
    id: 'sound',
    title: 'The Sound tab',
    body: `<p>Import sound takes a WAV, MP3 or OGG file and puts it on a track of its own, starting at the first frame of the scene. Record takes a voice from the microphone: the film plays from its first frame while you record, for up to 60 seconds, and the take lands on a track called Scratch when you press Stop recording. The browser asks for the microphone the first time.</p>
<p>Add track adds an empty track and Remove removes the selected one. Add clip places another copy of the selected track’s sound at the current frame. Each clip is listed with its starting frame and its length, and the × removes it.</p>
<p>The selected track has a name you can change, a Gain slider from silent to twice its level, a Pan slider and a Mute box, with the waveform of its first clip drawn underneath. Check levels measures the mix and reports its peak and RMS.</p>
<p>Sound plays under the frames during playback and goes into MP4 and WebM exports. A clip cannot be trimmed or dragged after it is placed, so remove it and add it again at the right frame.</p>`,
  },
  {
    id: 'library',
    title: 'The Library tab',
    body: `<p>New film from a template opens the template list.</p>
<h3>Brushes, palettes and paper</h3><p>The library has sixteen brushes, from a hard pencil, a brush pen and a technical pen to charcoal, chalk, watercolour, a dry brush and three erasers. Click one to take it in hand. Six palettes (Pencil test, Cel paint, Storyboard, Blueprint, Pastel wash, and Ink and wash) replace the film’s swatches. Four paper stocks change the surface you draw on in the studio. The paper is a working surface and is not part of an export.</p>
<h3>Brush editor</h3><p>The editor changes the brush in hand, with a stroke drawn as you move each slider: Size, Minimum size, Opacity, Flow, Hardness, Spacing, Scatter, Jitter, Grain, Stabiliser, Wet edge, Angle and Aspect, how much pressure changes the size and the opacity, and how much tilt changes the size. Give the brush a name and save it, and it joins the list of brushes. Saved brushes are kept in this browser.</p>
<h3>Packs</h3><p>A pack is a <code>.zip</code> of brushes, palettes, paper stocks and templates. Export my brushes writes your saved brushes as a pack. Choose pack and Import pack bring one in from a file. The two packs listed under them, the Pegbar starter pack and Ink and paper, are free and import with one click. When a pack holds a template, the template is listed after the import, and opening it replaces the film on the table.</p>`,
  },
  {
    id: 'templates',
    title: 'Templates',
    body: `<p>Templates, at the top of the studio, opens the list: a bouncing ball practice sheet, a walk cycle sheet, a title card, a logo sting, a birthday card, a four-panel comic and a two-minute explainer. Each shows its length, frame rate and size. Choose one and press Replace the film with this template.</p>
<p>A template opens as a new film and replaces the one on the table. Save the open film first is in the same dialog. A template’s guides are on a reference plane: they show over the paper while you draw and are left out of every export.</p>
<p>A link can open a template too. <a href="${PRODUCT.appPath}?template=walk-cycle">The walk cycle sheet</a> on this site opens the studio with that template. On a studio that has not been used, it opens straight away. Where there is already a film on the table, the template list opens with that template chosen, and nothing is replaced until you say so.</p>`,
  },
  {
    id: 'exporting',
    title: 'Exporting',
    body: `<p>Export, at the top right, opens a menu. Choose a Format and an Export size, tick Transparent background if you want one, and press Export. The file downloads under the film’s title. While it is being written, a progress bar with a Cancel button sits under the Export button, and the studio stays usable.</p>
<div class="table-wrap"><table class="keys"><thead><tr><th scope="col">Format</th><th scope="col">What you get</th></tr></thead><tbody>
<tr><td>GIF</td><td>A looping animated GIF, with up to 256 colours in each frame.</td></tr>
<tr><td>APNG</td><td>An animated PNG in full colour.</td></tr>
<tr><td>Animated WebP</td><td>An animated WebP in full colour.</td></tr>
<tr><td>PNG sequence</td><td>A <code>.zip</code> with one PNG for every frame.</td></tr>
<tr><td>Sprite sheet</td><td>One PNG with a cell for every drawing. Atlas JSON, beside Export, then downloads the position of every cell.</td></tr>
<tr><td>PSD (layered)</td><td>A Photoshop document with a layer for each plane.</td></tr>
<tr><td>OpenRaster</td><td>An <code>.ora</code> file with a layer for each plane.</td></tr>
<tr><td>WebM</td><td>VP9 video with the sound mix. With Transparent background ticked it keeps a clear background.</td></tr>
<tr><td>MP4</td><td>H.264 video with the sound mix. It cannot carry a clear background.</td></tr>
</tbody></table></div>
<p>WebM and MP4 use the browser’s own video encoders, and each is listed only when the browser can write it. The note under the Export button says which encoders were found. An MP4 with sound carries AAC where the browser has an AAC encoder and Opus where it does not.</p>
<h3>Export size</h3><p>On the standard field the sizes are Double (3840 by 2160), Field size (1920 by 1080), Two-thirds (1280 by 720), Half (960 by 540) and Quarter (480 by 270). A size your tier does not write is marked “· Pro”, and the list starts on the largest size your tier does write: Two-thirds on the free tier, Field size with a Pro key.</p>
<p>Reference planes, the light table and the paper stock are never in an export.</p>`,
  },
  {
    id: 'publishing',
    title: 'Publishing',
    body: `<p>Publish, beside Export, puts the film on a link that plays in a browser, on a phone as well as a desk. Choose MP4, WebM or GIF. Tick List in the gallery to add the film to <a href="${PRODUCT.gallery}">the gallery</a>, and type the name to show beside it. Leave the box unticked and only people you send the link to can watch.</p>
<p>Publishing gives you two links. The share link is the one to send. The manage link is the only way to take the film down: the browser keeps it, and it is worth saving somewhere else as well. Unpublish asks twice, then removes the film, its poster and its captions for good.</p>
<p>A published film may be up to 32 MB. On the free tier it is published at up to ${FREE_LINES} pixels high with the mark, and with a Pro key at the size chosen in the Export menu.</p>`,
  },
  {
    id: 'saving',
    title: 'Saving and autosave',
    body: `<p>The studio writes the film to this browser after every step and saves the whole project every thirty seconds. The chip at the top says when it last saved. If the tab closes or reloads, the film comes back as it was, and the top row says how many steps were recovered.</p>
<p>The autosave lives in one browser on one machine. Save .pegbar in the Film tab downloads a project file you can back up, send to someone or open on another machine. After a save the chip reads “Saved to file” until the next change.</p>`,
  },
  {
    id: 'licence',
    title: 'Licence and tiers',
    body: `<p>The whole studio is free: every tool, sound, the camera, reference planes, lip-sync, every export format, templates, the library and publishing. Free exports are up to ${FREE_LINES} pixels high, which is Two-thirds on the standard field, and carry a small “Made with Pegbar” mark in the corner.</p>
<p>Pro is ${PRODUCT.prices.pro} once. It takes the mark off and raises exports to ${PRO_LINES} pixels high, which adds Field size and Double. The key arrives by email after checkout. Paste it into the Licence panel in the Film tab. The studio checks it in the browser and remembers it.</p>
<p>Studio, at ${PRODUCT.prices.studio} per seat per month, is planned and not on sale yet. Accounts with films synced across devices, review comments pinned to a frame, the desktop app and scripting are planned too, and none of them is in the studio today. The Licence panel has lines for the desktop app, scripting and Studio features. They describe the licence, and those features are not in the studio yet.</p>`,
  },
  {
    id: 'keyboard',
    title: 'Keyboard',
    body: `<p>Keyboard, at the top of the studio, or ${k('?')}, shows this list in the studio. The keys work when no box is being typed in.</p>
<div class="table-wrap"><table class="keys"><thead><tr><th scope="col">Key</th><th scope="col">What it does</th></tr></thead>
${keys
  .map(
    ([group, rows]) => `<tbody><tr><th scope="rowgroup" colspan="2">${group}</th></tr>
${rows.map(([cap, what]) => `<tr><td>${cap}</td><td>${what}</td></tr>`).join('\n')}
</tbody>`,
  )
  .join('\n')}
</table></div>`,
  },
  {
    id: 'files',
    title: 'Files Pegbar reads and writes',
    body: `<p>Pegbar reads <code>.pegbar</code> projects, PNG images, 8-bit RGB PSD files, OpenRaster files, a <code>.zip</code> of PNG frames, WAV, MP3 and OGG sound, brush packs, and WebM, MP4, MOV or OGV video as a reference to trace.</p>
<p>It writes <code>.pegbar</code> projects, GIF, APNG, animated WebP, PNG sequences, sprite sheets with a JSON atlas, layered PSD, OpenRaster, WebM, MP4, WebVTT captions and brush packs.</p>
<p>It does not read Harmony or Animate project files, and it has no text tool. The <a href="/switch/">switching page</a> has the export path from Harmony and Animate.</p>`,
  },
];

export function manual() {
  return `<section class="page-head wrap page-head--small">
  <p class="kicker">Manual</p>
  <h1>Every control in the studio</h1>
  <p class="lede">Each tab, the row under the paper, the exposure sheet, the camera, the Export menu and the files. Read it once, then keep it open beside the studio.</p>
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
          <li>In Pegbar, open the Film tab on the left, choose Import sequence and pick the zip. Each PNG becomes a drawing, in file-name order, held for two frames.</li>
        </ol>
      </div>
      <div>
        <h3>From Adobe Animate</h3>
        <ol class="numbered">
          <li>Choose File, then Export, then Export Movie.</li>
          <li>Choose PNG Sequence and a folder for the frames.</li>
          <li>Export at 1920 by 1080 if the document allows it. Resize the PNGs before import if it does not.</li>
          <li>Put the PNG files into one <code>.zip</code> file.</li>
          <li>In Pegbar, open the Film tab, choose Import sequence and pick the zip. For a single drawing, Import image takes one PNG.</li>
        </ol>
      </div>
    </div>
    <p>Then rebuild the timing on the exposure sheet. <kbd>H</kbd> holds a drawing for one more frame, the Add frames box takes any number, and Delete frame takes one away. The sound track comes across as a WAV, MP3 or OGG file, through Import sound in the Sound tab.</p>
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

