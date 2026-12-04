// The pages wear the product site's identity: its fonts, served from this
// origin, its icon, and a head that describes the page to a person, a search
// engine and a link preview. These tests hold the parts a restyle could drop.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { FONT_FILES, STYLE } from "../src/styles.js";
import { makeWorld, mp4, partsFor, png } from "./world.mjs";

const SITE = "https://pegbar-site.adam-p-gibbons.workers.dev";
const publicFile = (path) => readFileSync(new URL(`../public${path}`, import.meta.url));
const metaOf = (html, key) => {
  const match = new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)">`).exec(html);
  return match ? match[1] : null;
};

test("every font the stylesheet names is served, immutable, from this origin", async () => {
  const world = await makeWorld();
  assert.equal(FONT_FILES.length, 4);
  for (const font of FONT_FILES) {
    assert.ok(STYLE.includes(`url("/fonts/${font.file}")`), `${font.file} is not in the stylesheet`);
    const response = await world.send(`/fonts/${font.file}`);
    assert.equal(response.status, 200, font.file);
    assert.equal(response.headers.get("content-type"), "font/woff2");
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(new TextDecoder().decode(response.bytes.slice(0, 4)), "wOF2");
    assert.deepEqual(Buffer.from(response.bytes), publicFile(`/fonts/${font.file}`));
  }
  // The stylesheet loads nothing from anywhere else.
  const urls = [...STYLE.matchAll(/url\(([^)]+)\)/g)].map((match) => match[1]);
  assert.equal(urls.length, FONT_FILES.length);
  assert.ok(urls.every((url) => url.startsWith('"/fonts/')));
});

test("the fonts ship with their licences, and nothing else in public/ is published", async () => {
  const world = await makeWorld();
  for (const name of ["FAMILJEN-GROTESK-LICENSE.txt", "COURIER-PRIME-LICENSE.txt"]) {
    const response = await world.send(`/fonts/${name}`);
    assert.equal(response.status, 200, name);
    assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.match(response.text, /SIL OPEN FONT LICENSE/i);
  }
  // Every file in public/fonts is one the Worker lists, so none is dead weight.
  const shipped = readdirSync(new URL("../public/fonts/", import.meta.url)).sort();
  const listed = [
    ...FONT_FILES.map((font) => font.file),
    "FAMILJEN-GROTESK-LICENSE.txt",
    "COURIER-PRIME-LICENSE.txt",
  ].sort();
  assert.deepEqual(shipped, listed);

  // A path that is not on the list is never looked up in the assets binding.
  const before = world.assets.requests.length;
  for (const path of ["/fonts/nope.woff2", "/fonts/%2e%2e%2ffavicon.svg", "/fonts/", "/fonts"]) {
    const response = await world.send(path);
    assert.equal(response.status, 404, path);
  }
  assert.equal(world.assets.requests.length, before);
});

test("a font answers HEAD with no body, 304 to a matching etag, and refuses POST", async () => {
  const world = await makeWorld();
  const path = `/fonts/${FONT_FILES[0].file}`;
  const full = await world.send(path);
  const head = await world.send(path, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.bytes.length, 0);
  assert.equal(head.headers.get("content-type"), "font/woff2");

  const etag = full.headers.get("etag");
  assert.ok(etag);
  const cached = await world.send(path, { headers: { "if-none-match": etag } });
  assert.equal(cached.status, 304);
  assert.equal(cached.bytes.length, 0);

  const post = await world.send(path, { method: "POST", body: "x" });
  assert.equal(post.status, 405);
});

test("a font is a plain 404 when the assets binding is missing", async () => {
  const world = await makeWorld({ env: { ASSETS: undefined } });
  const response = await world.send(`/fonts/${FONT_FILES[0].file}`);
  assert.equal(response.status, 404);
  assert.match(response.headers.get("content-type"), /^text\/plain/);
});

