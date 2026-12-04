import assert from "node:assert/strict";
import { test } from "node:test";
import {
  T0,
  gif,
  makeWorld,
  mp4,
  multipart,
  partsFor,
  png,
  webm,
  webp,
} from "./world.mjs";

const MB = 1024 * 1024;
const SITE = "https://pegbar-site.adam-p-gibbons.workers.dev";

test("a film over 32 MB is 413", async () => {
  const world = await makeWorld();
  const big = new Uint8Array(32 * MB + 1);
  big.set(gif, 0);
  const response = await world.upload(partsFor({ file: big }), { ip: "198.51.100.1" });
  assert.equal(response.status, 413);
  assert.match(response.json.error, /32 MB/);
  assert.equal(world.r2.objects.size, 0);
});

test("a poster over 4 MB is 413", async () => {
  const world = await makeWorld();
  const big = new Uint8Array(4 * MB + 1);
  big.set(png, 0);
  const response = await world.upload(partsFor({ poster: big }), { ip: "198.51.100.2" });
  assert.equal(response.status, 413);
  assert.equal(world.r2.objects.size, 0);
});

test("captions over 256 KB are 413", async () => {
  const world = await makeWorld();
  const long = `WEBVTT\n\n${"x".repeat(256 * 1024)}`;
  const response = await world.upload(partsFor({ captions: long }), { ip: "198.51.100.3" });
  assert.equal(response.status, 413);
  assert.equal(world.r2.objects.size, 0);
});

test("a poster that is not a PNG is 415", async () => {
  const world = await makeWorld();
  const response = await world.upload(partsFor({ poster: gif }), { ip: "198.51.100.4" });
  assert.equal(response.status, 415);
  assert.match(response.json.error, /PNG/);
});

test("an unsupported meta type is 415", async () => {
  const world = await makeWorld();
  const response = await world.upload(partsFor({ meta: { mime: "image/png" } }), {
    ip: "198.51.100.5",
  });
  assert.equal(response.status, 415);
});

test("the bytes decide the type, not the declared mime", async () => {
  const world = await makeWorld();
  const response = await world.upload(partsFor({ meta: { mime: "image/webp" } }), {
    ip: "198.51.100.6",
  });
  assert.equal(response.status, 415);
  assert.match(response.json.error, /image\/webp/);
});

test("every supported type uploads and keeps its own type and extension", async () => {
  const world = await makeWorld();
  const cases = [
    { file: mp4, mime: "video/mp4", extension: "mp4" },
    { file: webm, mime: "video/webm", extension: "webm" },
    { file: gif, mime: "image/gif", extension: "gif" },
    { file: webp, mime: "image/webp", extension: "webp" },
    { file: png, mime: "image/apng", extension: "png" },
  ];
  let ip = 10;
  for (const item of cases) {
    const response = await world.upload(partsFor({ file: item.file, meta: { mime: item.mime } }), {
      ip: `198.51.100.${ip++}`,
    });
    assert.equal(response.status, 201, `${item.mime}: ${response.text}`);
    const row = await world.row("SELECT * FROM films WHERE id = ?", response.json.id);
    assert.equal(row.mime, item.mime);
    assert.match(row.film_key, new RegExp(`\\.${item.extension}$`));
  }
  assert.equal(world.r2.objects.size, cases.length);
});

test("bad meta is 400", async () => {
  const world = await makeWorld();
  const malformed = await world.upload(partsFor({ meta: "{not json" }), { ip: "198.51.100.20" });
  assert.equal(malformed.status, 400);

  const untitled = await world.upload(partsFor({ meta: { title: "  " } }), { ip: "198.51.100.21" });
  assert.equal(untitled.status, 400);
  assert.match(untitled.json.error, /title/);

  const width = await world.upload(partsFor({ meta: { width: -4 } }), { ip: "198.51.100.22" });
  assert.equal(width.status, 400);

  const frames = await world.upload(partsFor({ meta: { frames: 1.5 } }), { ip: "198.51.100.23" });
  assert.equal(frames.status, 400);

  const rapid = await world.upload(partsFor({ meta: { fps: 900 } }), { ip: "198.51.100.24" });
  assert.equal(rapid.status, 400);

  assert.equal(world.r2.objects.size, 0);
});

