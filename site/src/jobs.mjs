// The pages for the jobs people search for. Every step names a control that is in the studio and
// every figure is real output: an export or a studio screenshot from the showcase journeys
// (docs/SHOWCASE.md), in static/made/. tools/shots.mjs retakes the studio screenshots from the
// built studio. Nothing here is a mock-up.
import { PRODUCT, MAKES, TEMPLATES } from './config.mjs';
import { esc } from './layout.mjs';

const k = (key) => `<kbd>${key}</kbd>`;
const app = (template) => {
  if (template && !TEMPLATES.includes(template)) throw new Error(`no template ${template}`);
  return template ? `${PRODUCT.appPath}?template=${template}` : PRODUCT.appPath;
};

const pegStrip = `<div class="peg-strip" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span><span></span><span></span></div>`;

/** One picture from static/made/. The first picture on a page loads eagerly; the rest wait. */
function img({ src, w, h, alt, eager = false }) {
  return `<img src="/made/${src}" width="${w}" height="${h}" alt="${esc(alt)}"${eager ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async">`;
}

/** A finished export, shown as a sheet lying on the light table. */
function onTable({ pictures, caption, clear = false, eager = false }) {
  const list = Array.isArray(pictures) ? pictures : [pictures];
  const inner =
    list.length === 1
      ? img({ ...list[0], eager })
      : `<div class="made__strip">${list
          .map((p) => `<div class="made__panel">${img({ ...p, eager })}<span>${esc(p.label)}</span></div>`)
          .join('')}</div>`;
  return `<figure class="drawing made${clear ? ' made--clear' : ''}">
  <div class="drawing__table">${inner}</div>
  <figcaption>${caption}</figcaption>
</figure>`;
}

/**
 * A screenshot of the studio. A wide screen gets the whole window; a narrow one gets the paper
 * and the line under it, because a 1440-pixel window shrunk to a phone is a grey smudge.
 */
// A narrow screen gets the paper cut out of the screenshot, so a caption that points at the
// exposure sheet or the Export menu has a second wording for that crop. styles.css shows one of
// the two at the same 760px line the picture switches on.
function shot({ name, alt, caption, narrow, paper = [796, 483], eager = false }) {
  const words = narrow
    ? `<span class="shot__full">${caption}</span><span class="shot__paper">${narrow}</span>`
    : caption;
  return `<figure class="shot">
  <picture>
    <source media="(max-width: 760px)" srcset="/made/${name}-paper.webp" width="${paper[0]}" height="${paper[1]}">
    ${img({ src: `${name}.webp`, w: 1440, h: 900, alt, eager })}
  </picture>
  <figcaption>${words}</figcaption>
</figure>`;
}

function head({ kicker, h1, lede, price, cta, second, figure, wide = false }) {
  return `<section class="hero hero--job${wide ? ' hero--wide' : ''} wrap">
  <div class="hero__copy">
    <div>
      <p class="kicker"><span class="pencil-line" aria-hidden="true"></span>${kicker}</p>
      <h1>${h1}</h1>
    </div>
    <div>
      <p class="lede">${lede}</p>
      <p class="hero__price">${price}</p>
      <div class="actions"><a class="buy" href="${cta.href}">${cta.label}</a><a class="link-arrow" href="${second.href}">${second.label}</a></div>
    </div>
  </div>
  ${figure}
</section>
${pegStrip}`;
}

function section(id, title, body) {
  return `<section id="${id}" aria-labelledby="${id}-title">
    <h2 id="${id}-title">${title}</h2>
    ${body}
  </section>`;
}

function spec(rows) {
  return `<dl class="spec">${rows.map(([term, text]) => `<div><dt>${term}</dt><dd>${text}</dd></div>`).join('')}</dl>`;
}

function steps(items) {
  return `<ol class="steps steps--job">${items
    .map(
      ([title, text], i) => `<li>
      <span class="step-n">${String(i + 1).padStart(2, '0')}</span>
      <div>
        <h3>${title}</h3>
        <p>${text}</p>
      </div>
    </li>`,
    )
    .join('')}</ol>`;
}

/** What is free and what Pro adds, with the one sentence that is particular to this job. */
function plans({ free, pro }) {
  return section(
    'plans',
    'Free and Pro',
    `<div class="two-col plans">
      <div>
        <h3>Free</h3>
        <p class="tier__price">${PRODUCT.prices.free} <span>to start</span></p>
        <p>The whole studio, with no account and no time limit. Exports are up to 720 pixels high, which on the standard 1920 by 1080 field means Two-thirds (1280 by 720), Half (960 by 540) or Quarter (480 by 270), and they carry a small “Made with Pegbar” mark in the corner.</p>
        <p>${free}</p>
      </div>
      <div>
        <h3>Pro</h3>
        <p class="tier__price">${PRODUCT.prices.pro} <span>once</span></p>
        <p>One payment. The mark comes off, and exports go up to 2160 pixels high: Field size (1920 by 1080) and Double (3840 by 2160). The licence key arrives by email after checkout and goes into the Licence panel in the studio’s Film tab.</p>
        <p>${pro}</p>
        <p><a class="link-arrow" href="${PRODUCT.proLink}">Buy Pro, ${PRODUCT.prices.pro} once</a></p>
      </div>
    </div>`,
  );
}

function limits(items) {
  return `<aside class="not-yet limits" aria-labelledby="limits-title">
    <h3 id="limits-title">What Pegbar does not do</h3>
    <ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>
  </aside>`;
}

function siblings(paths) {
  return `<div class="next-links next-links--three">${paths
    .map((path) => {
      const make = MAKES.find((m) => m.path === path);
      if (!make) throw new Error(`no page ${path}`);
      return `<div>
      <h2>${make.nav}</h2>
      <p>${make.text}</p>
      <p><a class="link-arrow" href="${make.path}">${make.nav}</a></p>
    </div>`;
    })
    .join('')}</div>`;
}

function closing({ title, text, cta }) {
  return `<div class="closing closing--job">
    <div>
      <h2>${title}</h2>
      <p>${text}</p>
    </div>
    <div class="actions actions--stack">
      <a class="buy" href="${cta.href}">${cta.label}</a>
      <a class="link-arrow" href="/#prices">See the prices</a>
    </div>
  </div>`;
}

const body = (...parts) => `<div class="wrap prose-page job">\n${parts.join('\n')}\n</div>`;

// ------------------------------------------------------------------ sprite sheets

const atlasSample = `{
  "frames": [
    { "frame": 0, "frames": 2, "h": 270, "index": 0, "scene": 1, "w": 480, "x": 0, "y": 0 },
    { "frame": 2, "frames": 2, "h": 270, "index": 1, "scene": 1, "w": 480, "x": 480, "y": 0 },
    { "frame": 6, "frames": 2, "h": 270, "index": 3, "scene": 1, "w": 480, "x": 0, "y": 270 }
  ],
  "height": 540,
  "image": "sheet.png",
  "width": 1440
}`;

