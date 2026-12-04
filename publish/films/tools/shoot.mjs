#!/usr/bin/env node
/**
 * Screenshot the films pages from the local preview (tools/preview.mjs), at the
 * two widths the site is checked at: 1280 and 380.
 *
 *   PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs node tools/shoot.mjs [--out docs] [--all]
 *
 * Playwright comes from the journeys' install by default
 * (../../journeys/node_modules); PLAYWRIGHT names another copy. The preview
 * server runs inside this process on a free port and stops with it.
 *
 * Without --all it writes the five pictures kept in docs/. With --all it also
 * writes the thirty-film wall, the manage and unpublished states, an image
 * film, long titles, the report thanks and an error page, and for every page a
 * first-screen picture (-fold) next to the full-page one.
 *
 * It fails if any page scrolls sideways or a font does not load.
 */

import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MANAGE_KEY, startPreview } from "./preview.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const argument = (name) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : "";
};
const all = process.argv.includes("--all");
const out = resolve(argument("--out") || join(here, "..", "docs"));
const playwrightPath =
  process.env.PLAYWRIGHT ||
  join(here, "..", "..", "..", "journeys", "node_modules", "playwright", "index.mjs");
const { chromium } = await import(pathToFileURL(playwrightPath).href);

const SIZES = [
  { name: "1280", width: 1280, height: 900 },
  { name: "380", width: 380, height: 800 },
];

// name, world, path, the sizes it is kept at in docs/, and anything to do first.
const SHOTS = [
  { name: "gallery", world: "three", path: "/gallery", keep: ["1280", "380"] },
  { name: "player", world: "three", path: "/f/paper-boat", keep: ["1280", "380"] },
  { name: "gallery-empty", world: "empty", path: "/gallery", keep: ["1280"] },
  { name: "gallery-thirty", world: "thirty", path: "/gallery" },
  { name: "gallery-one", world: "one", path: "/gallery" },
  { name: "player-manage", world: "three", path: `/f/paper-boat#manage=${MANAGE_KEY}` },
  {
    name: "player-unpublished",
    world: "three",
    path: `/f/unlisted#manage=${MANAGE_KEY}`,
    before: async (page) => {
      await page.getByTestId("manage-unpublish").click();
      await page.locator("#unpublished").waitFor({ state: "visible" });
    },
  },
  { name: "player-long", world: "three", path: "/f/long-title" },
  { name: "player-image", world: "three", path: "/f/comic" },
  {
    name: "reported",
    world: "three",
    path: "/f/long-title",
    before: async (page) => {
      await page.locator("#reason").fill("It is someone else's drawing.");
      await page.getByRole("button", { name: "Send report" }).click();
      await page.getByRole("heading", { name: "Thank you" }).waitFor();
    },
  },
  { name: "error", world: "three", path: "/f/not-a-film", status: 404 },
];

mkdirSync(out, { recursive: true });
const { server, origin } = await startPreview({ port: 0 });
const browser = await chromium.launch();
const problems = [];
try {
  for (const shot of SHOTS) {
    if (!all && !shot.keep) continue;
    for (const size of SIZES) {
      if (!all && !shot.keep.includes(size.name)) continue;
      await fetch(`${origin}/__world/${shot.world}`);
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        deviceScaleFactor: 1,
      });
      const page = await context.newPage();
      const label = `${shot.name}-${size.name}`;
      page.on("console", (message) => {
        // The error page is a 404 on purpose; the browser logs that as an error.
        if (message.type() === "error" && !shot.status) {
          problems.push(`${label}: console: ${message.text()}`);
        }
      });
      page.on("requestfailed", (request) => {
        // A paused video's unfinished range request is not a failure of the page.
        if (!request.url().includes("/media/films/")) {
          problems.push(`${label}: request failed: ${request.url()}`);
        }
      });
      await page.goto(`${origin}${shot.path}`, { waitUntil: "load" });
      if (shot.before) await shot.before(page);
      await page.evaluate(() => document.fonts.ready);
      // Lazy posters load as they come into view; walk the page so they all do.
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 600) {
          window.scrollTo(0, y);
          await new Promise((done) => setTimeout(done, 60));
        }
        window.scrollTo(0, 0);
        await Promise.all(
          [...document.images].map((image) =>
            image.complete ? null : new Promise((done) => (image.onload = image.onerror = done)),
          ),
        );
      });
      // Let a video finish its first load, so the picture is the poster and
      // not the browser's loading spinner.
      await page
        .waitForFunction(
          () => {
            const video = document.querySelector("video");
            return !video || video.readyState >= 4 || Boolean(video.error);
          },
          null,
          { timeout: 15_000 },
        )
        .catch(() => problems.push(`${label}: the video did not load`));
      await page.waitForTimeout(900);
      const facts = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        fonts: [...document.fonts].filter((font) => font.status === "loaded").map((font) => `${font.family} ${font.weight}`),
        failed: [...document.fonts].filter((font) => font.status === "error").map((font) => `${font.family} ${font.weight}`),
        body: getComputedStyle(document.body).fontFamily,
      }));
      if (facts.scrollWidth > facts.clientWidth) {
        problems.push(`${label}: scrolls sideways (${facts.scrollWidth} > ${facts.clientWidth})`);
      }
      if (facts.failed.length) problems.push(`${label}: fonts failed: ${facts.failed.join(", ")}`);
      if (!facts.fonts.some((font) => font.includes("Familjen Grotesk"))) {
        problems.push(`${label}: Familjen Grotesk did not load (${facts.fonts.join(", ") || "no fonts"})`);
      }
      await page.screenshot({ path: join(out, `${label}.png`), fullPage: true });
      if (all) await page.screenshot({ path: join(out, `${label}-fold.png`) });
      console.log(`${label}: ${facts.scrollWidth}px wide, fonts ${facts.fonts.join(", ")}`);
      await context.close();
    }
  }
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`screenshots in ${out}`);
