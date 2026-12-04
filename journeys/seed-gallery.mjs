#!/usr/bin/env node
/**
 * Seed the gallery with films made in Pegbar.
 *
 * Every piece unpublishes what it makes, so the gallery is empty when a release's journeys
 * finish, and an empty gallery linked from the product page is worse than none. This publishes
 * three films a person can watch — the library's two sample films and the bouncing ball the rig
 * made in the real product — and writes their manage links to
 * `publish/.sandbox/gallery-seeds.json` (gitignored, mode 0600) so they can be taken down later.
 *
 *   PEGBAR_URL=https://<the deployed origin>/app/ node journeys/seed-gallery.mjs
 *
 * It is safe to run again: a film the gallery already lists, and whose key this file already
 * holds, is left alone. Nothing here makes sound: the browser is muted and the films are
 * published without a take.
 */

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
const libraryTitle = (file) =>
  manifest.films?.find((entry) => file.endsWith(entry.path))?.name ?? null;

const FILMS = [
  { file: join(root, "library", "films", "paper-boat.pegbar") },
  { file: join(root, "library", "films", "kite.pegbar") },
  // The rig's own film has no title of its own, so it is given one here.
  { file: join(root, "journeys", external ? "out-live" : "out", "ball", "ball.pegbar"), title: "Bouncing ball" },
].map((film) => ({ ...film, title: film.title ?? libraryTitle(film.file) }));

const value = (page, testId) => page.getByTestId(testId).inputValue();

async function saveSeeds(seeds) {
  await mkdir(dirname(seedsPath), { recursive: true });
  await writeFile(seedsPath, `${JSON.stringify({ seededAt: new Date().toISOString(), seeds }, null, 2)}\n`, {
    mode: 0o600,
  });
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

  try {
    await harness.open();
    // The gallery's origin, once a key is in hand; the first run has none and publishes all.
    let origin = seeds.length > 0 ? new URL(seeds[0].url).origin : null;
    for (const film of FILMS) {
      if (!film.title) throw new Error(`no title for ${film.file}`);
      // A film already listed, with its key in this file, is left alone.
      if (origin && seeds.some((seed) => seed.title === film.title)) {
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
      // A film with no title of its own is given one here, and the field is checked afterwards.
      if ((await harness.film()).meta.title !== film.title) {
        await page.getByTestId("film-title").fill(film.title);
        await page.getByTestId("film-title").press("Tab");
        await page.waitForFunction(
          (wanted) => window.__pegbar.state().film.meta.title === wanted,
          film.title,
          { timeout: 15_000 },
        );
      }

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

      seeds = [...seeds.filter((seed) => seed.title !== title), { title, url, manage }];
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
