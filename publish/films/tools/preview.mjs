#!/usr/bin/env node
/**
 * A local preview of the films pages: the real Worker code (`handle`) on a
 * node HTTP server, with the test world's in-memory D1 and R2 and the real
 * ./public directory as the assets binding. Nothing here deploys or reaches
 * production data; it only reads three posters and one film from the live
 * gallery, once, into tools/.cache/ (gitignored) so the pages have real
 * drawings in them.
 *
 *   node tools/preview.mjs [--port 8791]
 *
 * The pages link with absolute paths, so the server shows one "world" at a
 * time. GET /__world/<name> switches it, and starts that world afresh:
 *
 *   three   three films with posters; the first has captions (the default)
 *   thirty  thirty films: long titles, missing posters, missing bylines
 *   one     a single film
 *   empty   no films
 *
 * Every world also has /f/paper-boat (a captioned video), /f/long-title,
 * /f/comic (an image film with a captions link) and /f/unlisted. The manage
 * view of any film is its address plus #manage=preview-key.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { insertFilm } from "../src/db.js";
import { handle } from "../src/index.js";
import { sha256Hex } from "../src/util.js";
import { T0, newAssets, newD1, newR2 } from "../test/world.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const cache = join(here, ".cache");
const LIVE = "https://pegbar-films.adam-p-gibbons.workers.dev";
export const MANAGE_KEY = "preview-key";

const LIVE_FILES = {
  "boat.png": "/media/posters/film_MX4GU2rGSYg3ReQ1.png",
  "kite.png": "/media/posters/film_fk65fLQ28fOhmsMJ.png",
  "ball.png": "/media/posters/film_hNWeqdqS0mqQRAAd.png",
  "boat.mp4": "/media/films/film_MX4GU2rGSYg3ReQ1.mp4",
};

const CAPTIONS = `WEBVTT

00:00:00.000 --> 00:00:04.000
A paper boat sets out before the sun is up.

00:00:04.000 --> 00:00:10.000
The gulls follow it as far as the headland.
`;

async function liveFile(name) {
  const file = join(cache, name);
  if (!existsSync(file)) {
    mkdirSync(cache, { recursive: true });
    const response = await fetch(`${LIVE}${LIVE_FILES[name]}`);
    if (!response.ok) throw new Error(`could not fetch ${name} from the live gallery: ${response.status}`);
    writeFileSync(file, new Uint8Array(await response.arrayBuffer()));
  }
  return new Uint8Array(readFileSync(file));
}

const TITLES = [
  ["Paper boat", "Pegbar", 10_000],
  ["Kite", "Pegbar", 8_000],
  ["Bouncing ball", "Pegbar", 1_000],
  ["The very long afternoon in which nothing at all happened, and then it rained on the washing", "Ada Lovelace", 62_000],
  ["Walk cycle, take 4", "", 2_000],
  ["Flour sack", "Grace", 6_500],
  ["Pendulum", "M. Okafor", 4_000],
  ["Supercalifragilisticexpialidociousandthensomemorewithoutanyspaces", "anonymous_animator_with_a_long_handle_2026", 12_000],
  ["Candle", "Ines", 15_000],
  ["Morning commute", "Tomás Ó Súilleabháin", 31_000],
  ["Cat stretch", "Wren", 3_000],
  ["Title card for a film I have not made yet", "Ada", 5_000],
  ["Rain on a window", "", 44_000],
  ["Dandelion", "Pegbar", 9_000],
  ["Smear test", "Grace", 1_500],
  ["Two leaves", "Sol", 7_000],
  ["Lighthouse", "Ines", 20_000],
  ["Blink", "Wren", 500],
  ["Fox, running", "M. Okafor", 2_400],
  ["Tea", "Ada", 11_000],
  ["Overlap and follow-through", "Class 3B", 4_800],
  ["Wave", "Sol", 6_000],
  ["Moth", "", 13_000],
  ["Squash, stretch", "Grace", 2_000],
  ["Harbour at six", "Tomás Ó Súilleabháin", 3_725_000],
  ["Coin spin", "Wren", 3_300],
  ["Snow", "Ines", 27_000],
  ["Hand turn", "Ada", 4_200],
  ["Bird on a wire", "Sol", 8_800],
  ["End card", "Pegbar", 2_000],
];

async function buildWorld(name) {
  const db = newD1();
  const r2 = newR2();
  const manageHash = await sha256Hex(MANAGE_KEY);
  const posters = [await liveFile("boat.png"), await liveFile("kite.png"), await liveFile("ball.png")];
  const film = await liveFile("boat.mp4");

  let sequence = 0;
  async function add({ slug, title, author, durationMs, poster, listed, captions, image, size }) {
    const id = `film_preview${String(++sequence).padStart(3, "0")}`;
    const filmKey = image ? `films/${id}.png` : `films/${id}.mp4`;
    await r2.bucket.put(filmKey, image || film, {
      httpMetadata: { contentType: image ? "image/apng" : "video/mp4" },
    });
    let posterKey = null;
    if (poster) {
      posterKey = `posters/${id}.png`;
      await r2.bucket.put(posterKey, poster, { httpMetadata: { contentType: "image/png" } });
    }
    let captionsKey = null;
    if (captions) {
      captionsKey = `captions/${id}.vtt`;
      await r2.bucket.put(captionsKey, CAPTIONS, {
        httpMetadata: { contentType: "text/vtt; charset=utf-8" },
      });
    }
    const [width, height] = size || [1280, 720];
    await insertFilm(db, {
      id,
      slug,
      title,
      author,
      mime: image ? "image/apng" : "video/mp4",
      width,
      height,
      fps: 24,
      frames: Math.round((durationMs / 1000) * 24),
      durationMs,
      filmKey,
      posterKey,
      captionsKey,
      listed,
      // Newest first is the gallery's order, so the first film added is the newest.
      createdUnix: T0 - sequence * 60,
      manageHash,
    });
  }

  const listedCount = { empty: 0, one: 1, three: 3, thirty: 30 }[name];
  if (listedCount === undefined) throw new Error(`no such world: ${name}`);

  // The films every world can play, listed only when the world's wall has room.
  await add({
    slug: "paper-boat",
    title: TITLES[0][0],
    author: TITLES[0][1],
    durationMs: TITLES[0][2],
    poster: posters[0],
    captions: true,
    listed: listedCount >= 1,
  });
  for (let i = 1; i < listedCount; i++) {
    const [title, author, durationMs] = TITLES[i];
    // Every seventh sheet has no poster, to show the sketch that stands in.
    const poster = i % 7 === 4 ? null : posters[i % posters.length];
    await add({ slug: `film-${i + 1}`, title, author, durationMs, poster, listed: true });
  }
  await add({
    slug: "long-title",
    title: TITLES[3][0],
    author: "anonymous_animator_with_a_long_handle_2026",
    durationMs: 62_000,
    poster: posters[1],
    listed: false,
  });
  await add({
    slug: "comic",
    title: "Four panels",
    author: "",
    durationMs: 4_000,
    image: posters[1],
    captions: true,
    size: [640, 360],
    listed: false,
  });
  await add({
    slug: "unlisted",
    title: "Pencil test",
    author: "Ada",
    durationMs: 3_000,
    poster: posters[2],
    listed: false,
  });

  return { DB: db, BUCKET: r2.bucket };
}

/** Start the preview on `port`; resolves with the server and its origin. */
export async function startPreview({ port = 8791, world = "three" } = {}) {
  const assets = newAssets();
  const worlds = new Map();
  let current = world;
  const envFor = async (name) => {
    if (!worlds.has(name)) worlds.set(name, await buildWorld(name));
    return worlds.get(name);
  };
  await envFor(current);

  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url, `http://${incoming.headers.host}`);
      const pick = /^\/__world\/([a-z]+)$/.exec(url.pathname);
      if (pick) {
        // Switching always starts the world afresh, so a film unpublished in
        // one visit is back for the next.
        worlds.delete(pick[1]);
        await envFor(pick[1]);
        current = pick[1];
        outgoing.writeHead(200, { "content-type": "text/plain" }).end(`world: ${current}\n`);
        return;
      }
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const hasBody = incoming.method !== "GET" && incoming.method !== "HEAD";
      const request = new Request(url, {
        method: incoming.method,
        headers: incoming.headers,
        ...(hasBody ? { body: Buffer.concat(chunks) } : {}),
      });
      const env = {
        ...(await envFor(current)),
        ASSETS: assets,
        PUBLIC_ORIGIN: url.origin,
        ...(process.env.SITE_ORIGIN ? { SITE_ORIGIN: process.env.SITE_ORIGIN } : {}),
      };
      const response = await handle(request, env, {});
      const headers = {};
      response.headers.forEach((value, key) => {
        headers[key] = value;
      });
      outgoing.writeHead(response.status, headers);
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      outgoing.writeHead(500, { "content-type": "text/plain" }).end(String(error?.stack || error));
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf("--port");
  const port = at > 0 ? Number(process.argv[at + 1]) : 8791;
  const { origin } = await startPreview({ port });
  console.log(`films preview on ${origin}/gallery (pid ${process.pid})`);
  console.log(`switch worlds with ${origin}/__world/{three,thirty,one,empty}`);
}
