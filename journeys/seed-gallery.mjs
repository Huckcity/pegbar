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
 * Nothing here makes sound: the browser is muted and the films are published without a take.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { serve } from "./lib/server.mjs";
import { Harness } from "./lib/harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const external = process.env.PEGBAR_URL;
const seedsPath = join(root, "publish", ".sandbox", "gallery-seeds.json");

const FILMS = [
  { file: join(root, "library", "films", "paper-boat.pegbar") },
  { file: join(root, "library", "films", "kite.pegbar") },
  { file: join(root, "journeys", external ? "out-live" : "out", "ball", "ball.pegbar") },
];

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
  const seeds = [];

  try {
    await harness.open();
    for (const film of FILMS) {
      await harness.openProject(film.file);
      await harness.press("publish");
      await page.getByTestId("publish-format").selectOption("mp4");
      await page.getByTestId("publish-listed").check();
      await page.getByTestId("publish-author").fill("Pegbar");
      await harness.press("publish-submit");
      await page.waitForFunction(
        () => (document.querySelector('[data-testid="publish-url"]')?.value ?? "") !== "",
        null,
        { timeout: 240_000 },
      );
      const url = await page.getByTestId("publish-url").inputValue();
      const manage = await page.getByTestId("publish-manage-url").inputValue();
      const title = await page.getByTestId("film-title").inputValue();
      seeds.push({ title, url, manage });
      console.log(`published ${title} at ${url}`);
    }

    const gallery = `${new URL(seeds[0].url).origin}/gallery`;
    const listed = await (await fetch(gallery)).text();
    for (const seed of seeds) {
      if (!listed.includes(seed.title)) throw new Error(`the gallery does not list ${seed.title}`);
    }
    if (!listed.includes("Pegbar")) throw new Error("the gallery does not show the byline");
    console.log(`the gallery lists all ${seeds.length} films, with their byline`);

    await mkdir(dirname(seedsPath), { recursive: true });
    await writeFile(seedsPath, `${JSON.stringify({ seededAt: new Date().toISOString(), seeds }, null, 2)}\n`, {
      mode: 0o600,
    });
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