function spriteSheets() {
  return (
    head({
      kicker: 'Sprite sheet maker',
      h1: 'A sprite sheet maker for frames you draw yourself',
      lede: 'Pegbar is a hand-drawn animation studio that runs in a browser tab. Draw a run, a walk or an idle cycle one frame at a time, then export every drawing into one PNG, with a JSON atlas that says where each frame sits.',
      price: `Free to try. Pro is ${PRODUCT.prices.pro} once and takes the mark off the sheet.`,
      cta: { href: app('walk-cycle'), label: 'Start from the walk cycle sheet' },
      second: { href: '#steps', label: 'See the steps' },
      figure: onTable({
        eager: true,
        pictures: { src: 'run-sheet.png', w: 1440, h: 540, alt: 'A sprite sheet of six stick-figure run poses in a grid three cells wide and two rows deep.' },
        caption: 'A six-drawing run cycle exported from Pegbar as one 1440 by 540 PNG: three cells across and two rows, each cell 480 by 270. It was exported on the free tier, so each cell carries the small mark.',
      }),
    }) +
    body(
      section(
        'output',
        'What comes out',
        `<p>A sprite sheet from Pegbar is one PNG with a cell for every drawing in the film, laid out left to right and top to bottom. Beside it is a JSON atlas with the position and size of every cell and the number of frames each drawing is held for, so a game can play the cycle with the timing you set.</p>
        ${spec([
          ['The sheet', 'One PNG. The grid is as close to square as the count allows: 6 drawings make 3 by 2, 8 make 3 by 3 with one cell empty, and 12 make 4 by 3.'],
          ['A cell', 'One for each drawing while the camera is still. A drawing held for several frames gets one cell, and the atlas says how many frames it is held for. A scene with camera moves gets a cell for every frame.'],
          ['Cell size', 'The whole field at the export size: Quarter is 480 by 270, Half is 960 by 540, Two-thirds is 1280 by 720 and Field size is 1920 by 1080. Cells sit edge to edge with no padding.'],
          ['Background', 'Set Background to Transparent and everything you have not drawn on is clear. Paper puts the colour of the light table behind each cell, and White a plain white.'],
          ['The atlas', 'JSON: x, y, w and h for each cell, the first film frame it shows and the number of frames it lasts.'],
        ])}`,
      ),
      section(
        'steps',
        'Make a sprite sheet in Pegbar',
        steps([
          ['Open the studio', `The walk cycle sheet opens with eight blank drawings on twos at 12 frames a second, and a ground line and a construction figure in blue behind them. A blank film opens with one empty sheet at 24 frames a second. <a href="${app()}">Open a blank studio</a> if you would rather start there.`],
          ['Draw the first pose', `The pencil is in hand, and ${k('P')} picks it up again after another tool. Draw the pose on the paper. ${k('E')} is the eraser and ${k('F')} is Fill, which drops flat colour into a closed shape.`],
          ['Draw the next pose', `On the walk cycle sheet, ${k('.')} steps to the next drawing. On a blank film, ${k('N')} adds a new sheet and ${k('D')} duplicates the drawing you are on. The light table shows the poses either side through the paper in two tints, and ${k('L')} turns it on and off.`],
          ['Set the timing', `${k('H')} holds a drawing for one more frame, and the Add frames box on the exposure sheet takes any number. ${k('Space')} plays the cycle in a loop. The frame rate is beside the film strip: 12, 24, 25 or 30 frames a second.`],
          ['Take the guides off', 'On the walk cycle sheet the ground line and the construction figure are a plane of their own, called Ground, and they would be drawn into every cell. Click the Ground column at the top of the exposure sheet, open Planes under the sheet and choose Remove plane.'],
          ['Export the sheet', 'Press Export at the top right to open the menu. Choose Sprite sheet in the Format list and pick an Export size. Set Background to Transparent if the game draws its own. Press the Export button in the menu and the PNG downloads.'],
          ['Download the atlas', 'Open the Export menu again and press Atlas JSON, beside the Export button. It downloads the atlas for the sheet you have just exported.'],
        ]),
      ),
      shot({
        name: 'studio-run',
        alt: 'The Pegbar studio with a stick-figure run pose on the paper, the Export menu open at the top right and the film strip along the bottom.',
        caption: 'The run cycle in the studio, with the Export menu open on Sprite sheet at Quarter, 480 by 270. The film strip along the bottom shows the six drawings, A1 to A6, each held for two frames.',
        narrow: 'The first pose of the run cycle on the paper in the studio. The line under the paper reads frame 1 of 12, drawing A1.',
      }),
      section(
        'atlas',
        'Reading the atlas',
        `<pre class="atlas" tabindex="0" aria-label="Part of the atlas JSON for the run cycle"><code>${esc(atlasSample)}</code></pre>
        <p class="exposure-note"><span class="pencil-tick"></span> The atlas for the run cycle at the top of this page, with three of its six cells shown.</p>
        <p><code>x</code>, <code>y</code>, <code>w</code> and <code>h</code> are the cell’s rectangle in pixels. <code>frame</code> is the first film frame the cell shows, counting from 0, and <code>frames</code> is how many film frames the drawing is held for: at 24 frames a second, a cell with <code>frames</code> 2 lasts a twelfth of a second. <code>index</code> is the cell’s place in the order and <code>scene</code> is the scene it came from.</p>
        <p>The <code>image</code> field always reads <code>sheet.png</code>. The PNG itself downloads under the film’s title, so rename the file or change that field to match.</p>`,
      ),
      plans({
        free: 'A sprite sheet exports with cells up to 1280 by 720, and every cell carries the mark. That is enough to try the art in your game.',
        pro: 'Cells go up to 1920 by 1080 or 3840 by 2160, and no cell has a mark.',
      }),
      limits([
        'It does not pack image files you already have into a sheet. Pegbar is for drawing the frames.',
        'It does not trim the empty space around a figure. Every cell is the whole field, so draw the figure large.',
        'The atlas is Pegbar’s own plain JSON. It does not write a particular game engine’s format.',
      ]),
      closing({
        title: 'Draw the first pose.',
        text: 'The walk cycle sheet opens in the studio with its guides in place. Six or eight drawings make a cycle.',
        cta: { href: app('walk-cycle'), label: 'Start from the walk cycle sheet' },
      }),
      siblings(['/gif-animation-maker/', '/stick-figure-animation/', '/frame-by-frame-animation/']),
    )
  );
}

// ------------------------------------------------------------------ GIF

