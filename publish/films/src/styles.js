// The films pages' stylesheet, inlined into every page (the policy allows inline
// style and nothing else from outside this origin).
//
// The tokens, type and motifs are the product site's (site/src/styles.css and
// site/docs/identity.md): paper, ink, a red pencil, light-table green, Familjen
// Grotesk for reading and Courier Prime for labels, peg holes and ruled lines.
// Change a token there and change it here. The fonts are served by this Worker
// from /fonts/, because the site is a different origin.

/** The font files the stylesheet names; the Worker serves exactly these. */
export const FONT_FILES = [
  { family: "Familjen Grotesk", weight: 400, file: "familjen-grotesk-latin-400-normal.woff2" },
  { family: "Familjen Grotesk", weight: 700, file: "familjen-grotesk-latin-700-normal.woff2" },
  { family: "Courier Prime", weight: 400, file: "courier-prime-latin-400-normal.woff2" },
  { family: "Courier Prime", weight: 700, file: "courier-prime-latin-700-normal.woff2" },
];

/** The two faces every page draws its first screen with. */
export const PRELOAD_FONTS = FONT_FILES.filter((font) => font.family === "Familjen Grotesk");

const FONT_FACES = FONT_FILES.map(
  (font) => `@font-face {
  font-family: "${font.family}";
  src: url("/fonts/${font.file}") format("woff2");
  font-weight: ${font.weight};
  font-style: normal;
  font-display: swap;
}`,
).join("\n");

