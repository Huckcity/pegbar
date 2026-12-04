import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { makeWorld, mp4, multipart, partsFor, png, vtt } from "./world.mjs";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const manageKeyOf = (manageUrl) => String(manageUrl).split("#manage=")[1];

test("an upload answers 201 with a share link, a manage link and the gallery link", async () => {
  const world = await makeWorld();
  const response = await world.publish({ listed: true });
  assert.equal(response.status, 201);
  const body = response.json;
  assert.match(body.id, /^film_[A-Za-z0-9_-]{16}$/);
  assert.match(body.slug, /^a-small-film-[a-z0-9]{8}$/);
  assert.equal(body.url, `https://pegbar.test/f/${body.slug}`);
  assert.equal(body.galleryUrl, "https://pegbar.test/gallery");
  assert.equal(body.manageUrl, `${body.url}#manage=${manageKeyOf(body.manageUrl)}`);
  assert.ok(manageKeyOf(body.manageUrl).length >= 40);

  const row = await world.row("SELECT * FROM films WHERE id = ?", body.id);
  assert.equal(row.slug, body.slug);
  assert.equal(row.title, "A small film");
  assert.equal(row.listed, 1);
  assert.equal(row.plays, 0);
  // The key itself is never stored, only its SHA-256 hash.
  assert.equal(row.manage_hash, sha256(manageKeyOf(body.manageUrl)));
  assert.notEqual(row.manage_hash, manageKeyOf(body.manageUrl));

  assert.ok(world.r2.objects.has(row.film_key), "the film bytes are in R2");
  assert.equal(
    new TextDecoder().decode(world.r2.objects.get(row.film_key).bytes.slice(0, 6)),
    "GIF89a",
  );
});

