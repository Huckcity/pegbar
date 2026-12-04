#!/usr/bin/env node
/**
 * Seed the gallery with films made in Pegbar.
 *
 * Every piece unpublishes what it makes, so the gallery is empty when a release's journeys
 * finish, and an empty gallery linked from the product page is worse than none. This publishes
 * the library's sample films, every one `library/manifest.json` lists, and writes their manage
 * links to `publish/.sandbox/gallery-seeds.json` (gitignored, mode 0600) so they can be taken
 * down later.
 *
 *   PEGBAR_URL=https://<the deployed origin>/app/ node journeys/seed-gallery.mjs
 *
 * It is safe to run again: a film the gallery already lists, and whose key this file already
 * holds, is left alone. Each key is recorded with the library file it was published from, the
 * poster frame, and a mark of what was published (the file's contents and how the studio lays a
 * published film out). A film whose file has been redrawn, or whose look has changed, is taken
 * down and published again, so the gallery never shows an older version of a library film. A key
 * recorded for a file that is no longer seeded (the journey rig's own bouncing ball was, before
 * the library had one) is used to take that film down first, so the gallery never shows the old
 * film beside the new one under the same title. Nothing here makes sound: the browser is muted
 * and the films are published without a take.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { serve } from "./lib/server.mjs";
import { Harness } from "./lib/harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const external = process.env.PEGBAR_URL;
const seedsPath = join(root, "publish", ".sandbox", "gallery-seeds.json");
const manifest = JSON.parse(await readFile(join(root, "library", "manifest.json"), "utf8"));

// Every film the library ships, in the manifest's order. `source` is what a key is recorded
// against, so a later run can tell which file a published film came from.
const FILMS = (manifest.films ?? []).map((entry) => ({
  file: join(root, "library", entry.path),
  title: entry.name,
  source: `library/${entry.path}`,
}));

// The poster is the frame on the light table when Publish is pressed. A film whose first frame
// does not show its subject (the ball has not entered the room yet, the beam points out of the
// picture, the geese have not arrived) is published from a later one. Frames count from zero; a
// film not named here is published from its first frame.
const POSTER_FRAMES = {
  "library/films/bouncing-ball.pegbar": 40,
  "library/films/lighthouse.pegbar": 35,
  "library/films/evening-hills.pegbar": 124,
};
const posterFrame = (source) => POSTER_FRAMES[source] ?? 0;

// How the studio lays a published film out. Change it when a release changes what a published
// film looks like without the library file changing, and every film is published again.
const LOOK = "on-paper";

/** What a film published now would be made from: the library file's contents, and the look. */
async function madeFrom(film) {
  const digest = createHash("sha256").update(await readFile(film.file)).digest("hex");
  return `${digest.slice(0, 16)}:${LOOK}`;
}

// Keys written before sources were recorded. Two of those films were the library's and are the
// same files today; the third was the journey rig's ball, which is no longer seeded.
const EARLIER_SOURCES = {
  "Paper boat": "library/films/paper-boat.pegbar",
  Kite: "library/films/kite.pegbar",
  "Bouncing ball": "journeys/out/ball/ball.pegbar",
};

const value = (page, testId) => page.getByTestId(testId).inputValue();

async function saveSeeds(seeds) {
  await mkdir(dirname(seedsPath), { recursive: true });
  await writeFile(seedsPath, `${JSON.stringify({ seededAt: new Date().toISOString(), seeds }, null, 2)}\n`, {
    mode: 0o600,
  });
}

/** Take a film down through its manage page, the way a person holding the link would. */
async function takeDown(browser, seed) {
  const context = await browser.newContext({ viewport: { width: 380, height: 800 } });
  try {
    const page = await context.newPage();
    await page.goto(seed.manage, { waitUntil: "load" });
    await page.getByTestId("manage-unpublish").click();
    // The result line says "Taking the film down…" while the request is in flight, so wait for
    // it to settle.
    await page.waitForFunction(
      () =>
        /taken down|no longer|unpublished|not right|gone/i.test(
          document.querySelector('[data-testid="manage-result"]')?.textContent ?? "",
        ),
      null,
      { timeout: 30_000 },
    );
    const outcome = ((await page.getByTestId("manage-result").textContent()) ?? "").trim();
    // "No longer" and "gone" mean someone already took it down, which is the state wanted.
    if (!/taken down|no longer|unpublished|gone/i.test(outcome)) {
      throw new Error(`could not take down ${seed.title} (${seed.url}): ${outcome}`);
    }
  } finally {
    await context.close();
  }
}