export const STYLE = `${FONT_FACES}
:root {
  color-scheme: light;
  --paper: #f4efe4;
  --paper-2: #fbf8f0;
  --paper-3: #e8dfcc;
  --stack: #ded4bf;
  --ink: #1d1a16;
  --muted: #5d564a;
  --line: #cdc2ac;
  --line-strong: #9f937c;
  --accent: #9f2f22;
  --accent-dark: #7d2118;
  --table: #cfe2d6;
  --sans: "Familjen Grotesk", "Helvetica Neue", Arial, sans-serif;
  --mono: "Courier Prime", "Courier New", monospace;
  --wrap: 1160px;
  --gutter: clamp(18px, 4vw, 56px);
}
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background-color: var(--paper);
  background-image: radial-gradient(rgba(29, 26, 22, 0.045) 0.55px, transparent 0.55px);
  background-size: 7px 7px;
  color: var(--ink);
  font-family: var(--sans);
  font-size: 17px;
  line-height: 1.6;
  text-rendering: optimizeLegibility;
}
::selection { background: var(--accent); color: var(--paper-2); }
a { color: var(--accent-dark); text-decoration-thickness: 1.5px; text-underline-offset: 3px; }
a:hover { color: var(--ink); }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
h1, h2, h3 { margin: 0; line-height: 1.08; letter-spacing: -0.015em; font-weight: 700;
  overflow-wrap: anywhere; }
h1 { font-size: clamp(2.3rem, 5.6vw, 4rem); }
h2 { font-size: clamp(1.45rem, 2.6vw, 1.9rem); }
p { margin: 0.9em 0; overflow-wrap: break-word; }
[hidden] { display: none !important; }
main { flex: 1 0 auto; }
.wrap { width: min(var(--wrap), calc(100% - var(--gutter) * 2)); margin-inline: auto; }
.skip { position: absolute; left: 12px; top: -60px; z-index: 10; padding: 10px 16px;
  background: var(--ink); color: var(--paper-2); font-family: var(--mono); font-size: 13px; }
.skip:focus { top: 12px; color: var(--paper-2); }

/* ---- header: the site's bar, with the three-peg mark */
.bar { border-bottom: 1.5px solid var(--ink); background: var(--paper); }
.bar__inner { display: grid; grid-template-columns: auto 1fr auto; align-items: center;
  gap: 28px; min-height: 76px; padding: 10px 0; }
.brand { display: inline-flex; align-items: center; gap: 10px; color: var(--ink);
  text-decoration: none; font-weight: 700; font-size: 1.25rem; letter-spacing: -0.02em; }
.brand:hover { color: var(--ink); }
.mark { width: 44px; height: 24px; flex: none; }
.bar__nav { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px 22px;
  font-family: var(--mono); font-size: 13px; letter-spacing: 0.02em; }
.bar__nav a { color: var(--ink); text-decoration: none; padding: 4px 0;
  border-bottom: 1.5px solid transparent; }
.bar__nav a:hover, .bar__nav a[aria-current="page"] { border-bottom-color: var(--accent); }

/* ---- buttons and links */
.buy, .manage button, .report button {
  display: inline-block; background: var(--accent); color: var(--paper-2);
  border: 1.5px solid var(--accent-dark); border-radius: 2px; padding: 13px 20px;
  font-family: var(--mono); font-size: 13px; font-weight: 700; letter-spacing: 0.04em;
  line-height: 1; text-decoration: none; text-transform: uppercase; cursor: pointer;
  box-shadow: 2px 2px 0 var(--ink);
  transition: background 120ms ease, transform 120ms ease, box-shadow 120ms ease; }
.buy:hover, .manage button:hover { background: var(--accent-dark); color: var(--paper-2);
  transform: translate(1px, 1px); box-shadow: 1px 1px 0 var(--ink); }
.buy--small { padding: 11px 14px; font-size: 11px; box-shadow: 1.5px 1.5px 0 var(--ink); }
.link-arrow { display: inline-block; font-family: var(--mono); font-size: 14px; font-weight: 700;
  text-transform: uppercase; letter-spacing: 0.03em; text-decoration: none;
  border-bottom: 1.5px solid currentColor; padding-bottom: 2px; }
.link-arrow::after { content: " →"; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 18px 26px; margin-top: 26px; }
.kicker { display: flex; align-items: center; gap: 10px; margin: 0 0 18px;
  font-family: var(--mono); font-size: 12px; font-weight: 700; letter-spacing: 0.14em;
  text-transform: uppercase; color: var(--muted); }
.kicker a { color: inherit; }
.pencil-line { display: inline-block; flex: none; width: 38px; height: 2px;
  background: var(--accent); transform: rotate(-3deg); }
.lede { font-size: clamp(1.08rem, 1.5vw, 1.25rem); line-height: 1.5; color: var(--muted); }

/* ---- peg holes: the mark's three holes, punched in a sheet or along a divider */
.pegs { display: flex; justify-content: center; align-items: center; gap: 21%; }
.pegs i { display: block; flex: none; width: 26px; height: 10px; border: 1.5px solid var(--ink);
  border-radius: 6px; background: var(--paper); }
.pegs i:nth-child(2) { width: 10px; border-radius: 50%; }
.peg-strip { display: flex; justify-content: center; align-items: center;
  gap: clamp(26px, 11vw, 148px); padding: 11px var(--gutter);
  border-top: 1.5px solid var(--ink); border-bottom: 1.5px solid var(--ink);
  background: var(--paper-2); }
.peg-strip span { display: block; width: clamp(22px, 3vw, 34px); height: 10px;
  border: 1.5px solid var(--ink); border-radius: 6px; background: var(--paper); }

/* ---- page heads (gallery, report sent, errors) */
.page-head { padding: clamp(36px, 5.4vw, 64px) 0 clamp(28px, 4vw, 46px); }
.page-head h1 + .lede { margin: 18px 0 0; }
.page-head--plain { padding-bottom: clamp(56px, 9vw, 110px); }

/* ---- the gallery wall: one peg-registered sheet per film, on its own small stack */
.wall-section { padding: clamp(34px, 5vw, 58px) 0 clamp(52px, 7vw, 88px); }
.wall__count { margin: 0 0 clamp(22px, 3vw, 30px); padding-bottom: 12px;
  border-bottom: 1.5px solid var(--line-strong); font-family: var(--mono); font-size: 12px;
  font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted); }
.wall { list-style: none; margin: 0; padding: 0; display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(300px, 100%), 1fr));
  gap: clamp(34px, 4vw, 50px) clamp(24px, 3.2vw, 42px); }
.pin { position: relative; min-width: 0; }
.pin::before { content: ""; position: absolute; inset: 0; background: var(--stack);
  transform: translate(5px, 7px) rotate(-1.1deg); }
.pin:nth-child(3n + 2)::before { transform: translate(-4px, 7px) rotate(0.9deg); }
.pin:nth-child(4n + 3)::before { transform: translate(6px, 6px) rotate(0.6deg); }
.pin:nth-child(5n + 4)::before { transform: translate(-5px, 8px) rotate(-0.7deg); }
.pin__sheet { position: relative; display: flex; flex-direction: column; height: 100%;
  padding: 0 16px 16px; background: var(--paper-2); border: 1.5px solid var(--ink);
  transition: transform 140ms ease; }
.pin:hover .pin__sheet, .pin:focus-within .pin__sheet { transform: translate(-2px, -3px); }
.pin .pegs { padding: 9px 0 8px; }
.sheet-label { display: flex; justify-content: space-between; gap: 12px; margin: 0;
  padding-bottom: 7px; border-bottom: 1.4px solid var(--ink); font-family: var(--mono);
  font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase;
  color: var(--muted); }
.sheet-label b { color: var(--ink); font-size: 13px; letter-spacing: 0.04em; }
.pin__frame { display: block; margin: 12px 0; aspect-ratio: 16 / 9; overflow: hidden;
  background-color: var(--table);
  background-image: linear-gradient(rgba(29, 26, 22, 0.055) 1px, transparent 1px),
    linear-gradient(90deg, rgba(29, 26, 22, 0.055) 1px, transparent 1px);
  background-size: 16px 16px; border: 1px solid var(--line-strong); }
.pin__frame img, .pin__frame svg { display: block; width: 100%; height: 100%; }
.pin__frame img { object-fit: contain; }
.pin__frame svg { background: var(--paper-2); }
.pin__slate { padding-top: 11px; border-top: 1.4px solid var(--ink); }
.pin h2 { font-size: 1.3rem; line-height: 1.18; letter-spacing: -0.012em; }
.pin h2 a { color: var(--ink); text-decoration: none; }
.pin h2 a:hover { color: var(--accent-dark); text-decoration: underline;
  text-decoration-thickness: 1.5px; }
.byline { margin: 0; font-family: var(--mono); font-size: 14px; color: var(--muted);
  overflow-wrap: anywhere; }
.pin .byline { margin-top: 6px; font-size: 12.5px; }

/* The drawings shared by the no-poster sketch and the empty-gallery sheet. */
.ball { fill: var(--paper-2); stroke: var(--ink); stroke-width: 2.2; }
.ghost { fill: none; stroke: var(--accent); stroke-width: 1.4; stroke-dasharray: 3 4; opacity: 0.6; }
.arc { fill: none; stroke: var(--accent); stroke-width: 1.8; stroke-dasharray: 6 7; opacity: 0.8; }
.ground { stroke: var(--line-strong); stroke-width: 1.2; }
.rule { stroke: var(--ink); stroke-width: 1.4; }
.peg-holes rect, .peg-holes circle { fill: var(--paper); stroke: var(--ink); stroke-width: 1.6; }
.sheet text { font-family: var(--mono); }
.sheet .label { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; fill: var(--muted); }
.sheet .pencil-note { font-size: 15px; fill: var(--accent); }

/* ---- the light table: where the film plays, and where the empty sheet waits */
.table { position: relative; padding: clamp(12px, 2.4vw, 26px); border: 1.5px solid var(--ink);
  background-color: var(--table);
  background-image: linear-gradient(rgba(29, 26, 22, 0.055) 1px, transparent 1px),
    linear-gradient(90deg, rgba(29, 26, 22, 0.055) 1px, transparent 1px);
  background-size: 24px 24px; box-shadow: 8px 8px 0 var(--paper-3); }
.sheet { display: block; width: 100%; height: auto; overflow: visible;
  filter: drop-shadow(0 6px 10px rgba(29, 26, 22, 0.16)); }
.empty { display: grid; grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
  gap: clamp(28px, 5vw, 64px); align-items: center; }
.empty h2 { margin-bottom: 12px; }
.empty-state { margin: 0; font-size: clamp(1.08rem, 1.5vw, 1.25rem); line-height: 1.5;
  color: var(--muted); }

/* ---- the closing sheet */
.closing { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(0, 0.65fr);
  gap: 24px 32px; align-items: center; margin-top: clamp(48px, 7vw, 84px);
  padding: clamp(24px, 4vw, 44px); border: 1.5px solid var(--ink); background: var(--paper-2);
  box-shadow: 6px 6px 0 var(--paper-3); }
.closing h2 { margin-bottom: 10px; }
.closing p { margin: 0; color: var(--muted); }
.closing .actions { margin-top: 0; flex-direction: column; align-items: flex-start; }

/* ---- the player page */
.film { padding: clamp(26px, 4vw, 44px) 0 clamp(52px, 7vw, 88px); }
.film__head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 22px;
  margin-bottom: clamp(18px, 2.4vw, 26px); }
.film__head .kicker { flex: 0 0 100%; margin-bottom: 6px; }
.film__head h1 { min-width: 0; font-size: clamp(2rem, 4.6vw, 3.2rem); }
.film__head .byline { min-width: 0; font-size: 15px; }
.film .table { padding-top: 0; }
.film .pegs { padding: clamp(9px, 1.6vw, 14px) 0; gap: clamp(60px, 22%, 260px); }
.film .pegs i { background: var(--paper-2); }
/* The stage is as wide as the table, unless that would make the film taller than
   most of the window; --w and --h are the film's own size, set on the element. */
.stage { --w: 16; --h: 9; width: 100%;
  max-width: max(240px, calc(64vh * var(--w) / var(--h))); margin-inline: auto;
  background: #16191c; border: 1.5px solid var(--ink);
  box-shadow: 0 6px 14px rgba(29, 26, 22, 0.2); }
.stage video, .stage img { display: block; width: 100%; height: auto;
  aspect-ratio: var(--w) / var(--h); }
.stage video { background: #000; }
.stage img { object-fit: contain; background: var(--paper-2); }
/* Captions in the page's own type on a dark plate, legible over any frame.
   ::cue is the browser's caption box; the plate keeps it readable on a bright
   frame and the shadow keeps it readable on a dark one. */
video::cue {
  color: #fffdf8;
  background-color: rgba(22, 25, 28, 0.86);
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 1.05em;
  font-weight: 600;
  line-height: 1.35;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85);
  white-space: pre-line;
}
/* The slate under the film, ruled like a timing sheet. */
.slate { display: flex; flex-wrap: wrap; gap: 1px; margin: clamp(22px, 3vw, 30px) 0 0;
  border-top: 1.5px solid var(--ink); border-bottom: 1.5px solid var(--ink);
  background: var(--line); }
.slate > div { flex: 1 1 150px; min-width: 0; padding: 12px 16px 13px;
  background: var(--paper-2); }
.slate dt { font-family: var(--mono); font-size: 11px; font-weight: 700; letter-spacing: 0.1em;
  text-transform: uppercase; color: var(--muted); }
.slate dd { margin: 3px 0 0; font-family: var(--mono); font-size: 16px; font-weight: 700; }
.slate dd a { font-weight: 400; }
/* A CC button is revealed by the player script only when a caption track is
   there, so a no-script viewer never gets a dead control. */
button.cc-toggle { margin: 0 0 0 6px; padding: 2px 8px; border: 1.5px solid var(--ink);
  border-radius: 2px; background: var(--paper-2); color: var(--ink); font-family: var(--mono);
  font-size: 12px; font-weight: 700; letter-spacing: 0.06em; line-height: 1.4; cursor: pointer;
  vertical-align: 1px; }
button.cc-toggle[aria-pressed="true"] { background: var(--ink); color: var(--paper-2); }
button.cc-toggle:hover { background: var(--paper-3); }
button.cc-toggle[aria-pressed="true"]:hover { background: #3a342c; }
.film__links { display: flex; flex-wrap: wrap; align-items: center; gap: 14px 30px;
  margin-top: clamp(20px, 2.6vw, 28px); }
.film__links .made { display: inline-flex; align-items: center; gap: 12px;
  text-decoration: none; }
.film__links .made .mark { width: 36px; height: 20px; color: var(--ink); }
.meta { margin: 0 0 0 auto; font-family: var(--mono); font-size: 13px; color: var(--muted); }
.meta a { color: var(--muted); }
.meta a:hover { color: var(--accent-dark); }

/* The manage link's own sheet: the red margin of the site's notes. */
.manage { margin: 0 0 clamp(22px, 3vw, 32px); padding: 20px 24px 24px; border: 1.5px solid var(--ink);
  border-left: 6px solid var(--accent); background: var(--paper-2); }
.manage h2 { margin: 0 0 6px; font-size: 1.35rem; }
.manage p { margin: 0 0 16px; font-size: 15px; line-height: 1.55; color: var(--muted); }
.manage button[disabled] { opacity: 0.65; cursor: progress; transform: none;
  box-shadow: 2px 2px 0 var(--ink); }
.manage-status { min-height: 1.5em; margin: 0 0 clamp(22px, 3vw, 32px); font-family: var(--mono); font-size: 14px;
  font-weight: 700; color: var(--accent-dark); }
.manage-status:empty { min-height: 0; margin: 0; }
.gone { padding: clamp(14px, 3vw, 34px) 0 clamp(20px, 4vw, 48px); }
.gone .lede { margin: 18px 0 0; }

/* The report form: there for anyone, and quiet. */
.report { display: grid; grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr);
  gap: 10px clamp(24px, 5vw, 64px); margin-top: clamp(44px, 6vw, 72px);
  padding-top: clamp(22px, 3vw, 30px); border-top: 1.5px solid var(--line-strong); }
.report h2 { font-size: 1.25rem; }
.report p { margin: 8px 0 0; font-size: 15px; line-height: 1.55; color: var(--muted); }
.report label { display: block; margin: 0 0 8px; font-family: var(--mono); font-size: 12px;
  font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
.report textarea { display: block; width: 100%; padding: 10px 12px;
  border: 1.5px solid var(--line-strong); border-radius: 2px; background: var(--paper-2);
  color: inherit; font: inherit; font-size: 16px; line-height: 1.5; resize: vertical; }
.report textarea:focus { border-color: var(--ink); }
.report button { margin-top: 12px; padding: 11px 16px; background: transparent;
  color: var(--accent-dark); box-shadow: none; }
.report button:hover { background: var(--accent); color: var(--paper-2); }

/* ---- footer */
.foot { border-top: 1.5px solid var(--ink); background: var(--paper-2); padding: 42px 0 30px; }
.foot__inner { display: grid; grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.4fr);
  gap: 26px 56px; align-items: start; }
.foot__brand p { font-size: 14px; color: var(--muted); margin: 12px 0 0; }
.foot__nav { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 28px;
  font-family: var(--mono); font-size: 13px; }
.foot__nav a { color: var(--ink); text-decoration: none; }
.foot__nav a:hover { color: var(--accent-dark); text-decoration: underline; }
.foot__note { grid-column: 1 / -1; margin: 26px 0 0; padding-top: 18px;
  border-top: 1px solid var(--line); font-family: var(--mono); font-size: 11px;
  color: var(--muted); }

@media (max-width: 760px) {
  body { font-size: 16.5px; }
  .bar__inner { grid-template-columns: 1fr auto; gap: 10px 16px; padding: 12px 0; }
  .bar__nav { grid-column: 1 / -1; grid-row: 2; justify-content: flex-start; gap: 4px 18px;
    padding-top: 4px; }
  .bar__nav a { padding: 6px 0; }
  .buy--small { padding: 10px 12px; font-size: 10px; }
  .empty, .closing, .report, .foot__inner { grid-template-columns: 1fr; }
  .foot__nav { grid-template-columns: 1fr; }
  .meta { margin-left: 0; }
}
@media (max-width: 520px) {
  .wrap { width: min(var(--wrap), calc(100% - 32px)); }
  .brand { font-size: 1.1rem; gap: 8px; }
  .mark { width: 36px; }
  .bar__nav { font-size: 11px; gap: 2px 12px; }
  .peg-strip { gap: 22px; padding: 10px 16px; }
  .peg-strip span { width: 24px; height: 9px; }
  .table { box-shadow: 4px 4px 0 var(--paper-3); }
  .film .table { padding: 0 8px 8px; }
  .pegs i { width: 22px; height: 9px; }
  .pegs i:nth-child(2) { width: 9px; }
  .slate > div { flex-basis: 120px; padding: 10px 12px 11px; }
  .closing { box-shadow: 4px 4px 0 var(--paper-3); }
  .manage { padding: 16px 16px 20px; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition-duration: 0.01ms !important; }
}
`;