test("the film opens at its url and lists through the API", async () => {
  const world = await makeWorld();
  const created = (await world.publish()).json;
  const page = await world.send(`/f/${created.slug}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /A small film/);

  const one = await world.send(`/api/films/${created.id}`);
  assert.equal(one.status, 200);
  assert.equal(one.json.film.id, created.id);
  assert.equal(one.json.film.posterUrl, null);
  assert.equal(one.json.film.url, created.url);

  const missing = await world.send("/api/films/film_nope");
  assert.equal(missing.status, 404);
});

test("a wrong manage key is 403 and the right one unpublishes", async () => {
  const world = await makeWorld();
  const created = (await world.publish()).json;
  const key = manageKeyOf(created.manageUrl);

  const missing = await world.send(`/api/films/${created.id}/unpublish`, { method: "POST" });
  assert.equal(missing.status, 403);

  const wrong = await world.send(`/api/films/${created.id}/unpublish`, {
    method: "POST",
    headers: { "x-pegbar-manage": `${key}x` },
  });
  assert.equal(wrong.status, 403);
  assert.equal((await world.row("SELECT id FROM films WHERE id = ?", created.id)).id, created.id);

  const right = await world.send(`/api/films/${created.id}/unpublish`, {
    method: "POST",
    headers: { "x-pegbar-manage": key },
  });
  assert.equal(right.status, 200);
  assert.deepEqual(right.json, { ok: true });
  assert.equal(await world.row("SELECT id FROM films WHERE id = ?", created.id), null);
});

test("unpublishing deletes the film, poster and captions bytes and the row", async () => {
  const world = await makeWorld();
  const form = multipart(
    partsFor({ poster: png, captions: vtt, meta: { title: "With everything", listed: true } }),
  );
  const response = await world.send("/api/films", {
    method: "POST",
    body: form.body,
    headers: { "content-type": form.contentType },
  });
  assert.equal(response.status, 201, response.text);
  const body = response.json;

  const row = await world.row("SELECT * FROM films WHERE id = ?", body.id);
  assert.ok(row.poster_key);
  assert.ok(row.captions_key);
  assert.equal(world.r2.objects.size, 3);

  const deleted = await world.send(`/api/films/${body.id}/unpublish`, {
    method: "POST",
    headers: { "x-pegbar-manage": manageKeyOf(body.manageUrl) },
  });
  assert.equal(deleted.status, 200);
  assert.equal(world.r2.objects.size, 0, "the film, poster and captions are gone from R2");
  assert.equal(await world.row("SELECT id FROM films WHERE id = ?", body.id), null);

  assert.equal((await world.send(`/f/${body.slug}`)).status, 404);
  assert.equal((await world.send(`/api/films/${body.id}`)).status, 404);
  assert.equal((await world.send(`/gallery`)).text.includes("With everything"), false);

  const again = await world.send(`/api/films/${body.id}/unpublish`, {
    method: "POST",
    headers: { "x-pegbar-manage": manageKeyOf(body.manageUrl) },
  });
  assert.equal(again.status, 404);
});

test("the gallery and the API list only films that asked to be listed", async () => {
  const world = await makeWorld();
  const listed = (await world.publish({ title: "Listed film", listed: true })).json;
  const unlisted = (await world.publish({ title: "Private film", listed: false })).json;

  const api = await world.send("/api/films");
  assert.equal(api.status, 200);
  assert.deepEqual(
    api.json.films.map((film) => film.id),
    [listed.id],
  );

  const gallery = await world.send("/gallery");
  assert.match(gallery.text, /Listed film/);
  assert.equal(gallery.text.includes("Private film"), false);

  // The unlisted film is still reachable by its own share link.
  assert.equal((await world.send(`/f/${unlisted.slug}`)).status, 200);
});

test("uploaded captions reach the player page and are served as WebVTT", async () => {
  const world = await makeWorld();
  const form = multipart(
    partsFor({ file: mp4, captions: vtt, meta: { title: "Captioned film", mime: "video/mp4" } }),
  );
  const created = (
    await world.send("/api/films", {
      method: "POST",
      body: form.body,
      headers: { "content-type": form.contentType },
    })
  ).json;

  const player = await world.send(`/f/${created.slug}`);
  assert.equal(player.status, 200);
  assert.match(player.text, /<track kind="captions"/);
  const source = player.text.match(/<track kind="captions" src="([^"]+)"/);
  assert.ok(source, "the track has a source");
  assert.match(source[1], /^\/media\/captions\/film_[A-Za-z0-9_-]+\.vtt$/);

  const captions = await world.send(source[1]);
  assert.equal(captions.status, 200);
  assert.equal(captions.headers.get("content-type"), "text/vtt; charset=utf-8");
  assert.equal(captions.text, vtt);
});

test("a report is stored and answered 202", async () => {
  const world = await makeWorld();
  const created = (await world.publish()).json;

  const response = await world.send(`/api/films/${created.id}/report`, {
    method: "POST",
    body: { reason: "It is not what the title says." },
  });
  assert.equal(response.status, 202);
  assert.deepEqual(response.json, { ok: true });

  const reports = await world.rows("SELECT * FROM reports WHERE film_id = ?", created.id);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].reason, "It is not what the title says.");

  const short = await world.send(`/api/films/${created.id}/report`, {
    method: "POST",
    body: { reason: "" },
  });
  assert.equal(short.status, 400);

  const missing = await world.send(`/api/films/film_nope/report`, {
    method: "POST",
    body: { reason: "nothing there" },
  });
  assert.equal(missing.status, 404);
});

test("the player page's report form posts and answers a page", async () => {
  const world = await makeWorld();
  const created = (await world.publish()).json;
  const form = await world.send(`/api/films/${created.id}/report`, {
    method: "POST",
    body: "reason=It+has+a+watermark",
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });
  assert.equal(form.status, 202);
  assert.match(form.text, /Thank you/);
  assert.match(form.text, new RegExp(`/f/${created.slug}`));
  assert.equal((await world.rows("SELECT * FROM reports WHERE film_id = ?", created.id)).length, 1);
});

test("media is served immutable with its type, and supports a byte range", async () => {
  const world = await makeWorld();
  const form = multipart(partsFor({ poster: png, meta: { title: "Poster film" } }));
  const created = (
    await world.send("/api/films", {
      method: "POST",
      body: form.body,
      headers: { "content-type": form.contentType },
    })
  ).json;
  const row = await world.row("SELECT * FROM films WHERE id = ?", created.id);

  const poster = await world.send(`/media/${row.poster_key}`);
  assert.equal(poster.status, 200);
  assert.equal(poster.headers.get("content-type"), "image/png");
  assert.match(poster.headers.get("cache-control"), /immutable/);
  assert.deepEqual(poster.bytes, png);

  const partial = await world.send(`/media/${row.poster_key}`, { headers: { range: "bytes=0-9" } });
  assert.equal(partial.status, 206);
  assert.equal(partial.bytes.length, 10);
  assert.equal(
    partial.headers.get("content-range"),
    `bytes 0-9/${png.byteLength}`,
  );
  assert.deepEqual(partial.bytes, png.slice(0, 10));

  const beyond = await world.send(`/media/${row.poster_key}`, {
    headers: { range: `bytes=${png.byteLength + 10}-` },
  });
  assert.equal(beyond.status, 416);

  const film = await world.send(`/media/${row.film_key}`);
  assert.equal(film.status, 200);
  assert.equal(film.headers.get("content-type"), "image/gif");

  assert.equal((await world.send("/media/nope/nothing.png")).status, 404);
});