function gif() {
  return (
    head({
      kicker: 'GIF animation maker',
      h1: 'Draw an animation and export it as a looping GIF',
      lede: 'Pegbar is a studio for drawing animation frame by frame, and it runs in a browser tab. Draw a few sheets, set how long each one stays on screen, and export a GIF that loops for ever, with a transparent background if you want one.',
      price: `Free to use. Pro is ${PRODUCT.prices.pro} once, for larger GIFs without the mark.`,
      cta: { href: app(), label: 'Open the studio' },
      second: { href: '#steps', label: 'See the steps' },
      figure: onTable({
        eager: true,
        clear: true,
        pictures: { src: 'sticker.gif', w: 480, h: 270, alt: 'An animated yellow face that blinks, with the light table showing through the transparent background around it.' },
        caption: 'A three-second sticker drawn in Pegbar and exported as a 480 by 270 GIF with a transparent background, so the light table shows through around the face. Four drawings, 72 frames.',
      }),
    }) +
    body(
      section(
        'output',
        'What the GIF is like',
        `<p>The GIF is the film as it plays in the studio: the same drawings, the same holds and the same frame rate.</p>
        ${spec([
          ['Loop', 'For ever. The last frame runs straight into the first.'],
          ['Timing', 'The film’s frame rate: 12, 24, 25 or 30 frames a second. A GIF counts time in hundredths of a second, so at 24 frames a second most frames last 4 hundredths and every sixth lasts 5, and a second of film is a second of GIF.'],
          ['Size', 'Quarter is 480 by 270, Half is 960 by 540, Two-thirds is 1280 by 720 and Field size is 1920 by 1080.'],
          ['Colour', 'Up to 256 colours in each frame, chosen frame by frame.'],
          ['Transparency', 'Set Background to Transparent. A GIF pixel is either clear or solid, so a soft edge becomes a hard one.'],
          ['Other formats', 'APNG and animated WebP are in the same Format list for when 256 colours are too few. MP4 and WebM are there for video.'],
        ])}`,
      ),
      section(
        'steps',
        'Make a GIF in Pegbar',
        steps([
          ['Open the studio', 'Pegbar opens with one sheet of paper on the light table and the pencil in hand. The field is 1920 by 1080 pixels at 24 frames a second.'],
          ['Draw the first frame', `Draw on the paper with a mouse or a pen. In the Draw tab on the left, Size sets the pencil’s width and the Palette sets its colour. ${k('E')} is the eraser. ${k('F')} is Fill, which closes small gaps in an outline before it pours the colour in.`],
          ['Add the next frames', `${k('N')} adds a new sheet. ${k('D')} duplicates the drawing you are on, which is the quick way to change one detail, like the blink in the sticker above. The light table shows the sheets either side through the paper.`],
          ['Set the timing', `${k('H')} holds a drawing for one more frame, and the Add frames box on the exposure sheet takes any number: the sticker’s open eyes are held for 30 frames and its blink for 6. ${k('Space')} plays the loop.`],
          ['Export the GIF', 'Press Export at the top right to open the menu. The Format list already reads GIF. Choose an Export size, set Background to Transparent for a sticker, and press the Export button. The file downloads under the film’s title.'],
        ]),
      ),
      shot({
        name: 'studio-sticker',
        alt: 'The Pegbar studio with a yellow face on the paper, its eyes shut, and long holds on the film strip.',
        caption: 'The sticker in the studio, on the drawing with the eyes shut. The film strip along the bottom shows the long hold before the blink.',
        narrow: 'The sticker on the paper in the studio, on the drawing with the eyes shut.',
      }),
      onTable({
        pictures: { src: 'ball.gif', w: 960, h: 540, alt: 'An animated green ball bouncing in a loop.' },
        caption: 'A bouncing ball on twos, exported from Pegbar at 960 by 540: twelve drawings, 24 frames, one second.',
      }),
      plans({
        free: 'A GIF exports at up to 1280 by 720 with the mark in the bottom right corner. Both GIFs on this page were exported on the free tier and carry it.',
        pro: 'GIFs export at Field size and Double, with no mark.',
      }),
      limits([
        'It does not turn a video or a folder of photos into a GIF. A video you import becomes a guide to trace over and stays out of the export.',
        'There is no text tool. Lettering is drawn by hand.',
        'There are no ready-made characters, stickers or effects to drop in. Every frame is your own drawing.',
      ]),
      closing({
        title: 'A loop is a few drawings.',
        text: 'The sticker at the top of this page is four. Open the studio and draw the first one.',
        cta: { href: app(), label: 'Open the studio' },
      }),
      siblings(['/sprite-sheet-maker/', '/animation-software-for-beginners/', '/stick-figure-animation/']),
    )
  );
}

// ------------------------------------------------------------------ frame by frame

