import assert from "node:assert/strict";
import { test } from "node:test";
import { T0, gif, makeWorld, mp4, partsFor, png, vtt } from "./world.mjs";

test("a GIF film plays through an img, not a video", async () => {
  const world = await makeWorld();
  const created = (await world.publish({ title: "A GIF film", author: "Ada" })).json;
  const page = await world.send(`/f/${created.slug}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /<img src="\/media\/films\/[^"]+\.gif"/);
  assert.equal(page.text.includes("<video"), false);
  assert.match(page.text, /A GIF film/);
  assert.match(page.text, /by Ada/);
});

test("an MP4 film plays through a video element with its poster and running time", async () => {
  const world = await makeWorld();
  const created = (
    await world.upload(
      partsFor({
        file: mp4,
        poster: png,
        meta: {
          title: "A video film",
          mime: "video/mp4",
          width: 1920,
          height: 1080,
          durationMs: 65_000,
          fps: 24,
        },
      }),
    )
  ).json;
  const page = await world.send(`/f/${created.slug}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /<video controls playsinline preload="metadata" poster="\/media\/posters\//);
  assert.match(page.text, /<source src="\/media\/films\/[^"]+\.mp4" type="video\/mp4">/);
  assert.match(page.text, /1:05/);
  assert.match(page.text, /1920 × 1080/);
  assert.match(page.text, /24 fps/);
});

test("captions are a default caption track on the video", async () => {
  const world = await makeWorld();
  const created = (
    await world.upload(
      partsFor({ file: mp4, captions: vtt, meta: { title: "Captioned", mime: "video/mp4" } }),
    )
  ).json;
  const page = await world.send(`/f/${created.slug}`);
  assert.match(
    page.text,
    /<track kind="captions" src="\/media\/captions\/[^"]+\.vtt" srclang="en" label="Captions" default>/,
  );
});

test("an image film with captions links the WebVTT file", async () => {
  const world = await makeWorld();
  const created = (await world.upload(partsFor({ captions: vtt, meta: { title: "Comic" } }))).json;
  const page = await world.send(`/f/${created.slug}`);
  assert.match(page.text, /<a href="\/media\/captions\/[^"]+\.vtt">Captions \(WebVTT\)<\/a>/);
  assert.equal(page.text.includes('<track kind="captions"'), false);
});

test("the player page offers a report link and a report form", async () => {
  const world = await makeWorld();
  const created = (await world.publish({ title: "Reportable" })).json;
  const page = await world.send(`/f/${created.slug}`);
  assert.match(page.text, /<a href="#report">Report this film<\/a>/);
  assert.match(page.text, new RegExp(`action="/api/films/${created.id}/report"`));
});

test("a hostile title and author are escaped everywhere", async () => {
  const world = await makeWorld();
  const title = `</title><script>alert("x")</script>`;
  const created = (
    await world.publish({
      title,
      author: `<img src=x onerror=alert(1)>`,
      listed: true,
    })
  ).json;

  for (const path of [`/f/${created.slug}`, "/gallery"]) {
    const response = await world.send(path);
    assert.equal(response.status, 200);
    assert.equal(/<script>alert/.test(response.text), false, `${path} ran the title`);
    assert.equal(response.text.includes(`<img src=x onerror=`), false, `${path} ran the author`);
  }
  const page = await world.send(`/f/${created.slug}`);
  assert.match(page.text, /&lt;script&gt;alert/);

  // JSON is not HTML: it keeps the text as data and the type stops a browser
  // rendering it as a document.
  const api = await world.send("/api/films");
  assert.match(api.headers.get("content-type"), /^application\/json/);
  assert.equal(api.json.films[0].title, title);
});

test("a play is counted once per player page, and HEAD does not count", async () => {
  const world = await makeWorld();
  const created = (await world.publish()).json;

  await world.send(`/f/${created.slug}`);
  let row = await world.row("SELECT plays FROM films WHERE id = ?", created.id);
  assert.equal(row.plays, 1);

  await world.send(`/f/${created.slug}`, { method: "HEAD" });
  row = await world.row("SELECT plays FROM films WHERE id = ?", created.id);
  assert.equal(row.plays, 1);

  await world.send(`/f/${created.slug}`);
  row = await world.row("SELECT plays FROM films WHERE id = ?", created.id);
  assert.equal(row.plays, 2);
});

test("the gallery is newest first and shows poster, title, author, duration and a link", async () => {
  const world = await makeWorld();
  world.setClock(T0);
  const older = (
    await world.upload(
      partsFor({
        poster: png,
        meta: { title: "Older film", author: "Ada", durationMs: 62_000, listed: true },
      }),
    )
  ).json;
  world.setClock(T0 + 60);
  const newer = (
    await world.publish({ title: "Newer film", author: "Grace", durationMs: 4_000, listed: true })
  ).json;

  const gallery = await world.send("/gallery");
  assert.equal(gallery.status, 200);
  assert.ok(gallery.text.indexOf("Newer film") < gallery.text.indexOf("Older film"));
  assert.match(gallery.text, new RegExp(`href="/f/${older.slug}"`));
  assert.match(gallery.text, new RegExp(`href="/f/${newer.slug}"`));
  assert.match(gallery.text, /by Grace/);
  assert.match(gallery.text, /1:02/);
  assert.match(gallery.text, /0:04/);
  assert.match(gallery.text, /<img src="\/media\/posters\//);
  assert.match(gallery.text, /loading="lazy"/);

  const api = await world.send("/api/films");
  assert.deepEqual(
    api.json.films.map((film) => film.title),
    ["Newer film", "Older film"],
  );
});

test("the root redirects to the gallery", async () => {
  const world = await makeWorld();
  const response = await world.send("/");
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/gallery");
});

test("an empty gallery says so and the API answers an empty list", async () => {
  const world = await makeWorld();
  const gallery = await world.send("/gallery");
  assert.equal(gallery.status, 200);
  assert.match(gallery.text, /No films in the gallery yet/);
  const api = await world.send("/api/films");
  assert.equal(api.status, 200);
  assert.equal(api.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(api.text, '{"films":[]}');
});

test("an unknown film is a 404 page", async () => {
  const world = await makeWorld();
  const response = await world.send("/f/nothing-here-12345678");
  assert.equal(response.status, 404);
  assert.match(response.text, /Not found/);
});

test("HEAD on media answers the headers and no body", async () => {
  const world = await makeWorld();
  const created = (await world.publish()).json;
  const row = await world.row("SELECT * FROM films WHERE id = ?", created.id);
  const head = await world.send(`/media/${row.film_key}`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.bytes.length, 0);
  assert.equal(head.headers.get("content-length"), String(gif.byteLength));
  assert.equal(head.headers.get("content-type"), "image/gif");
});
