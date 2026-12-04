// Server-rendered pages. No script runs on these pages and every value is escaped.
// They are phone first: one column, fluid media, nothing wider than the viewport.

import { formatDuration, htmlEscape } from "./util.js";

export const PAGE_CSP =
  "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; " +
  "form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

const STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  html, body { margin: 0; }
  body { background: #f3f1ea; color: #1c2126;
    font: 16px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width: 100%; max-width: 860px; margin: 0 auto; padding: 18px 16px 56px; }
  .masthead { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
  .brand { color: #1c2126; text-decoration: none; font-weight: 700; letter-spacing: -0.01em; }
  .brand .dot { color: #c8452e; }
  .masthead .more { color: #5d666e; font-size: 14px; text-decoration: none; }
  .masthead .more:hover { color: #1c2126; text-decoration: underline; }
  h1 { font-size: clamp(24px, 6vw, 34px); line-height: 1.12; letter-spacing: -0.02em;
    margin: 20px 0 4px; overflow-wrap: anywhere; }
  h2 { font-size: 18px; margin: 0 0 8px; }
  p { margin: 0 0 12px; }
  a { color: #9b3a2b; }
  .byline { color: #5d666e; margin: 0 0 16px; overflow-wrap: anywhere; }
  .stage { background: #16191c; border: 1px solid #d8d3c7; border-radius: 10px;
    overflow: hidden; }
  .stage video, .stage img { display: block; width: 100%; height: auto; max-height: 78vh; }
  .stage video { background: #000; }
  .stage img { object-fit: contain; }
  .meta { color: #5d666e; font-size: 14px; margin: 10px 0 0; }
  .meta a { color: #9b3a2b; }
  .report { margin-top: 36px; border-top: 1px solid #d8d3c7; padding-top: 16px; }
  .report p { color: #5d666e; font-size: 14px; }
  label { display: block; font-weight: 600; margin: 6px 0 4px; }
  textarea { width: 100%; max-width: 520px; padding: 9px 11px; border: 1px solid #b9b2a3;
    border-radius: 6px; background: #fffdf8; color: inherit; font: inherit; resize: vertical; }
  button { margin-top: 10px; padding: 9px 16px; border: 0; border-radius: 6px;
    background: #1c2126; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
  button:hover { background: #333b42; }
  .grid { list-style: none; margin: 24px 0 0; padding: 0; display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr)); gap: 18px; }
  .card { background: #fffdf8; border: 1px solid #d8d3c7; border-radius: 10px;
    overflow: hidden; min-width: 0; }
  .thumb { display: block; background: #e7e2d6; aspect-ratio: 16 / 9; }
  .thumb img { display: block; width: 100%; height: 100%; object-fit: cover; }
  .thumb.empty { display: grid; place-items: center; font-size: 34px; font-weight: 700;
    color: #b9b2a3; }
  .card-body { padding: 12px 14px 14px; min-width: 0; }
  .card h2 { margin: 0; font-size: 17px; line-height: 1.25; overflow-wrap: anywhere; }
  .card h2 a { color: #1c2126; text-decoration: none; }
  .card h2 a:hover { text-decoration: underline; }
  .card .byline { margin: 2px 0 0; font-size: 14px; }
  .card .meta { margin: 6px 0 0; font-size: 13px; }
  .lede { color: #5d666e; max-width: 56ch; }
  .empty-state { background: #fffdf8; border: 1px dashed #b9b2a3; border-radius: 10px;
    padding: 22px; color: #5d666e; }
  footer { margin-top: 48px; border-top: 1px solid #d8d3c7; padding-top: 14px;
    color: #5d666e; font-size: 12px; }
  footer a { color: #5d666e; }
`;

function page(title, body) {
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#f3f1ea">
<title>${htmlEscape(title)} · Pegbar</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
<footer>Pegbar is made by ALGD LTD, company number NI744090, United Kingdom.</footer>
</main>
</body>
</html>`;
}

const masthead = () => `<header class="masthead">
<a class="brand" href="/gallery"><span class="dot">●</span> Pegbar</a>
<a class="more" href="/gallery">Gallery</a>
</header>`;

function runningTime(film) {
  const parts = [formatDuration(film.durationMs)];
  if (film.width > 0 && film.height > 0) parts.push(`${film.width} × ${film.height}`);
  if (film.fps > 0) parts.push(`${Math.round(film.fps * 100) / 100} fps`);
  return parts.join(" · ");
}

/** The player page: the film, the title and author, captions, and a report form. */
export function playerPage(film) {
  const mediaSrc = `/media/${film.filmKey}`;
  const poster = film.posterKey ? `/media/${film.posterKey}` : "";
  const captions = film.captionsKey
    ? `<track kind="captions" src="/media/${film.captionsKey}" srclang="en" label="Captions" default>`
    : "";
  const stage = String(film.mime).startsWith("video/")
    ? `<video controls playsinline preload="metadata"${poster ? ` poster="${htmlEscape(poster)}"` : ""}>
<source src="${htmlEscape(mediaSrc)}" type="${htmlEscape(film.mime)}">
${captions}
<p>Your browser cannot play this film. <a href="${htmlEscape(mediaSrc)}">Download it instead</a>.</p>
</video>`
    : `<img src="${htmlEscape(mediaSrc)}" alt="${htmlEscape(film.title)}"${
        film.width > 0 && film.height > 0
          ? ` width="${film.width}" height="${film.height}"`
          : ""
      } decoding="async">`;

  // A timed caption track needs a video element; an image film links the
  // WebVTT file instead, so the captions are still one click away.
  const captionsLink =
    film.captionsKey && !String(film.mime).startsWith("video/")
      ? ` · <a href="/media/${film.captionsKey}">Captions (WebVTT)</a>`
      : "";

  return page(
    film.title,
    `${masthead()}
<article>
<h1>${htmlEscape(film.title)}</h1>
<p class="byline">by ${htmlEscape(film.author || "Anonymous")}</p>
<div class="stage">${stage}</div>
<p class="meta">${htmlEscape(runningTime(film))}${captionsLink} · <a href="#report">Report this film</a></p>
<section class="report" id="report">
<h2>Report this film</h2>
<p>Tell us what is wrong with it. Reports go to the person who runs Pegbar.</p>
<form method="post" action="/api/films/${htmlEscape(film.id)}/report">
<label for="reason">What is wrong with it?</label>
<textarea id="reason" name="reason" rows="3" maxlength="1000" required></textarea>
<button type="submit">Send report</button>
</form>
</section>
</article>`,
  );
}

/** The gallery: listed films, newest first. */
export function galleryPage(films) {
  const cards = films
    .map((film) => {
      const href = `/f/${film.slug}`;
      const thumb = film.posterKey
        ? `<a class="thumb" href="${htmlEscape(href)}"><img src="/media/${film.posterKey}" alt="" loading="lazy" decoding="async"></a>`
        : `<a class="thumb empty" href="${htmlEscape(href)}" aria-hidden="true" tabindex="-1">${htmlEscape(
            [...String(film.title || "?")][0] || "?",
          )}</a>`;
      return `<li class="card">
${thumb}
<div class="card-body">
<h2><a href="${htmlEscape(href)}">${htmlEscape(film.title)}</a></h2>
<p class="byline">by ${htmlEscape(film.author || "Anonymous")}</p>
<p class="meta">${htmlEscape(formatDuration(film.durationMs))}</p>
</div>
</li>`;
    })
    .join("\n");

  const body = films.length
    ? `<ul class="grid">\n${cards}\n</ul>`
    : `<p class="empty-state">No films in the gallery yet. Make one in the studio and choose to list it.</p>`;

  return page(
    "Gallery",
    `${masthead()}
<h1>Gallery</h1>
<p class="lede">Films made in Pegbar that their makers chose to list. Newest first.</p>
${body}`,
  );
}

/** A thanks page for a report sent from the player page's form. */
export function reportedPage(film) {
  return page(
    "Report sent",
    `${masthead()}
<h1>Thank you</h1>
<p>The report about “${htmlEscape(film.title)}” is with us. If it breaks the rules, it will
stop being listed.</p>
<p><a href="/f/${htmlEscape(film.slug)}">Back to the film</a></p>`,
  );
}

/** An error page for a person, not an API caller. */
export function errorPage(status, title, message) {
  return page(
    title,
    `${masthead()}
<h1>${htmlEscape(title)}</h1>
<p>${htmlEscape(message)}</p>
<p><a href="/gallery">See the gallery</a></p>`,
  );
}