function frameByFrame() {
  return (
    head({
      kicker: 'Frame-by-frame animation',
      h1: 'Frame-by-frame animation software built like an animator’s desk',
      lede: 'Pegbar is hand-drawn animation software that runs in a browser tab. Every frame is a drawing you make. You draw on sheets, flip them on a light table and time them on an exposure sheet, the way it is done on paper.',
      price: `Free to use. Pro is ${PRODUCT.prices.pro} once.`,
      cta: { href: app('walk-cycle'), label: 'Start from the walk cycle sheet' },
      second: { href: '#steps', label: 'See the steps' },
      figure: onTable({
        eager: true,
        pictures: { src: 'walk.gif', w: 960, h: 540, alt: 'An animated pencil test of a stick figure walking on the spot.' },
        caption: 'A pencil test of a walk made in Pegbar: eight drawings, each held for two frames.',
      }),
    }) +
    body(
      section(
        'desk',
        'Hand-drawn animation software, piece by piece',
        `<p>The parts of the studio are the parts of an animation desk, and each one does the job it does on paper.</p>
        ${spec([
          ['Sheets', `A film is a stack of drawings. ${k('N')} adds a sheet and ${k('D')} duplicates the one you are on.`],
          ['Light table', 'The onion skin. Up to three sheets before and three after show through the paper, in a tint and a faintness you choose.'],
          ['Exposure sheet', 'The timeline. One row for every frame, one column for every plane, and the drawing’s number in the cell. A hold is the same drawing down the column.'],
          ['Brushes', 'Sixteen in the library, from a hard pencil and a brush pen to charcoal, watercolour and a dry brush. A pen’s pressure, tilt and speed shape the line.'],
          ['Ink and paint', 'Each drawing keeps pencil, ink and paint on separate channels, so colour goes under a line without rubbing it out. Fill closes small gaps in an outline.'],
          ['Planes', 'A background is drawn once on its own plane and held for the scene while the character changes in front of it.'],
          ['Camera', 'A rostrum camera over the paper. Key a zoom, a turn or a new centre on any frame and choose the ease between keys.'],
          ['Sound', 'Import a WAV, MP3 or OGG file, or record a take, and it plays under the frames.'],
          ['Export', 'GIF, APNG, animated WebP, a PNG sequence, a sprite sheet, layered PSD and OpenRaster, and MP4 or WebM video with the sound.'],
        ])}`,
      ),
      section(
        'steps',
        'A pencil test, step by step',
        steps([
          ['Open the walk cycle sheet', 'It opens with eight blank drawings on twos at 12 frames a second. Behind them is a Ground plane with a ground line and a construction figure in blue.'],
          ['Draw the first pose', 'The pencil is in hand. Draw the first pose over the construction figure, with both feet on the ground line.'],
          ['Step to the next drawing', `${k('.')} steps forward one drawing and ${k(',')} steps back. With the light table on, the poses before show through in blue and the pose after in red, so each drawing is made against its neighbours.`],
          ['Flip it', `${k('←')} and ${k('→')} step one frame at a time, which is flipping the stack. ${k('Space')} plays the scene in a loop.`],
          ['Change the timing', `Every drawing is held for two frames to start with. ${k('H')} holds the current drawing one frame longer, and Delete frame on the exposure sheet takes a frame away.`],
          ['Clean up and colour', `${k('2')} moves the pencil to the ink channel for a clean line over the rough, and ${k('3')} to the paint channel for colour underneath. The rough stays on the pencil channel.`],
          ['Export and save', 'Press Export at the top right, choose a Format and an Export size in the menu, and press the Export button. Save .pegbar, in the Film tab, keeps the project, with its drawings and its timing, as a file you can open again.'],
        ]),
      ),
      shot({
        name: 'studio-walk',
        alt: 'The Pegbar studio with a stick-figure pose on the paper and two earlier poses showing through in blue.',
        caption: 'The third pose of the walk with the light table on. The earlier poses show through the paper in blue, and the exposure sheet lists A1, A2 and A3 on twos.',
        narrow: 'The third pose of the walk on the paper with the light table on. The pose before it shows through in blue.',
      }),
      section(
        'app',
        'A drawing animation app with nothing to install',
        `<p>Pegbar is a web page. It opens in Chrome or Chromium, and you draw with a mouse or a pen tablet. The film is written to the browser after every step, and Save .pegbar in the Film tab downloads it as a project file.</p>
        <p>A scene can have more than one plane and a camera over them. In the film below, a figure of 24 poses walks in front of a background that was drawn once and held, while the camera pans across the paper.</p>`,
      ),
      shot({
        name: 'studio-cutout',
        alt: 'The Pegbar studio with a stick figure in front of hills and a sun on the paper, and the camera lane open under it.',
        caption: 'Two planes and a camera. The exposure sheet has a column for each plane, and the camera lane under the paper is open, with a key at each end of the pan and the zoom at 140 per cent.',
        narrow: 'The scene on the paper in the studio, seen through the camera at frame 24 of 96: a figure in front of a painted background, with the poses either side showing through.',
      }),
      plans({
        free: 'Drawing, the light table, the exposure sheet, planes, the camera, sound and every export format are all in the free studio.',
        pro: 'Films export at Field size and Double, with no mark.',
      }),
      limits([
        'Pegbar does not draw the frames between two poses. There are no tweens, vector shapes or bone rigs, and every frame on screen is a drawing.',
        'There is no text tool, so titles are lettered by hand.',
        'Drawing on a held frame changes the drawing for the whole hold, so plan the holds before you draw a blink or a mouth shape.',
      ]),
      closing({
        title: 'Start with eight drawings.',
        text: 'The walk cycle sheet opens with the guides in place and the pencil in hand.',
        cta: { href: app('walk-cycle'), label: 'Start from the walk cycle sheet' },
      }),
      siblings(['/rotoscoping/', '/storyboard-animatic/', '/animation-software-for-beginners/']),
    )
  );
}

// ------------------------------------------------------------------ rotoscoping

function rotoscoping() {
  return (
    head({
      kicker: 'Rotoscoping',
      h1: 'Rotoscope a video by tracing it frame by frame',
      lede: 'Import a clip into Pegbar and its frames land on a reference plane under your drawing. Trace over each one on the paper, then export the drawing on its own. The video is a guide and stays out of the film.',
      price: `Free to use in the browser. Pro is ${PRODUCT.prices.pro} once.`,
      cta: { href: app(), label: 'Open the studio' },
      second: { href: '#steps', label: 'See the steps' },
      figure: onTable({
        eager: true,
        pictures: { src: 'roto-reference.webp', w: 796, h: 449, alt: 'A frame of a test video on the Pegbar light table: a yellow block figure on a dark ground, labelled as reference guides that do not export, under a note that the sheet is blank.' },
        caption: 'The first frame of a 24-frame test clip on the light table in Pegbar. The label in the corner says it is a reference guide and does not export, and the note across the middle says the sheet in front of it is still blank.',
      }),
    }) +
    body(
      section(
        'how',
        'How rotoscoping works in Pegbar',
        `<p>The clip and the drawing are two planes of the same scene. The clip’s plane is a reference: it shows on the light table while you draw and is left out of every export.</p>
        ${spec([
          ['Video in', 'WebM, MP4, MOV or OGV, as long as your browser can play the file.'],
          ['Frames', 'Every frame of the clip becomes one reference drawing, held for one film frame. One import takes up to 600 frames, which is 25 seconds at 24 frames a second.'],
          ['The reference', 'Its own column on the exposure sheet, marked “Guides · no export”, with the clip’s frames listed down it.'],
          ['Your drawing', 'On the Character plane in front of the clip. Drawing on an empty frame starts a new drawing there.'],
          ['Export', 'Any format in the list. The reference is left out of all of them.'],
        ])}`,
      ),
      section(
        'steps',
        'Trace a clip in Pegbar',
        steps([
          ['Open the studio', 'Start with a blank film: one empty sheet at 24 frames a second.'],
          ['Import the video', 'Open the Film tab on the left, choose Import video and pick the clip. The status line counts the frames while it reads them, then says how many landed on the reference plane. The scene becomes as long as the clip.'],
          ['Trace the first frame', `The pencil is still on your own plane, so draw straight over the picture. The pencil starts near black, so on dark footage pick a lighter colour from the palette. ${k('E')} is the eraser.`],
          ['Step and trace', `${k('→')} moves to the next frame. Draw again and Pegbar starts a new drawing on that frame. Trace every frame for full motion.`],
          ['Or work on twos', `Trace a frame and press ${k('H')} to hold the drawing over the next one. Then press ${k('→')} twice and trace again. That is half the drawings, with the stepped look of film drawn on twos.`],
          ['Play it', `${k('Space')} plays the scene, with the clip under your lines.`],
          ['Export the drawing', 'Press Export at the top right, choose a Format and an Export size in the menu, and press the Export button. The film holds your lines and nothing of the clip. To lay the trace back over the footage in a video editor, set Background to Transparent and choose WebM or PNG sequence.'],
        ]),
      ),
      shot({
        name: 'studio-roto',
        alt: 'The Pegbar studio with a video frame on the paper and an exposure sheet with a Character column and a rotoscope column.',
        caption: 'The last frame of the clip in the studio. On the exposure sheet, column A is the Character plane with a drawing on every frame, and column B is the imported clip, marked as guides that do not export.',
        narrow: 'The last frame of the clip on the paper in the studio. The label in the corner marks it as a reference guide that does not export.',
      }),
      onTable({
        pictures: { src: 'roto.gif', w: 960, h: 540, alt: 'An animated outline moving from left to right across a white frame.' },
        caption: 'The GIF exported from that film: a plain outline traced round the figure on all 24 frames. None of the clip is in it.',
      }),
      plans({
        free: 'Importing a clip and tracing it are in the free studio. The export follows the same limit as any other film.',
        pro: 'The trace exports at Field size and Double, with no mark.',
      }),
      limits([
        'The tracing is done by hand. Pegbar does not find edges, follow a shape or cut a matte for you.',
        'The clip cannot be exported with the drawing on top of it. Export the drawing with a transparent background and put the two together in a video editor.',
        'The clip’s sound does not come in with the picture. Import it separately as a WAV, MP3 or OGG file if you want it under the frames.',
        'A clip longer than 600 frames comes in as its first 600.',
      ]),
      closing({
        title: 'Bring a short clip.',
        text: 'A second or two of footage is 24 to 48 frames, which is a good first trace.',
        cta: { href: app(), label: 'Open the studio' },
      }),
      siblings(['/frame-by-frame-animation/', '/storyboard-animatic/', '/gif-animation-maker/']),
    )
  );
}

