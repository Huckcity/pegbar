#!/usr/bin/env node
/**
 * The feel budgets.
 *
 * The charter sets budgets for the things a person notices: how long the application takes to be
 * ready, how quickly a stroke reaches the screen, how fast playback runs, how long an export
 * takes, how big the download is. This script measures them against the real application and
 * fails when one slips, so a slowdown shows up as a broken build rather than as a complaint.
 *
 * Usage: node feel.mjs [--url https://...]
 */

import { readdir, readFile, stat, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { chromium } from "playwright";
import { serve } from "./lib/server.mjs";
import { Harness } from "./lib/harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const dist = join(root, "app", "dist");

const args = process.argv.slice(2);
const urlIndex = args.indexOf("--url");
const external = urlIndex >= 0 ? args[urlIndex + 1] : process.env.PEGBAR_URL;

/** The budgets from docs/CHARTER.md, and how each is measured. */
const BUDGETS = [
  { id: "cold-start", label: "Cold start to a ready light table", limit: 2500, unit: "ms" },
  { id: "first-stroke", label: "Pointer down to the stroke on screen", limit: 50, unit: "ms" },
  { id: "live-line", label: "Moves of a held pointer that drew on screen, of 12", limit: 12, unit: "moves", floor: true },
  { id: "live-repaint", label: "A held pointer's move to the line on screen", limit: 50, unit: "ms" },
  { id: "new-sheet", label: "New sheet", limit: 80, unit: "ms" },
  { id: "undo", label: "Undo a stroke", limit: 60, unit: "ms" },
  { id: "playback", label: "Playback frames shown in two seconds", limit: 40, unit: "frames", floor: true },
  { id: "film-playback", label: "A painted film with a camera move, frames in two seconds", limit: 40, unit: "frames", floor: true },
  { id: "film-step", label: "One frame step of that film, onion skin on", limit: 80, unit: "ms" },
  { id: "export", label: "GIF export of 48 frames at 960x540", limit: 6000, unit: "ms" },
  { id: "download", label: "Application and engine, gzipped", limit: 3500, unit: "KB" },
];

async function downloadSize() {
  const files = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        // The library is fetched piece by piece when a person opens a template, a brush or a
        // pack, so it is not part of what the studio downloads to start.
        if (entry.name !== "library") await walk(path);
      } else {
        files.push(path);
      }
    }
  };
  await walk(dist);
  let bytes = 0;
  for (const file of files) {
    const body = await readFile(file);
    bytes += gzipSync(body, { level: 9 }).length;
  }
  return Math.round(bytes / 1024);
}