async function main() {
  const server = external
    ? { url: external.endsWith("/") ? external : `${external}/`, close: async () => {} }
    : await serve(join(root, "app", "dist"));
  // H.264 is needed for the MP4 the player page plays, and Playwright's Chromium has no encoder.
  const browser = await chromium.launch({ headless: true, channel: "chrome", args: ["--mute-audio"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => localStorage.setItem("pegbar.firstRunDone", "1"));
  const page = await context.newPage();
  const harness = new Harness(page, join(here, "out", "gallery-seed"), server.url);

  let seeds = [];
  try {
    seeds = JSON.parse(await readFile(seedsPath, "utf8")).seeds ?? [];
  } catch {
    /* the first run has no keys yet */
  }
  seeds = seeds.map((seed) => ({ ...seed, source: seed.source ?? EARLIER_SOURCES[seed.title] ?? null }));

  try {
    // A key for a file that is no longer seeded: take that film down before anything is
    // published, and drop the key only once the film is gone.
    for (const seed of seeds.filter((item) => !FILMS.some((film) => film.source === item.source))) {
      await takeDown(browser, seed);
      seeds = seeds.filter((item) => item !== seed);
      await saveSeeds(seeds);
      console.log(`took down ${seed.title} (${seed.source ?? "source not recorded"}); it is no longer seeded`);
    }
    // A film published from a different poster frame than the one wanted now, from a file that
    // has since been redrawn, or with an older look, is taken down too and published again below.
    const made = new Map();
    for (const film of FILMS) made.set(film.source, await madeFrom(film));
    for (const seed of [...seeds]) {
      const reason =
        (seed.poster ?? 0) !== posterFrame(seed.source)
          ? `its poster moves to frame ${posterFrame(seed.source) + 1}`
          : seed.made !== made.get(seed.source)
            ? "the film has changed since it was published"
            : null;
      if (!reason) continue;
      await takeDown(browser, seed);
      seeds = seeds.filter((item) => item !== seed);
      await saveSeeds(seeds);
      console.log(`took down ${seed.title}; ${reason}`);
    }

    await harness.open();
    // The gallery's origin, once a key is in hand; the first run has none and publishes all.
    let origin = seeds.length > 0 ? new URL(seeds[0].url).origin : null;
    for (const film of FILMS) {
      if (!film.title) throw new Error(`no title for ${film.file}`);
      // A film already listed, with its key in this file, is left alone.
      if (origin && seeds.some((seed) => seed.source === film.source)) {
        const listed = await (await fetch(`${origin}/gallery`)).text();
        if (listed.includes(film.title)) {
          console.log(`${film.title} is already published; leaving it`);
          continue;
        }
      }

      // openProject waits for a status line that can still belong to the previous film, so wait
      // for the status to change to this open before reading anything.
      const statusBefore = await harness.status();
      await harness.openProject(film.file);
      await page.waitForFunction(
        (before) => {
          const status = document.querySelector('[data-testid="status"]')?.textContent ?? "";
          return status !== before && status.startsWith("Opened");
        },
        statusBefore,
        { timeout: 30_000 },
      );
      // The library's films carry their titles; if one does not, it is given its manifest name.
      if ((await harness.film()).meta.title !== film.title) {
        await page.getByTestId("film-title").fill(film.title);
        await page.getByTestId("film-title").press("Tab");
        await page.waitForFunction(
          (wanted) => window.__pegbar.state().film.meta.title === wanted,
          film.title,
          { timeout: 15_000 },
        );
      }

      // The poster is drawn from the frame on the table.
      if (posterFrame(film.source) > 0) await harness.gotoFrame(posterFrame(film.source));

      await harness.press("publish");
      await page.getByTestId("publish-format").selectOption("mp4");
      await page.getByTestId("publish-listed").check();
      await page.getByTestId("publish-author").fill("Pegbar");
      // The dialog keeps the last film's links until this film's record is looked up, so wait for
      // the fields to clear; otherwise the wait after submitting reads the previous film's link.
      await page.waitForFunction(
        () => (document.querySelector('[data-testid="publish-url"]')?.value ?? "") === "",
        null,
        { timeout: 15_000 },
      );
      await harness.press("publish-submit");
      await page.waitForFunction(
        () => (document.querySelector('[data-testid="publish-url"]')?.value ?? "") !== "",
        null,
        { timeout: 240_000 },
      );

      const url = await value(page, "publish-url");
      const manage = await value(page, "publish-manage-url");
      const title = await value(page, "film-title");
      if (title !== film.title) throw new Error(`published ${title}, expected ${film.title}`);
      if (!manage.includes("#manage=")) throw new Error(`no manage key for ${title}`);
      origin = new URL(url).origin;

      // The gallery has to list it before the next film is opened, so a stale reading cannot
      // reach the keys file.
      const listed = await (await fetch(`${origin}/gallery`)).text();
      if (!listed.includes(title)) throw new Error(`the gallery does not list ${title} at ${url}`);

      seeds = [...seeds.filter((seed) => seed.source !== film.source), { title, url, manage, source: film.source, poster: posterFrame(film.source), made: made.get(film.source) }];
      console.log(`published ${title} at ${url}`);
      // Keep each key as it is made: a later film failing must not lose this one's only key.
      await saveSeeds(seeds);
      // The dialog stays open showing the links, and Escape does not close it: use its own Close
      // button before the next film.
      await page.locator(".publish-dialog").getByRole("button", { name: "Close" }).click();
    }

    const gallery = `${origin}/gallery`;
    const listed = await (await fetch(gallery)).text();
    for (const film of FILMS) {
      if (!listed.includes(film.title)) throw new Error(`the gallery does not list ${film.title}`);
    }
    if (!listed.includes("Pegbar")) throw new Error("the gallery does not show the byline");
    console.log(`the gallery lists all ${FILMS.length} films, with their byline`);
    console.log(`manage links written to ${seedsPath}`);
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