test("the favicon is the site's, at both addresses, and every page names it", async () => {
  const world = await makeWorld();
  for (const path of ["/favicon.svg", "/favicon.ico"]) {
    const response = await world.send(path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("content-type"), "image/svg+xml");
    assert.equal(response.headers.get("cache-control"), "public, max-age=86400");
    assert.deepEqual(Buffer.from(response.bytes), publicFile("/favicon.svg"));
  }
  const created = (await world.publish({ title: "Icon" })).json;
  for (const path of ["/gallery", `/f/${created.slug}`, "/f/nothing-here-12345678"]) {
    const page = await world.send(path);
    assert.match(page.text, /<link rel="icon" href="\/favicon\.svg" type="image\/svg\+xml">/, path);
  }
});

test("the policy lets the pages load their own fonts and nobody else's", async () => {
  const world = await makeWorld();
  const policy = (await world.send("/gallery")).headers.get("content-security-policy");
  assert.match(policy, /(^|; )font-src 'self'(;|$)/);
  assert.match(policy, /^default-src 'none';/);
  assert.equal(/https?:|\*|data:/.test(policy), false);
});

test("a film's page describes itself: title, description, canonical and Open Graph", async () => {
  const world = await makeWorld();
  const created = (
    await world.upload(
      partsFor({
        file: mp4,
        poster: png,
        meta: {
          title: "Paper boat",
          author: "Ada",
          mime: "video/mp4",
          width: 1280,
          height: 720,
          durationMs: 10_000,
          listed: true,
        },
      }),
    )
  ).json;
  const row = await world.row("SELECT * FROM films WHERE id = ?", created.id);
  const page = (await world.send(`/f/${created.slug}`)).text;
  const url = `https://pegbar.test/f/${created.slug}`;

  assert.match(page, /<title>Paper boat · Pegbar<\/title>/);
  assert.equal(
    metaOf(page, "description"),
    "Paper boat by Ada. Running time 0:10. Made in Pegbar, a hand-drawn animation studio for the browser.",
  );
  assert.ok(page.includes(`<link rel="canonical" href="${url}">`));
  assert.equal(metaOf(page, "og:site_name"), "Pegbar");
  assert.equal(metaOf(page, "og:title"), "Paper boat");
  assert.equal(metaOf(page, "og:description"), metaOf(page, "description"));
  assert.equal(metaOf(page, "og:url"), url);
  assert.equal(metaOf(page, "og:type"), "video.other");
  assert.equal(metaOf(page, "og:image"), `https://pegbar.test/media/${row.poster_key}`);
  assert.equal(metaOf(page, "og:image:alt"), "A frame from Paper boat.");
  assert.equal(metaOf(page, "og:video"), `https://pegbar.test/media/${row.film_key}`);
  assert.equal(metaOf(page, "og:video:type"), "video/mp4");
  assert.equal(metaOf(page, "og:video:width"), "1280");
  assert.equal(metaOf(page, "og:video:height"), "720");
  assert.equal(metaOf(page, "twitter:card"), "summary_large_image");
  assert.equal(metaOf(page, "twitter:image"), metaOf(page, "og:image"));
  // A listed film may be indexed.
  assert.equal(metaOf(page, "robots"), null);
});

test("an image film's preview picture is the film; with no still it is the site's card", async () => {
  const world = await makeWorld();
  const image = (await world.publish({ title: "A GIF film" })).json;
  const imageRow = await world.row("SELECT * FROM films WHERE id = ?", image.id);
  const imagePage = (await world.send(`/f/${image.slug}`)).text;
  assert.equal(metaOf(imagePage, "og:image"), `https://pegbar.test/media/${imageRow.film_key}`);
  assert.equal(metaOf(imagePage, "og:type"), "website");
  assert.equal(metaOf(imagePage, "og:video"), null);

  const video = (
    await world.upload(partsFor({ file: mp4, meta: { title: "No poster", mime: "video/mp4" } }))
  ).json;
  const videoPage = (await world.send(`/f/${video.slug}`)).text;
  assert.equal(metaOf(videoPage, "og:image"), `${SITE}/og.png`);
  assert.equal(metaOf(videoPage, "og:image:width"), "1200");
});

