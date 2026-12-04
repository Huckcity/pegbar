#!/usr/bin/env node
/**
 * The journey runner.
 *
 * Drives the real application through the showcase pieces, saves what came out in
 * `journeys/out/<piece>/`, and updates each piece's state in `docs/SHOWCASE.md`. A piece that
 * used to work and no longer does is a broken build, so a failure exits non-zero.
 *
 * Usage: node run.mjs [piece ...] [--headed] [--keep]
 */

import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { serve } from "./lib/server.mjs";
import { Harness } from "./lib/harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const dist = join(root, "app", "dist");
// PEGBAR_URL runs the journeys against a deployed build instead of the local one, which is how a
// release is checked: the same journeys, against the files a person downloads.
const external = process.env.PEGBAR_URL;
const outRoot = join(here, external ? "out-live" : "out");
const showcase = join(root, "docs", "SHOWCASE.md");

const args = process.argv.slice(2);
const headed = args.includes("--headed");
const wanted = args.filter((arg) => !arg.startsWith("--"));

/** The state a piece had before this run, so a failing piece does not lose its history. */
async function readStates() {
  const text = await readFile(showcase, "utf8");
  const states = new Map();
  const row = /^\| (\d+) \| (.*?) \| (M\d) \| `([a-z0-9]+)` \| (not started|rough|good) \|$/gm;
  for (const match of text.matchAll(row)) {
    states.set(Number(match[1]), {
      piece: Number(match[1]),
      sentence: match[2],
      milestone: match[3],
      journey: match[4],
      state: match[5],
    });
  }
  return states;
}

async function writeStates(states) {
  let text = await readFile(showcase, "utf8");
  for (const entry of states.values()) {
    const pattern = new RegExp(
      `^\\| ${entry.piece} \\| (.*?) \\| (M\\d) \\| \`${entry.journey}\` \\| (?:not started|rough|good) \\|$`,
      "m",
    );
    text = text.replace(
      pattern,
      `| ${entry.piece} | $1 | $2 | \`${entry.journey}\` | ${entry.state} |`,
    );
  }
  await writeFile(showcase, text);
}

/**
 * A browser for one piece. Nothing in an automated run may make sound on this desktop, so every
 * launch is muted. A piece that exports H.264 or AAC sets `browser: "chrome"`, because
 * Playwright's bundled Chromium has neither encoder; a piece that records sets `mic: true` and
 * gets a synthetic microphone, so no real device is opened.
 */
function launch(journey) {
  return chromium.launch({
    headless: !headed,
    channel: journey.browser === "chrome" ? "chrome" : undefined,
    args: [
      "--mute-audio",
      ...(journey.mic
        ? ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]
        : []),
    ],
  });
}

async function loadJourneys() {
  const dir = join(here, "pieces");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".mjs")).sort();
  const journeys = [];
  for (const file of files) {
    const module = await import(pathToFileURL(join(dir, file)).href);
    journeys.push({ file, ...module.default });
  }
  return journeys;
}

async function main() {
  const states = await readStates();
  const journeys = (await loadJourneys()).filter(
    (journey) => wanted.length === 0 || wanted.includes(journey.name),
  );
  if (journeys.length === 0) {
    console.error(`no journey matches ${wanted.join(", ")}`);
    process.exit(2);
  }

  const server = external
    ? { url: external.endsWith("/") ? external : `${external}/`, close: async () => {} }
    : await serve(dist);
  const results = [];

  for (const journey of journeys) {
    const browser = await launch(journey);
    const entry = states.get(journey.piece);
    const outDir = join(outRoot, journey.name);
    await mkdir(outDir, { recursive: true });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    const harness = new Harness(page, outDir, server.url);
    const started = Date.now();
    let verdict = { state: "rough", notes: [] };
    let failure = null;
    try {
      verdict = await journey.run(harness);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      verdict = { state: "rough", notes: [failure] };
    }
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (errors.length > 0) {
      verdict.notes = [...verdict.notes, ...errors.map((text) => `page error: ${text}`)];
      if (verdict.state === "good") verdict.state = "rough";
    }
    await writeFile(
      join(outDir, "report.json"),
      `${JSON.stringify(
        {
          piece: journey.piece,
          journey: journey.name,
          state: verdict.state,
          notes: verdict.notes,
          log: harness.log,
          failure,
          seconds: Number(seconds),
          ranAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
    );
    if (entry) {
      entry.state = verdict.state;
      states.set(entry.piece, entry);
    }
    results.push({ journey: journey.name, piece: journey.piece, ...verdict, failure, seconds });
    const mark = failure ? "FAIL" : verdict.state === "good" ? "good" : "rough";
    console.log(`${mark.padEnd(6)} ${journey.name.padEnd(12)} piece ${String(journey.piece).padStart(2)} ${seconds}s`);
    for (const note of verdict.notes) console.log(`       ${note}`);
    await context.close();
    await browser.close();
  }

  await server.close();
  await writeStates(states);

  const failed = results.filter((result) => result.failure);
  const good = results.filter((result) => result.state === "good");
  console.log(
    `\n${good.length} good, ${results.length - good.length - failed.length} rough, ${failed.length} failed, of ${results.length}`,
  );
  process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