// ------------------------------------------------------------------ storyboard and animatic

function storyboard() {
  const panel = (n, label) => ({
    src: `panel-${n}.webp`,
    w: 796,
    h: 449,
    label,
    alt: `Storyboard panel ${Number(n)}: a rough pencil drawing of a sun, a horizon and a building.`,
  });
  return (
    head({
      wide: true,
      kicker: 'Storyboard and animatic',
      h1: 'A storyboard you can play back as an animatic',
      lede: 'In Pegbar a storyboard panel is a drawing, and the time it stays on screen is a hold on the exposure sheet. Draw the panels, give each one its length, put sound and dialogue under them, and the board plays as an animatic in the same browser tab.',
      price: `Free to use. Pro is ${PRODUCT.prices.pro} once.`,
      cta: { href: app('explainer-two-minute'), label: 'Start from the two-minute explainer' },
      second: { href: '#steps', label: 'See the steps' },
      figure: onTable({
        eager: true,
        pictures: [panel('01', 'Panel 01 · 24 frames'), panel('07', 'Panel 07 · 24 frames'), panel('12', 'Panel 12 · 24 frames')],
        caption: 'Panels 1, 7 and 12 of a twelve-panel storyboard drawn in Pegbar. Each panel is held for 24 frames, so the animatic runs for twelve seconds. On panels 7 and 12 the light table shows the panel before in blue.',
      }),
    }) +
    body(
      section(
        'board',
        'What a board is made of',
        `<p>There is no separate storyboard mode. A board uses the same sheets, holds, scenes and sound as a finished film, so the animatic can grow into the film without starting again.</p>
        ${spec([
          ['Panel', `One drawing. ${k('N')} starts the next panel on a clean sheet.`],
          ['Length', 'A hold, counted in frames. A panel held for 24 frames lasts one second at 24 frames a second.'],
          ['Shots', 'Scenes. The + Scene button adds one with its own length and planes, and each scene has a name you can change.'],
          ['Dialogue and notes', 'Cues in the Cue column of the exposure sheet, placed at the playhead: Dialogue, Sound, Music or Note.'],
          ['Captions', 'Dialogue cues show as captions over the paper when Captions, under the paper, is ticked, and download as a WebVTT file from the Export menu.'],
          ['Sound', 'In the Sound tab, import a WAV, MP3 or OGG file onto a track, or press Record for a scratch take from the microphone.'],
          ['Camera', 'Key a push-in or a pan across a panel: zoom, turn and centre on any frame.'],
          ['Output', 'MP4 or WebM with the sound mix, a silent GIF, or a published link that plays on a phone.'],
        ])}`,
      ),
      section(
        'steps',
        'From first panel to animatic',
        steps([
          ['Open the studio', `The two-minute explainer opens with eight blank panels on six-second holds, a layout guide that does not export and ten dialogue cues already on the sheet. <a href="${app()}">A blank studio</a> opens with one sheet.`],
          ['Draw the first panel', 'Draw with the pencil. The Library tab on the left has a Storyboard palette: card white, graphite, blue pencil, red marker and three greys.'],
          ['Give it its length', 'On a blank film a new drawing lasts one frame. Type 23 in the Add frames box on the exposure sheet and press Add 23 frames, and the panel lasts 24 frames, which is one second.'],
          ['Draw the next panel', `${k('N')} adds a new sheet after the panel you are on. Draw it and set its length the same way. The scene’s running time is shown beside the film strip.`],
          ['Play the board', `${k('Space')} plays it. Panels cut on their holds, so a panel that runs long is fixed with Delete frame and one that runs short with Add frames.`],
          ['Add sound and dialogue', 'In the Sound tab, Import sound puts a music bed or a voice track under the panels, and Record takes a scratch voice from the microphone. For a line of dialogue, put the playhead on its frame, open Cues and lip-sync under the exposure sheet, choose Dialogue, type the line and press Add cue.'],
          ['Export or publish', 'Press Export at the top right and choose MP4 or WebM in the Format list for an animatic with its sound, then press the Export button. Captions (.vtt), in the same menu, downloads the dialogue as a captions file. Publish, beside Export, puts the film on a link you can send to someone.'],
        ]),
      ),
      shot({
        name: 'studio-animatic',
        alt: 'The Pegbar studio with a storyboard panel on the paper, the Add frames box set to 23 and a long film strip.',
        caption: 'Panel 7 in the studio. The Add frames box reads 23, the status line says 23 frames were added, and the film strip shows the panel starting on frame 145.',
        narrow: 'Panel 7 on the paper in the studio, with panel 6 showing through in blue. The line under the paper reads frame 145 of 168.',
      }),
      shot({
        name: 'studio-captions',
        alt: 'The Pegbar studio with a caption over the paper, the Sound tab showing a track with a recorded clip, and a dialogue cue on the exposure sheet.',
        caption: 'A two-minute film with the Sound tab open: a recorded take on the Scratch track, a dialogue cue on frame 1 of the exposure sheet and its caption over the paper.',
        narrow: 'A two-minute film in the studio with Captions ticked. The dialogue cue on this frame shows as a caption over the paper, and the dashed layout guides do not export.',
      }),
      plans({
        free: 'An animatic exports as MP4, WebM or GIF at up to 1280 by 720 with the mark, and it can be published as a link.',
        pro: 'The animatic exports at Field size and Double, with no mark.',
      }),
      limits([
        'Pegbar does not lay panels out on a page or export a board as a PDF. The board is the film strip, and what comes out is a film.',
        'It does not read a script file. Dialogue is typed into cues.',
        'A hold is made shorter with Delete frame, one frame at a time.',
        'A sound clip is placed at a frame and cannot be trimmed or dragged afterwards. Remove it and add it again at the right frame.',
        'A dialogue cue has no length of its own. Its caption stays up until the next cue.',
      ]),
      closing({
        title: 'Twelve panels make twelve seconds.',
        text: 'Draw a panel, hold it for a second, and press N for the next one.',
        cta: { href: app('explainer-two-minute'), label: 'Start from the two-minute explainer' },
      }),
      siblings(['/frame-by-frame-animation/', '/rotoscoping/', '/animation-software-for-beginners/']),
    )
  );
}