test("an unlisted film, an error and the report thanks are kept out of search indexes", async () => {
  const world = await makeWorld();
  const unlisted = (await world.publish({ title: "Private-ish", listed: false })).json;
  const page = (await world.send(`/f/${unlisted.slug}`)).text;
  assert.equal(metaOf(page, "robots"), "noindex");
  // It still has its own address for the people who hold the link.
  assert.ok(page.includes(`<link rel="canonical" href="https://pegbar.test/f/${unlisted.slug}">`));

  const missing = (await world.send("/f/nothing-here-12345678")).text;
  assert.equal(metaOf(missing, "robots"), "noindex");
  assert.equal(missing.includes('rel="canonical"'), false);
  assert.equal(metaOf(missing, "description"), "That film is not here. It may have been unpublished.");

  const thanks = await world.send(`/api/films/${unlisted.id}/report`, {
    method: "POST",
    body: "reason=It+is+not+theirs",
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });
  assert.equal(thanks.status, 202);
  assert.equal(metaOf(thanks.text, "robots"), "noindex");
});

test("the gallery describes itself and previews with its newest poster", async () => {
  const world = await makeWorld();
  const empty = (await world.send("/gallery")).text;
  assert.match(empty, /<title>Gallery of hand-drawn films · Pegbar<\/title>/);
  assert.ok(empty.includes('<link rel="canonical" href="https://pegbar.test/gallery">'));
  assert.equal(metaOf(empty, "og:url"), "https://pegbar.test/gallery");
  assert.equal(metaOf(empty, "og:image"), `${SITE}/og.png`);
  assert.equal(metaOf(empty, "robots"), null);
  assert.match(metaOf(empty, "description"), /^Hand-drawn films made in Pegbar/);

  const created = (
    await world.upload(partsFor({ poster: png, meta: { title: "With a poster", listed: true } }))
  ).json;
  const row = await world.row("SELECT * FROM films WHERE id = ?", created.id);
  const gallery = (await world.send("/gallery")).text;
  assert.equal(metaOf(gallery, "og:image"), `https://pegbar.test/media/${row.poster_key}`);
  assert.match(gallery, /<a href="\/gallery" aria-current="page">Gallery<\/a>/);
});

test("the gallery numbers its sheets, counts them, and stands in for a missing poster", async () => {
  const world = await makeWorld();
  world.setClock(1_795_000_000);
  await world.publish({ title: "First up", listed: true });
  let gallery = (await world.send("/gallery")).text;
  assert.match(gallery, /<p class="wall__count">1 film<\/p>/);
  assert.match(gallery, /<span>No\. 01<\/span><b>0:02<\/b>/);
  // No poster: a drawn sketch, and still exactly one link a keyboard reaches.
  assert.match(gallery, /<a class="pin__frame" href="\/f\/[^"]+" aria-hidden="true" tabindex="-1"><svg /);

  world.setClock(1_795_000_060);
  await world.upload(partsFor({ poster: png, meta: { title: "Second up", listed: true } }));
  gallery = (await world.send("/gallery")).text;
  assert.match(gallery, /<p class="wall__count">2 films<\/p>/);
  assert.match(gallery, /<span>No\. 02<\/span>/);
  assert.equal(gallery.includes("No films in the gallery yet"), false);
});

