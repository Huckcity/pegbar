// Server-rendered pages. Every value is escaped. The player page loads one
// external script for its manage view and CC toggle; everything else here runs
// with no script at all. Pages are phone first: one column, fluid media,
// nothing wider than the viewport.
//
// The pages wear the product site's identity (site/docs/identity.md): its
// header with the three-peg mark, its footer, and two of its details, the
// peg-registered sheet and the light table. The stylesheet is in styles.js.

import { PLAYER_SCRIPT_PATH } from "./player-script.js";
import { PRELOAD_FONTS, STYLE } from "./styles.js";
import { formatDuration, htmlEscape } from "./util.js";

export const PAGE_CSP =
  "default-src 'none'; img-src 'self'; media-src 'self'; script-src 'self'; " +
  "connect-src 'self'; style-src 'unsafe-inline'; font-src 'self'; form-action 'self'; " +
  "base-uri 'none'; frame-ancestors 'none'";

/** Where the product site lives when the caller does not say. */
export const DEFAULT_SITE_ORIGIN = "https://pegbar-site.adam-p-gibbons.workers.dev";

const TAGLINE = "A hand-drawn animation studio for the browser.";

/**
 * The origins a page links with: `origin` is this Worker's public origin (for
 * canonical and Open Graph addresses, which must be absolute) and `siteOrigin`
 * is the product site, whose studio is at /app/.
 */
function linksFor(ctx = {}) {
  const origin = String(ctx.origin || "").replace(/\/+$/, "");
  const site = String(ctx.siteOrigin || DEFAULT_SITE_ORIGIN).replace(/\/+$/, "");
  return { origin, site, home: `${site}/`, studio: `${site}/app/` };
}

/** The three-peg mark, as the site draws it. */
function mark() {
  return `<svg class="mark" viewBox="0 0 44 24" aria-hidden="true" focusable="false"><rect x="1.5" y="4.5" width="41" height="15" rx="3" stroke="currentColor" stroke-width="2" fill="none"/><rect x="9" y="9.5" width="7" height="5" rx="2.5" stroke="currentColor" stroke-width="1.6" fill="none"/><circle cx="22" cy="12" r="2.8" stroke="currentColor" stroke-width="1.6" fill="none"/><rect x="28" y="9.5" width="7" height="5" rx="2.5" stroke="currentColor" stroke-width="1.6" fill="none"/></svg>`;
}

const PEGS = `<span class="pegs" aria-hidden="true"><i></i><i></i><i></i></span>`;

const PEG_STRIP = `<div class="peg-strip" aria-hidden="true">${"<span></span>".repeat(7)}</div>`;

const kicker = (text) =>
  `<p class="kicker"><span class="pencil-line" aria-hidden="true"></span>${htmlEscape(text)}</p>`;

function meta(name, content) {
  return `<meta name="${name}" content="${htmlEscape(content)}">`;
}

function property(name, content) {
  return `<meta property="${name}" content="${htmlEscape(content)}">`;
}

/**
 * The shell: one head, the site's header and footer. `path` is this page's own
 * address on this origin; pages with no address of their own (errors, the
 * report thanks) leave it out and are kept out of search indexes.
 */