// ------------------------------------------------------------------ beginners

function beginners() {
  return (
    head({
      kicker: 'Animation for beginners',
      h1: 'Animation software for beginners, starting with a bouncing ball',
      lede: 'Pegbar opens in a browser tab with a sheet of paper and a pencil. There is no account to make and nothing to install. The first exercise every animator learns, a bouncing ball, takes three keys: P for the pencil, N for the next sheet and Space to play.',
      price: `Free to use, with no time limit. Pro is ${PRODUCT.prices.pro} once, when you want larger exports.`,
      cta: { href: app('bouncing-ball'), label: 'Open the bouncing ball sheet' },
      second: { href: '#steps', label: 'See the steps' },
      figure: onTable({
        eager: true,
        pictures: { src: 'ball.gif', w: 960, h: 540, alt: 'An animated green ball bouncing in a loop.' },
        caption: 'The first exercise, made in Pegbar: a bouncing ball on twos. Twelve drawings, 24 frames, one second.',
      }),
    }) +
    body(
      section(
        'ideas',
        'Four ideas, and the keys for them',
        `<p>Hand-drawn animation is a small number of ideas. These four are enough for a first film.</p>
        ${spec([
          ['A sheet', `One drawing. A film is a stack of them, and ${k('N')} adds the next one.`],
          ['The light table', `It shows the drawing before and the drawing after through the paper, so each new drawing is placed against the last. ${k('L')} turns it on and off.`],
          ['A hold', `How long a drawing stays on screen. ${k('H')} holds it for one more frame. Two frames for each drawing is called working on twos.`],
          ['Play', `${k('Space')} plays the stack in a loop. ${k('←')} and ${k('→')} step through it one frame at a time.`],
        ])}`,
      ),
      section(
        'steps',
        'Your first film: a bouncing ball',
        steps([
          ['Open the practice sheet', 'The bouncing ball sheet opens with twelve blank drawings, each held for two frames, at 12 frames a second. Behind them is a Guides plane with a ground line, a dashed path and a ring where each ball goes.'],
          ['Draw the first ball', `The pencil is in hand. Draw the ball on a ring at the left end of the path. To colour it in, press ${k('F')} for Fill and click inside the outline, then ${k('P')} for the pencil again.`],
          ['Step to the next drawing', `${k('.')} steps forward one drawing. Draw the ball on the next ring along the path. The light table shows your last ball in blue, so you can see how far it has moved.`],
          ['Squash it on the ground', 'Where the ball meets the ground line, draw it wider and flatter. The squash is what gives the ball its weight.'],
          ['Play it', `${k('Space')} plays the film in a loop. Go back to a drawing that looks wrong with ${k(',')} and ${k('.')}. ${k('E')} is the eraser, and ${k('Ctrl')} or ${k('Cmd')} with ${k('Z')} undoes the last stroke.`],
          ['Take the guides away', 'When the bounce reads without them, click the Guides column at the top of the exposure sheet, open Planes under the sheet and choose Remove plane.'],
          ['Export a GIF and save the film', 'Press Export at the top right. The Format list already reads GIF and the size is the largest the free studio writes, 1280 by 720. Press the Export button in the menu. Save .pegbar, in the Film tab, downloads the project so you can open it again.'],
        ]),
      ),
      shot({
        name: 'studio-ball-template',
        alt: 'The Pegbar studio with the bouncing ball practice sheet open: rings and a dashed path in blue above a ground line.',
        caption: 'The bouncing ball practice sheet as it opens: a ring for each ball, a dashed path and a ground line, with twelve drawings on twos on the film strip.',
        narrow: 'The bouncing ball practice sheet as it opens: a ring for each ball, a dashed path and a ground line.',
      }),
      section(
        'next',
        'What to try next',
        `<p>The walk cycle sheet is the second exercise: eight drawings over a construction figure. <a href="${app('walk-cycle')}">Open the walk cycle sheet</a>, or press Templates at the top of the studio for a title card, a four-panel comic and the other templates.</p>
        <p>A blank studio shows a one-line note above the paper the first time it opens, with the keys for the next sheet, a hold and play, and buttons to start drawing, start from a template or see all the keys.</p>`,
      ),
      shot({
        name: 'studio-first-run',
        paper: [795, 560],
        alt: 'A blank Pegbar studio with a note above the paper that reads “One sheet is on the table” and lists the first keys.',
        caption: 'A blank studio on its first visit: one sheet on the table and a note with the keys for the next sheet, a hold and play.',
      }),
      plans({
        free: 'Everything on this page is done in the free studio.',
        pro: 'Pro is for when a film is going somewhere that needs full size and no mark.',
      }),
      limits([
        'Pegbar does not move a drawing from one place to another for you. Every frame is drawn, which is the skill the exercises teach.',
        'There are no ready-made characters or clip art. You start with paper, guides and brushes.',
        'It is made for a computer with a mouse or a pen tablet, in Chrome or Chromium.',
      ]),
      closing({
        title: 'Twelve drawings, one second.',
        text: 'The practice sheet has the path marked. Draw a ball on each ring and press Space.',
        cta: { href: app('bouncing-ball'), label: 'Open the bouncing ball sheet' },
      }),
      siblings(['/stick-figure-animation/', '/gif-animation-maker/', '/animation-software-chromebook-linux/']),
    )
  );
}

// ------------------------------------------------------------------ Chromebook and Linux