test("every page links back to the studio, and SITE_ORIGIN moves the links", async () => {
  const world = await makeWorld();
  const created = (await world.publish({ title: "Linked", listed: true })).json;
  for (const path of ["/gallery", `/f/${created.slug}`, "/f/nothing-here-12345678"]) {
    const page = (await world.send(path)).text;
    assert.ok(page.includes(`<a class="buy buy--small" href="${SITE}/app/">Make your own</a>`), path);
    assert.ok(page.includes(`<a class="brand" href="${SITE}/">`), path);
    assert.ok(
      page.includes("Pegbar is made by ALGD LTD, company number NI744090, United Kingdom."),
      path,
    );
  }
  const player = (await world.send(`/f/${created.slug}`)).text;
  assert.match(
    player,
    new RegExp(`<a class="made" href="${SITE}/app/">.*Made with Pegbar — draw your own</span></a>`),
  );
  assert.match(player, /<a class="link-arrow" href="\/gallery">See the gallery<\/a>/);

  const moved = await makeWorld({ env: { SITE_ORIGIN: "https://pegbar.app/" } });
  const gallery = (await moved.send("/gallery")).text;
  assert.ok(gallery.includes('<a class="buy buy--small" href="https://pegbar.app/app/">Make your own</a>'));
  assert.equal(gallery.includes(SITE), false);

  // A value that is not an https origin is ignored, never written into a link.
  for (const bad of ["javascript:alert(1)", "http://evil.example", "not a url"]) {
    const odd = await makeWorld({ env: { SITE_ORIGIN: bad } });
    const page = (await odd.send("/gallery")).text;
    assert.ok(page.includes(`href="${SITE}/app/"`), bad);
    assert.equal(page.includes("javascript:"), false);
    assert.equal(page.includes("evil.example"), false);
  }
});

test("SITE_ORIGIN moves links only: it does not widen who may call the API", async () => {
  const world = await makeWorld({ env: { SITE_ORIGIN: "https://pegbar.app" } });
  const allowed = await world.send("/api/films", { headers: { origin: SITE } });
  assert.equal(allowed.headers.get("access-control-allow-origin"), SITE);
  const other = await world.send("/api/films", { headers: { origin: "https://pegbar.app" } });
  assert.equal(other.headers.get("access-control-allow-origin"), null);
});

test("a hostile title cannot break out of the head's attributes", async () => {
  const world = await makeWorld();
  const title = `"><meta http-equiv="refresh" content="0;url=https://evil.example">`;
  const created = (await world.publish({ title, author: `"onload="x`, listed: true })).json;
  for (const path of [`/f/${created.slug}`, "/gallery"]) {
    const page = (await world.send(path)).text;
    assert.equal(page.includes('<meta http-equiv="refresh"'), false, path);
    assert.equal(page.includes('"onload="x'), false, path);
  }
  const page = (await world.send(`/f/${created.slug}`)).text;
  assert.match(metaOf(page, "og:title"), /^&quot;&gt;&lt;meta http-equiv=/);
});

test("the film's proportions reach the stage, as numbers and nothing else", async () => {
  const world = await makeWorld();
  const sized = (
    await world.upload(
      partsFor({ file: mp4, meta: { title: "Sized", mime: "video/mp4", width: 1080, height: 1920 } }),
    )
  ).json;
  const page = (await world.send(`/f/${sized.slug}`)).text;
  assert.match(page, /<div class="stage" style="--w:1080;--h:1920"><video /);

  const unsized = (
    await world.upload(
      partsFor({ file: mp4, meta: { title: "Unsized", mime: "video/mp4", width: 0, height: 0 } }),
    )
  ).json;
  const plain = (await world.send(`/f/${unsized.slug}`)).text;
  assert.match(plain, /<div class="stage"><video /);
});

test("the stylesheet keeps the house rules: the site's tokens and no measure caps", () => {
  for (const token of ["--paper: #f4efe4", "--ink: #1d1a16", "--accent: #9f2f22", "--table: #cfe2d6"]) {
    assert.ok(STYLE.includes(token), token);
  }
  assert.match(STYLE, /--sans: "Familjen Grotesk", "Helvetica Neue", Arial, sans-serif;/);
  assert.match(STYLE, /--mono: "Courier Prime", "Courier New", monospace;/);
  // Text uses its container; no paragraph width is capped in ch.
  assert.equal(/max-width:[^;]*\dch/.test(STYLE), false);
});