function page({
  title,
  description,
  body,
  ctx,
  path = "",
  current = "",
  image = "",
  imageAlt = "",
  type = "website",
  video = null,
  noindex = false,
  script = false,
}) {
  const links = linksFor(ctx);
  const fullTitle = `${title} · Pegbar`;
  const url = path && links.origin ? `${links.origin}${path}` : "";
  const picture = image
    ? `${links.origin}${image}`
    : `${links.site}/og.png`;
  const pictureAlt = image
    ? imageAlt
    : "A Pegbar exposure sheet with a bouncing ball drawn on twos.";
  const head = [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<meta name="referrer" content="no-referrer">`,
    `<title>${htmlEscape(fullTitle)}</title>`,
    meta("description", description),
    noindex || !url ? `<meta name="robots" content="noindex">` : "",
    url ? `<link rel="canonical" href="${htmlEscape(url)}">` : "",
    property("og:site_name", "Pegbar"),
    property("og:title", title),
    property("og:description", description),
    property("og:type", type),
    url ? property("og:url", url) : "",
    property("og:image", picture),
    image ? "" : `${property("og:image:width", "1200")}\n${property("og:image:height", "630")}`,
    pictureAlt ? property("og:image:alt", pictureAlt) : "",
    video ? property("og:video", `${links.origin}${video.src}`) : "",
    video ? property("og:video:type", video.type) : "",
    video && video.width > 0 ? property("og:video:width", video.width) : "",
    video && video.height > 0 ? property("og:video:height", video.height) : "",
    meta("twitter:card", "summary_large_image"),
    meta("twitter:title", title),
    meta("twitter:description", description),
    meta("twitter:image", picture),
    `<meta name="theme-color" content="#f4efe4">`,
    `<link rel="icon" href="/favicon.svg" type="image/svg+xml">`,
    ...PRELOAD_FONTS.map(
      (font) =>
        `<link rel="preload" href="/fonts/${font.file}" as="font" type="font/woff2" crossorigin>`,
    ),
    `<style>${STYLE}</style>`,
    script ? `<script src="${PLAYER_SCRIPT_PATH}" defer></script>` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const home = htmlEscape(links.home);
  const studio = htmlEscape(links.studio);
  const site = htmlEscape(links.site);
  return `<!doctype html>
<html lang="en-GB">
<head>
${head}
</head>
<body>
<a class="skip" href="#main">Skip to the content</a>
<header class="bar">
<div class="wrap bar__inner">
<a class="brand" href="${home}">${mark()}<span>Pegbar</span></a>
<nav class="bar__nav" aria-label="Pegbar"><a href="/gallery"${
    current === "gallery" ? ' aria-current="page"' : ""
  }>Gallery</a><a href="${site}/start/">Getting started</a><a href="${site}/#prices">Prices</a></nav>
<a class="buy buy--small" href="${studio}">Make your own</a>
</div>
</header>
<main id="main">
${body}
</main>
<footer class="foot">
<div class="wrap foot__inner">
<div class="foot__brand">
<a class="brand" href="${home}">${mark()}<span>Pegbar</span></a>
<p>${TAGLINE}</p>
</div>
<nav class="foot__nav" aria-label="Footer">
<a href="/gallery">Gallery</a>
<a href="${studio}">Open the studio</a>
<a href="${site}/start/">Getting started</a>
<a href="${site}/manual/">Manual</a>
<a href="${site}/#prices">Prices</a>
<a href="${site}/terms/">Terms</a>
<a href="${site}/privacy/">Privacy</a>
</nav>
<p class="foot__note">Pegbar is made by ALGD LTD, company number NI744090, United Kingdom.</p>
</div>
</footer>
</body>
</html>`;
}

const authorOf = (film) => film.author || "Anonymous";

function frameSize(film) {
  return film.width > 0 && film.height > 0 ? `${film.width} × ${film.height}` : "";
}

function frameRate(film) {
  return film.fps > 0 ? `${Math.round(film.fps * 100) / 100} fps` : "";
}

/** The player page: the film, the title and author, captions, and a report form. */
export function playerPage(film, ctx = {}) {
  const links = linksFor(ctx);
  const mediaSrc = `/media/${film.filmKey}`;
  const poster = film.posterKey ? `/media/${film.posterKey}` : "";
  const isVideo = String(film.mime).startsWith("video/");
  const width = Math.max(0, Math.floor(Number(film.width) || 0));
  const height = Math.max(0, Math.floor(Number(film.height) || 0));
  const captions = film.captionsKey
    ? `<track kind="captions" src="/media/${htmlEscape(film.captionsKey)}" srclang="en" label="Captions" default>`
    : "";
  const stage = isVideo
    ? `<video controls playsinline preload="metadata"${poster ? ` poster="${htmlEscape(poster)}"` : ""}>
<source src="${htmlEscape(mediaSrc)}" type="${htmlEscape(film.mime)}">
${captions}
<p>Your browser cannot play this film. <a href="${htmlEscape(mediaSrc)}">Download it instead</a>.</p>
</video>`
    : `<img src="${htmlEscape(mediaSrc)}" alt="${htmlEscape(film.title)}"${
        width > 0 && height > 0 ? ` width="${width}" height="${height}"` : ""
      } decoding="async">`;
  // The film's own proportions, so the stage holds its shape before the film
  // loads and never grows taller than the window.
  const proportions = width > 0 && height > 0 ? ` style="--w:${width};--h:${height}"` : "";

  // A timed caption track needs a video element; an image film links the
  // WebVTT file instead, so the captions are still one click away. On a video
  // the CC button is revealed by the player script only when the track is
  // there, so no-script viewers are left with the browser's own controls
  // rather than a button that cannot work.
  let captionsCell = "";
  if (film.captionsKey && isVideo) {
    captionsCell = `<div><dt>Captions</dt><dd>Included <button type="button" class="cc-toggle" id="cc-toggle" aria-pressed="true" aria-label="Captions" title="Captions are on" hidden>CC</button></dd></div>`;
  } else if (film.captionsKey) {
    captionsCell = `<div><dt>Captions</dt><dd><a href="/media/${htmlEscape(film.captionsKey)}">Captions (WebVTT)</a></dd></div>`;
  }
  const cell = (label, value) =>
    value ? `<div><dt>${label}</dt><dd>${htmlEscape(value)}</dd></div>` : "";
  const slate = [
    cell("Running time", formatDuration(film.durationMs)),
    cell("Frame", frameSize(film)),
    cell("Rate", frameRate(film)),
    captionsCell,
  ]
    .filter(Boolean)
    .join("\n");

  const author = authorOf(film);
  const duration = formatDuration(film.durationMs);
  // og:image wants a still: the poster, or the film itself when it is an image.
  const still = poster || (isVideo ? "" : mediaSrc);

  return page({
    title: film.title,
    description: `${film.title} by ${author}. Running time ${duration}. Made in Pegbar, a hand-drawn animation studio for the browser.`,
    ctx,
    path: `/f/${film.slug}`,
    image: still,
    imageAlt: `A frame from ${film.title}.`,
    type: isVideo ? "video.other" : "website",
    video: isVideo ? { src: mediaSrc, type: film.mime, width, height } : null,
    // A film its maker did not list is for the people who have the link.
    noindex: !film.listed,
    script: true,
    body: `<div class="wrap">
<article class="film" data-film-id="${htmlEscape(film.id)}">
<section class="manage" id="manage" data-testid="manage-section" aria-labelledby="manage-heading" hidden>
<h2 id="manage-heading">Manage this film</h2>
<p>This link carries the film's manage key. The key stays in your browser until you press the button, then it goes only with the unpublish request.</p>
<button type="button" id="manage-unpublish" data-testid="manage-unpublish">Unpublish this film</button>
</section>
<p class="manage-status" id="manage-status" data-testid="manage-result" role="status" hidden></p>
<div id="film-view">
<header class="film__head">
${kicker("A film made in Pegbar")}
<h1>${htmlEscape(film.title)}</h1>
<p class="byline">by ${htmlEscape(author)}</p>
</header>
<div class="table">
${PEGS}
<div class="stage"${proportions}>${stage}</div>
</div>
<dl class="slate">
${slate}
</dl>
<div class="film__links">
<a class="made" href="${htmlEscape(links.studio)}">${mark()}<span class="link-arrow">Made with Pegbar — draw your own</span></a>
<a class="link-arrow" href="/gallery">See the gallery</a>
<p class="meta"><a href="#report">Report this film</a></p>
</div>
</div>
<section class="report" id="report">
<div>
<h2>Report this film</h2>
<p>Tell us what is wrong with it. Reports go to the person who runs Pegbar.</p>
</div>
<form method="post" action="/api/films/${htmlEscape(film.id)}/report">
<label for="reason">What is wrong with it?</label>
<textarea id="reason" name="reason" rows="3" maxlength="1000" required></textarea>
<button type="submit">Send report</button>
</form>
</section>
<section class="gone" id="unpublished" hidden>
${kicker("Unpublished")}
<h1 id="unpublished-heading" tabindex="-1">This film is no longer published</h1>
<p class="lede">The share link has stopped working and the gallery no longer lists it.</p>
<div class="actions"><a class="link-arrow" href="/gallery">See the gallery</a></div>
</section>
</article>
</div>`,
  });
}

/** What a sheet shows when its film has no poster: one drawing of the bounce. */
const SKETCH = `<svg viewBox="0 0 320 180" focusable="false"><line class="ground" x1="40" y1="138" x2="280" y2="138"/><polyline class="arc" points="84,58 128,96 172,128 214,90 252,56"/><circle class="ghost" cx="128" cy="96" r="13"/><circle class="ball" cx="172" cy="122" r="14"/></svg>`;

/** The empty gallery's figure: a blank peg-registered sheet on the light table. */
const EMPTY_SHEET = `<svg class="sheet" viewBox="0 0 640 470" role="img" aria-label="A blank peg-registered sheet on a light table, waiting for its first drawing.">
<rect x="28" y="22" width="556" height="426" fill="#ded4bf" transform="rotate(-1 306 235)"/>
<rect x="36" y="14" width="556" height="426" fill="#fbf8f0" stroke="#1d1a16" stroke-width="1.5"/>
<g class="peg-holes"><rect x="190" y="20" width="28" height="13" rx="6.5"/><circle cx="320" cy="27" r="6.5"/><rect x="422" y="20" width="28" height="13" rx="6.5"/></g>
<text class="label" x="64" y="56">GALLERY / SHEET 01</text>
<line class="rule" x1="62" y1="70" x2="566" y2="70"/>
<line class="ground" x1="92" y1="340" x2="548" y2="340"/>
<circle class="ghost" cx="314" cy="232" r="34"/>
<line class="rule" x1="62" y1="400" x2="566" y2="400"/>
<text class="label" x="64" y="424">0 FILMS</text>
<text class="pencil-note" x="344" y="426" transform="rotate(-2 450 410)">the first one goes here</text>
</svg>`;

function closing(links) {
  return `<section class="closing" aria-labelledby="closing-heading">
<div>
<h2 id="closing-heading">Make your own film</h2>
<p>Pegbar is a studio for drawing animation frame by frame. It runs in a browser tab and is free to use. Publish a film from the studio, choose to list it, and it is pinned up here.</p>
</div>
<div class="actions">
<a class="buy" href="${htmlEscape(links.studio)}">Make your own</a>
<a class="link-arrow" href="${htmlEscape(links.home)}">See what Pegbar is</a>
</div>
</section>`;
}

/** The gallery: listed films, newest first. */
export function galleryPage(films, ctx = {}) {
  const links = linksFor(ctx);
  const sheets = films
    .map((film, index) => {
      const href = htmlEscape(`/f/${film.slug}`);
      const number = String(index + 1).padStart(2, "0");
      // The poster repeats the title's link, so it is kept out of the tab order
      // and the accessibility tree; the title is the one link a film has.
      const frame = film.posterKey
        ? `<a class="pin__frame" href="${href}" aria-hidden="true" tabindex="-1"><img src="/media/${htmlEscape(film.posterKey)}" alt="" loading="lazy" decoding="async"></a>`
        : `<a class="pin__frame" href="${href}" aria-hidden="true" tabindex="-1">${SKETCH}</a>`;
      return `<li class="pin">
<article class="pin__sheet">
${PEGS}
<p class="sheet-label"><span>No. ${number}</span><b>${htmlEscape(formatDuration(film.durationMs))}</b></p>
${frame}
<div class="pin__slate">
<h2><a href="${href}">${htmlEscape(film.title)}</a></h2>
<p class="byline">by ${htmlEscape(authorOf(film))}</p>
</div>
</article>
</li>`;
    })
    .join("\n");

  // The gallery shows the newest films up to a limit, so at the limit the count
  // is of what is on the wall, not of every film there is.
  const atLimit = ctx.galleryLimit > 0 && films.length >= ctx.galleryLimit;
  const count = atLimit
    ? `The ${films.length} newest films`
    : films.length === 1
      ? "1 film"
      : `${films.length} films`;

  const body = films.length
    ? `<section class="wrap wall-section" aria-label="Films">
<p class="wall__count">${count}</p>
<ol class="wall">
${sheets}
</ol>
${closing(links)}
</section>`
    : `<section class="wrap wall-section">
<div class="empty">
<div>
<h2>No films in the gallery yet</h2>
<p class="empty-state">Make one in the studio and choose to list it.</p>
<div class="actions">
<a class="buy" href="${htmlEscape(links.studio)}">Make your own</a>
<a class="link-arrow" href="${htmlEscape(links.home)}">See what Pegbar is</a>
</div>
</div>
<div class="table">${EMPTY_SHEET}</div>
</div>
</section>`;

  const newest = films.find((film) => film.posterKey);
  return page({
    title: "Gallery of hand-drawn films",
    description:
      "Hand-drawn films made in Pegbar, an animation studio for the browser. Their makers chose to list them here. Newest first.",
    ctx,
    path: "/gallery",
    current: "gallery",
    image: newest ? `/media/${newest.posterKey}` : "",
    imageAlt: newest ? "A frame from a film in the Pegbar gallery." : "",
    body: `<section class="wrap page-head">
${kicker("Made in Pegbar")}
<h1>Gallery</h1>
<p class="lede">Films made in Pegbar that their makers chose to list. Newest first.</p>
</section>
${PEG_STRIP}
${body}`,
  });
}

/** A thanks page for a report sent from the player page's form. */
export function reportedPage(film, ctx = {}) {
  return page({
    title: "Report sent",
    description: "The report has been sent to the person who runs Pegbar.",
    ctx,
    body: `<section class="wrap page-head page-head--plain">
${kicker("Report sent")}
<h1>Thank you</h1>
<p class="lede">The report about “${htmlEscape(film.title)}” is with us. If it breaks the rules, it will
stop being listed.</p>
<div class="actions">
<a class="link-arrow" href="/f/${htmlEscape(film.slug)}">Back to the film</a>
<a class="link-arrow" href="/gallery">See the gallery</a>
</div>
</section>`,
  });
}

/** An error page for a person, not an API caller. */
export function errorPage(status, title, message, ctx = {}) {
  const links = linksFor(ctx);
  return page({
    title,
    description: message,
    ctx,
    body: `<section class="wrap page-head page-head--plain">
${kicker(String(status))}
<h1>${htmlEscape(title)}</h1>
<p class="lede">${htmlEscape(message)}</p>
<div class="actions">
<a class="link-arrow" href="/gallery">See the gallery</a>
<a class="link-arrow" href="${htmlEscape(links.home)}">Go to Pegbar</a>
</div>
</section>`,
  });
}