test("an upload without a file part is 400", async () => {
  const world = await makeWorld();
  const form = multipart([{ name: "meta", value: JSON.stringify({ title: "No file" }) }]);
  const response = await world.send("/api/films", {
    method: "POST",
    body: form.body,
    headers: { "content-type": form.contentType },
  });
  assert.equal(response.status, 400);
});

test("the thirty-first upload in an hour from one address is 429", async () => {
  const world = await makeWorld({ clock: T0 });
  for (let i = 0; i < 30; i++) {
    const response = await world.publish({ title: `Film ${i}` }, { ip: "192.0.2.10" });
    assert.equal(response.status, 201, `upload ${i + 1}: ${response.text}`);
  }
  const limited = await world.publish({ title: "Film 31" }, { ip: "192.0.2.10" });
  assert.equal(limited.status, 429);
  assert.match(limited.headers.get("retry-after"), /^\d+$/);
  assert.equal(world.r2.objects.size, 30);

  // Another address is untouched.
  const other = await world.publish({ title: "Elsewhere" }, { ip: "192.0.2.11" });
  assert.equal(other.status, 201);

  // The window resets an hour later.
  world.advance(3600);
  const after = await world.publish({ title: "An hour later" }, { ip: "192.0.2.10" });
  assert.equal(after.status, 201);
});

test("guessing manage keys is rate limited like uploading", async () => {
  const world = await makeWorld();
  const created = (await world.publish({}, { ip: "192.0.2.20" })).json;
  for (let i = 0; i < 10; i++) {
    const attempt = await world.send(`/api/films/${created.id}/unpublish`, {
      method: "POST",
      headers: { "x-pegbar-manage": `guess-${i}` },
      ip: "192.0.2.21",
    });
    assert.equal(attempt.status, 403, `attempt ${i + 1}`);
  }
  const limited = await world.send(`/api/films/${created.id}/unpublish`, {
    method: "POST",
    headers: { "x-pegbar-manage": "guess-11" },
    ip: "192.0.2.21",
  });
  assert.equal(limited.status, 429);

  // The real key from another address still works.
  const key = created.manageUrl.split("#manage=")[1];
  const unpublished = await world.send(`/api/films/${created.id}/unpublish`, {
    method: "POST",
    headers: { "x-pegbar-manage": key },
    ip: "192.0.2.22",
  });
  assert.equal(unpublished.status, 200);
});

test("CORS allows the site and local development, and preflights the manage header", async () => {
  const world = await makeWorld();

  const preflight = await world.send("/api/films/film_x/unpublish", {
    method: "OPTIONS",
    headers: {
      origin: SITE,
      "access-control-request-method": "POST",
      "access-control-request-headers": "x-pegbar-manage",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), SITE);
  assert.match(preflight.headers.get("access-control-allow-headers"), /x-pegbar-manage/);
  assert.match(preflight.headers.get("access-control-allow-methods"), /POST/);

  for (const origin of ["http://localhost:5173", "http://127.0.0.1:4173"]) {
    const local = await world.send("/api/films", { headers: { origin } });
    assert.equal(local.status, 200);
    assert.equal(local.headers.get("access-control-allow-origin"), origin);
  }

  const hostile = await world.send("/api/films", {
    headers: { origin: "https://evil.example" },
  });
  assert.equal(hostile.status, 200);
  assert.equal(hostile.headers.get("access-control-allow-origin"), null);
  assert.equal(hostile.headers.get("vary"), "origin");
});

test("methods are refused with an allow header", async () => {
  const world = await makeWorld();
  const created = (await world.publish()).json;
  const publish = await world.send(`/api/films/${created.id}/unpublish`);
  assert.equal(publish.status, 405);
  assert.equal(publish.headers.get("allow"), "POST");

  const deleteFilm = await world.send(`/api/films/${created.id}`, { method: "DELETE" });
  assert.equal(deleteFilm.status, 405);
  assert.equal(deleteFilm.headers.get("allow"), "GET, HEAD");
});