function chromebookLinux() {
  return (
    head({
      wide: true,
      kicker: 'Chromebook and Linux',
      h1: 'Animation software for a Chromebook or a Linux desktop',
      lede: 'Pegbar is a hand-drawn animation studio that runs in the Chrome browser. There is nothing to install, so it opens the same way on a Chromebook and on a Linux desktop. You draw frame by frame, time the drawings on an exposure sheet and export a GIF or a video from the tab.',
      price: `Free to use. Pro is ${PRODUCT.prices.pro} once.`,
      cta: { href: app(), label: 'Open the studio' },
      second: { href: '#steps', label: 'See the steps' },
      figure: shot({
        eager: true,
        name: 'studio-short',
        alt: 'The whole Pegbar studio in a browser window: the Sound tab on the left, a stick figure on a hill on the paper, the Export menu open on the right and the film strip along the bottom.',
        caption: 'The whole studio in one Chrome tab on Linux, with the Sound tab and the Export menu open. The film is a sixty-second short with a sound track, and the note in the Export menu says which video encoders this browser has.',
        narrow: 'The paper of a sixty-second short in the studio, in a Chrome tab on Linux. The line under it reads frame 32 of 1440.',
      }),
    }) +
    body(
      section(
        'tab',
        'What runs in the tab',
        spec([
          ['Install', 'There is nothing to install. The studio is a web page, and it downloads about 1 MB to start.'],
          ['Browser', 'Chrome or Chromium. Those are the two it is tested in.'],
          ['Your files', 'Drawing, playback and export all happen in the browser, and the drawings stay on your machine until you export or publish a film.'],
          ['Saving', 'The film is written to the browser after every step. Save .pegbar, in the Film tab, downloads a project file that you can copy to another machine and open there.'],
          ['Drawing', 'A mouse or a trackpad draws an even line. A pen that reports pressure, tilt and speed shapes the line with them.'],
          ['Exports', 'GIF, APNG, animated WebP, PNG sequence, sprite sheet, layered PSD and OpenRaster are written by Pegbar itself. MP4 and WebM use the browser’s video encoders.'],
        ]),
      ),
      section(
        'chromebook',
        'On a Chromebook',
        `<p>A Chromebook runs Chrome, and Chrome is where Pegbar is tested, so there is no Android app or Linux container to set up. Open the studio and the paper is on screen.</p>
        <p>Exports and project files arrive as downloads, like any other file from the web. The film in progress is kept by the browser on that Chromebook, so download a <code>.pegbar</code> file before you move to another machine.</p>`,
      ),
      section(
        'linux',
        'On Linux',
        `<p>The films in Pegbar’s own showcase were made in Chrome and Chromium on a Linux desktop. There is no Wine prefix, Flatpak or package to keep up to date.</p>
        <p>Video is the one place where the browser matters. MP4 needs an H.264 encoder. Chrome has one, and a Chromium build without it leaves MP4 off the Format list and offers WebM with VP9. Where the browser has no AAC encoder, as on the Linux machine the pictures on this page were taken on, an MP4 with sound carries Opus audio. The note under the Export button in the Export menu always says which encoders were found.</p>
        <p>Layered files go out as PSD or OpenRaster with a layer for each plane, and a PSD or OpenRaster file made in Pegbar comes back in with its planes.</p>
        <p>Adobe Animate and Moho are sold for Windows and macOS only. Pegbar is a different kind of program from either: every frame is drawn by hand, and there are no tweens or rigs.</p>`,
      ),
      shot({
        name: 'studio-psd',
        alt: 'The Pegbar studio after importing a layered PSD: the Film tab on the left, a stick figure on a hill on the paper and two plane columns on the exposure sheet.',
        caption: 'A layered PSD exported from Pegbar and imported again into a fresh studio, through Import image in the Film tab. Its two planes come back as two columns on the exposure sheet, and the status line reads “Imported 2 drawings”.',
        narrow: 'A layered PSD exported from Pegbar and imported again into a fresh studio. Its two planes are back on the paper: the figure and the hill.',
      }),
      section(
        'steps',
        'Start on either',
        steps([
          ['Open the studio in Chrome', 'It opens with one sheet on the light table. Nothing is installed and there is no sign-in.'],
          ['Draw and time a few sheets', `${k('P')} is the pencil, ${k('N')} the next sheet, ${k('H')} a hold and ${k('Space')} play. ${k('?')} lists every key.`],
          ['Keep the film', 'The chip at the top of the studio shows the autosave. Open the Film tab and press Save .pegbar for a project file of your own.'],
          ['Export', 'Press Export at the top right, choose a Format and an Export size in the menu, and press the Export button. The file arrives in your downloads.'],
        ]),
      ),
      plans({
        free: 'The free studio is the same on a Chromebook, on Linux and anywhere else Chrome runs.',
        pro: 'The key is checked in the browser, so Pro is the same on every machine too. Paste it once in each browser you use.',
      }),
      limits([
        'Firefox and Safari are not tested.',
        'It has not been tested on every Chromebook model.',
        'There is no installer or desktop app to download. The studio is the web page.',
      ]),
      closing({
        title: 'Open a tab and draw.',
        text: 'The studio is one page. The first sheet is on the table when it loads.',
        cta: { href: app(), label: 'Open the studio' },
      }),
      siblings(['/animation-software-for-beginners/', '/frame-by-frame-animation/', '/gif-animation-maker/']),
    )
  );
}

// ------------------------------------------------------------------ stick figures