async function main() {
  const server = external
    ? { url: external.endsWith("/") ? external : `${external}/`, close: async () => {} }
    : await serve(dist);
  const browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  });
  const page = await context.newPage();
  const outDir = join(here, external ? "out-live" : "out", "feel");
  await mkdir(outDir, { recursive: true });
  const h = new Harness(page, outDir, server.url);
  const measured = new Map();

  // Cold start: navigation to the engine being ready.
  const started = Date.now();
  await h.open();
  measured.set("cold-start", Date.now() - started);

  // Pointer down to the stroke on screen. Measured in the page, so the harness's own latency is
  // not counted: the time from the pointerdown event to the next animation frame.
  await page.evaluate(() => {
    window.__latency = [];
    const canvas = document.querySelector('[data-testid="light-table"]');
    canvas.addEventListener(
      "pointerdown",
      () => {
        const down = performance.now();
        requestAnimationFrame(() => window.__latency.push(performance.now() - down));
      },
      { once: true },
    );
  });
  await h.setSlider("brush-size", 8);
  await h.stroke(
    Harness.line(400, 400, 1200, 700, 20),
    { steps: 2 },
  );
  const latency = await page.evaluate(() => window.__latency[0] ?? null);
  measured.set("first-stroke", latency === null ? 9999 : Math.round(latency));

  // A held line follows the pointer. The drawing already has a stroke, so nothing but the
  // stroke in progress can make the frame change: after each move of the held pointer the
  // canvas must carry more ink than before it. Without this a line that only appears when the
  // pointer is released passes every other budget. The repaint time is the slowest move, from
  // the pointermove event to the light table's pixels being put on its canvas.
  await page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="light-table"]');
    window.__ink = () => {
      const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
      let dark = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] < 96 && data[i + 3] > 0) dark += 1;
      return dark;
    };
    window.__moveTimes = [];
    let moved = null;
    canvas.addEventListener("pointermove", () => {
      moved = performance.now();
    });
    const context = canvas.getContext("2d");
    const put = context.putImageData.bind(context);
    context.putImageData = (...args) => {
      put(...args);
      if (moved !== null) window.__moveTimes.push(performance.now() - moved);
      moved = null;
    };
  });
  const settle = () =>
    page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
  const held = Harness.line(400, 760, 1500, 860, 12);
  const [heldX, heldY] = await h.toScreen(held[0][0], held[0][1]);
  await page.mouse.move(heldX, heldY);
  await page.mouse.down();
  await settle();
  let ink = await page.evaluate(() => window.__ink());
  let grew = 0;
  await page.evaluate(() => {
    window.__moveTimes = [];
  });
  for (const [x, y] of held.slice(1, 13)) {
    const [sx, sy] = await h.toScreen(x, y);
    await page.mouse.move(sx, sy);
    await settle();
    const now = await page.evaluate(() => window.__ink());
    if (now > ink) grew += 1;
    ink = now;
  }
  await page.mouse.up();
  measured.set("live-line", grew);
  const moveTimes = await page.evaluate(() => window.__moveTimes);
  measured.set("live-repaint", moveTimes.length === 0 ? 9999 : Math.round(Math.max(...moveTimes)));

  // New sheet and undo, measured in the page from the click to the end of the animation frame
  // that shows it: the status line has changed and the canvas has been painted. Timing the
  // click from the rig instead adds its own round trips and polling, 30 to 60 ms that are not
  // the studio's.
  const timed = (testId, expectText) =>
    page.evaluate(
      ({ id, text }) =>
        new Promise((done, fail) => {
          const status = () => document.querySelector('[data-testid="status"]')?.textContent ?? "";
          let started = 0;
          const observer = new MutationObserver(() => {
            if (!status().includes(text)) return;
            observer.disconnect();
            requestAnimationFrame(() =>
              setTimeout(() => done(Math.round(performance.now() - started)), 0),
            );
          });
          observer.observe(document.body, { childList: true, characterData: true, subtree: true });
          setTimeout(() => {
            observer.disconnect();
            fail(new Error(`the status never said "${text}" after ${id}: "${status()}"`));
          }, 5000);
          started = performance.now();
          document.querySelector(`[data-testid="${id}"]`).click();
        }),
      { id: testId, text: expectText },
    );

  // Grow the film first: playback and export are measured on a film long enough to mean
  // something.
  for (let index = 0; index < 12; index += 1) {
    await page.getByTestId("new-sheet").click();
    await page.getByTestId("hold-2").click();
    await page.getByTestId("hold-2").click();
  }
  const frames = (await h.film()).scenes[0].length;

  measured.set("new-sheet", await timed("new-sheet", "New sheet"));
  await h.stroke(Harness.line(300, 300, 900, 500, 10), { steps: 2 });
  measured.set("undo", await timed("undo", "Undid"));

  // Playback: how many distinct frames show in two seconds. Counted inside the page, so the
  // harness's own round trips do not slow the film down. A 24 frame a second film shows 48.
  await page.getByTestId("sheet-0").click();
  await page.evaluate(() => {
    window.__seen = new Set();
    const until = performance.now() + 2000;
    const tick = () => {
      window.__seen.add(window.__pegbar.state().frame);
      if (performance.now() < until) requestAnimationFrame(tick);
      else window.__seenDone = true;
    };
    requestAnimationFrame(tick);
  });
  await page.getByTestId("play").click();
  await page.waitForFunction(() => window.__seenDone === true, null, { timeout: 10_000 });
  await page.getByTestId("play").click();
  measured.set("playback", await page.evaluate(() => window.__seen.size));

  // Export: a GIF at half size, with the budget scaled to the film's length.
  await page.getByTestId("export-size").selectOption("0.5");
  const exportStarted = Date.now();
  await h.download(() => page.getByTestId("export-gif").click(), "feel.gif", 120_000);
  measured.set("export", Date.now() - exportStarted);
  const exportBudget = BUDGETS.find((budget) => budget.id === "export");
  exportBudget.limit = Math.round((6000 * frames) / 48);
  exportBudget.label = `GIF export of ${frames} frames at 960x540`;

  // A film with paint on every plane and a camera that moves: the library's Evening hills,
  // five planes of gouache under a slow push. The pencil film above says nothing about what a
  // finished film costs to show. Playback is counted the same way; a frame step is timed in the
  // page from the click to the frame on the canvas, with the onion skin on as it is when paused.
  await h.openProject(join(root, "library", "films", "evening-hills.pegbar"));
  await h.gotoFrame(0);
  await page.evaluate(() => {
    window.__seen = new Set();
    window.__seenDone = false;
    const until = performance.now() + 2000;
    const tick = () => {
      window.__seen.add(window.__pegbar.state().frame);
      if (performance.now() < until) requestAnimationFrame(tick);
      else window.__seenDone = true;
    };
    requestAnimationFrame(tick);
  });
  await page.getByTestId("play").click();
  await page.waitForFunction(() => window.__seenDone === true, null, { timeout: 10_000 });
  await page.getByTestId("play").click();
  measured.set("film-playback", await page.evaluate(() => window.__seen.size));
  await h.gotoFrame(100);
  measured.set(
    "film-step",
    await page.evaluate(async () => {
      // Wrapped on the light table's own context, where the held-pointer measure above put its
      // wrapper: one on the prototype would sit behind that and never be called.
      const context = document.querySelector('[data-testid="light-table"]').getContext("2d");
      const original = context.putImageData;
      const steps = [];
      for (let index = 0; index < 12; index += 1) {
        steps.push(
          await new Promise((done, fail) => {
            const started = performance.now();
            const late = setTimeout(() => fail(new Error("a frame step never reached the canvas")), 5000);
            context.putImageData = function (...args) {
              const result = original.apply(this, args);
              context.putImageData = original;
              clearTimeout(late);
              done(performance.now() - started);
              return result;
            };
            document.querySelector('[data-testid="next-frame"]').click();
          }),
        );
      }
      // The slowest of twelve: a budget on the mean would hide the frame that stutters.
      return Math.round(Math.max(...steps));
    }),
  );

  measured.set("download", await downloadSize());

  await browser.close();
  await server.close();

  const rows = BUDGETS.map((budget) => {
    const value = measured.get(budget.id);
    const ok = budget.floor ? value >= budget.limit : value <= budget.limit;
    return { ...budget, value, ok };
  });
  await writeFile(
    join(outDir, "report.json"),
    `${JSON.stringify({ ranAt: new Date().toISOString(), url: server.url, rows }, null, 2)}\n`,
  );
  for (const row of rows) {
    const mark = row.ok ? "ok  " : "FAIL";
    console.log(
      `${mark} ${row.label.padEnd(42)} ${String(row.value).padStart(6)} ${row.unit} (budget ${
        row.floor ? "at least" : "at most"
      } ${row.limit})`,
    );
  }
  const failed = rows.filter((row) => !row.ok);
  if (failed.length > 0) {
    console.error(`\n${failed.length} budget${failed.length === 1 ? "" : "s"} slipped`);
    process.exit(1);
  }
  console.log("\nevery budget holds");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