function stickFigure() {
  return (
    head({
      kicker: 'Stick figure animation',
      h1: 'Stick figure animation, drawn one pose at a time',
      lede: 'Pegbar is a frame-by-frame animation studio in a browser tab, and a stick figure is the quickest thing to animate in it. Draw a pose, step to the next sheet, draw the next pose against the last one, and press Space to watch it walk.',
      price: `Free to use. Pro is ${PRODUCT.prices.pro} once.`,
      cta: { href: app('walk-cycle'), label: 'Open the walk cycle sheet' },
      second: { href: '#steps', label: 'See the steps' },
      figure: onTable({
        eager: true,
        pictures: { src: 'studio-walk-template-paper.webp', w: 796, h: 483, alt: 'The walk cycle sheet on the Pegbar light table: a construction figure, a centre line and a ground line drawn in blue.' },
        caption: 'The walk cycle sheet as it opens in Pegbar: a construction figure, a centre line and a ground line in blue, ready for the first pose to be drawn over them.',
      }),
    }) +
    body(
      section(
        'parts',
        'What you work with',
        spec([
          ['The figure', 'Drawn by hand: a circle, a spine, two arms and two legs. There are no joints to drag.'],
          ['Poses', 'One drawing each. The walk cycle sheet has eight, and the run on this page is six.'],
          ['Onion skin', 'The light table shows the poses before in blue and the pose after in red.'],
          ['Timing', 'On twos to start: each pose held for two frames, at 12 frames a second.'],
          ['Background', 'On its own plane, drawn once and held while the figure moves in front of it.'],
          ['Output', 'A looping GIF, an MP4 or WebM video, or a sprite sheet for a game.'],
        ]),
      ),
      section(
        'steps',
        'Animate a stick figure walk',
        steps([
          ['Open the walk cycle sheet', 'It opens with eight blank drawings on twos at 12 frames a second, over a Ground plane that holds the guides.'],
          ['Set the line', 'The pencil is in hand. In the Draw tab on the left, set Size to about 10 pixels, so the lines still read when the film is exported small.'],
          ['Draw the first pose', 'Draw the head, spine, arms and legs over the construction figure, with both feet on the ground line and the legs at their widest.'],
          ['Step and draw the next pose', `${k('.')} steps to the next drawing. Draw the figure again with the legs a little closer together. The light table shows the pose before in blue.`],
          ['Carry on through the cycle', 'Bring the legs together, pass one in front of the other, and open them again with the other leg forward. The last pose should lead back into the first.'],
          ['Play it', `${k('Space')} loops the walk. If a pose jumps, go back to it with ${k(',')}, rub out the limb with ${k('E')} and redraw it with ${k('P')}.`],
          ['Remove the guides and export', 'Click the Ground column at the top of the exposure sheet, open Planes under the sheet and choose Remove plane. Then press Export at the top right, choose a Format and an Export size in the menu, and press the Export button.'],
        ]),
      ),
      onTable({
        pictures: { src: 'cutout.gif', w: 640, h: 360, alt: 'An animated stick figure walking across green hills under a red sun while the view pans.' },
        caption: 'A stick figure crossing a hill, made in Pegbar: 24 poses on twos in front of a background that was drawn once and held, with the camera panning across it. 96 frames, four seconds.',
      }),
      section(
        'blank',
        'On a blank sheet',
        `<p>Without the template, draw the first pose and press ${k('D')} to duplicate it onto a new sheet. Rub out the arms and legs with the eraser and redraw them in their next position. The head and spine stay where they were. Press ${k('H')} to hold each pose for a second frame.</p>
        <p>For a background, open Planes under the exposure sheet and choose Add plane behind. Draw the ground once and hold it for the length of the scene with Add frames.</p>`,
      ),
      onTable({
        pictures: { src: 'run-sheet.png', w: 1440, h: 540, alt: 'Six stick-figure run poses side by side in a grid.' },
        caption: `Six poses of a run cycle, exported from Pegbar as a <a href="/sprite-sheet-maker/">sprite sheet</a>. On the free tier each cell carries the small mark.`,
      }),
      plans({
        free: 'The hill film and the run on this page were drawn in the free studio and exported with the mark.',
        pro: 'The same films export at Field size and Double, with no mark.',
      }),
      limits([
        'Pegbar has no stick figure to pose. There are no joints, pivots or bones, and it does not fill in the frames between two poses.',
        'A pose is drawn again on every sheet. Duplicate copies the last drawing, so only the limbs that move need redrawing.',
        'There is no library of ready-made figures, props or effects.',
      ]),
      closing({
        title: 'Eight poses make a walk.',
        text: 'The walk cycle sheet has the construction figure and the ground line waiting.',
        cta: { href: app('walk-cycle'), label: 'Open the walk cycle sheet' },
      }),
      siblings(['/animation-software-for-beginners/', '/sprite-sheet-maker/', '/gif-animation-maker/']),
    )
  );
}

// ------------------------------------------------------------------ the register

/**
 * Every job page: its path, the search it answers, its title and description, the picture a
 * share card or a search result can use, and its body.
 */
export const JOBS = [
  {
    path: '/sprite-sheet-maker/',
    term: 'sprite sheet maker',
    title: `Sprite sheet maker with a JSON atlas, in the browser | ${PRODUCT.name}`,
    description:
      'Draw a run or walk cycle frame by frame in a browser tab, then export one PNG sprite sheet with a JSON atlas and a transparent background. Free to try; Pro is £9 once.',
    image: '/made/run-sheet.png',
    body: spriteSheets,
  },
  {
    path: '/gif-animation-maker/',
    term: 'gif animation maker',
    title: `GIF animation maker: draw frame by frame, export a looping GIF | ${PRODUCT.name}`,
    description:
      'Draw an animation in a browser tab and export it as a looping GIF at 12 to 30 frames a second, with a transparent background if you want one. Free to use.',
    image: '/made/sticker.gif',
    body: gif,
  },
  {
    path: '/frame-by-frame-animation/',
    term: 'frame by frame animation software',
    title: `Frame-by-frame animation software for hand-drawn work | ${PRODUCT.name}`,
    description:
      'Hand-drawn, frame-by-frame animation software in a browser tab: sheets, an onion-skin light table, an exposure sheet, planes, a camera and sound. Free to use; Pro is £9 once.',
    image: '/made/walk.gif',
    body: frameByFrame,
  },
  {
    path: '/rotoscoping/',
    term: 'rotoscope software',
    title: `Rotoscope software in the browser: trace video frame by frame | ${PRODUCT.name}`,
    description:
      'Import a video onto a reference plane, trace over it frame by frame and export only the drawing. Rotoscoping in a browser tab, with nothing to install.',
    image: '/made/roto-reference.webp',
    body: rotoscoping,
  },
  {
    path: '/storyboard-animatic/',
    term: 'storyboard software',
    title: `Storyboard and animatic software: draw panels, time them, play them | ${PRODUCT.name}`,
    description:
      'Draw storyboard panels, hold each one for its length, add sound, dialogue cues and captions, and play the board back as an animatic. Export MP4 or publish a link.',
    image: '/made/panel-01.webp',
    body: storyboard,
  },
  {
    path: '/stick-figure-animation/',
    term: 'stick figure animation software',
    title: `Stick figure animation software: draw each pose, play it back | ${PRODUCT.name}`,
    description:
      'Animate a stick figure frame by frame in a browser tab. Start from a walk cycle sheet, draw each pose against the last with onion skin, and export a GIF or a sprite sheet.',
    image: '/made/studio-walk-template-paper.webp',
    body: stickFigure,
  },
  {
    path: '/animation-software-for-beginners/',
    term: 'animation software for beginners',
    title: `Animation software for beginners: a first film in a browser tab | ${PRODUCT.name}`,
    description:
      'Animation software for beginners that opens in a browser tab with no account. Draw a bouncing ball on a practice sheet, play it and export a GIF. Free to use.',
    image: '/made/ball.gif',
    body: beginners,
  },
  {
    path: '/animation-software-chromebook-linux/',
    term: 'animation software for chromebook',
    title: `Animation software for Chromebook and Linux: runs in Chrome | ${PRODUCT.name}`,
    description:
      'Hand-drawn animation software that runs in Chrome on a Chromebook or a Linux desktop, with nothing to install. Draw frame by frame and export GIF, MP4 or WebM.',
    image: '/made/studio-short.webp',
    body: chromebookLinux,
  },
];

for (const make of MAKES) {
  if (!JOBS.some((job) => job.path === make.path)) throw new Error(`no job page for ${make.path}`);
}
