#!/usr/bin/env node
/**
 * The paid tier, proven in the application.
 *
 * Takes a licence key minted by the deployed licence Worker from a sandbox purchase, pastes it
 * into the studio's licence panel the way a person would, and checks that Pro unlocks: the tier
 * changes and a full-size export comes out without the free tier's mark.
 *
 *   PEGBAR_LICENCE_KEY="$(cat publish/.sandbox/pro.key)" node licence-proof.mjs
 *   node licence-proof.mjs <path to a key file>
 *
 * With PEGBAR_URL it runs against a deployed build. Nothing here makes sound.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { Harness } from "./lib/harness.mjs";
import { serve } from "./lib/server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const dist = join(root, "app", "dist");
const outDir = join(here, "out", "licence");

function fail(message) {
  console.error(`licence: ${message}`);
  process.exit(1);
}

async function main() {
  const key = process.env.PEGBAR_LICENCE_KEY
    ? process.env.PEGBAR_LICENCE_KEY.trim()
    : process.argv[2]
      ? (await readFile(process.argv[2], "utf8")).trim()
      : "";
  if (!key.startsWith("PEGBAR1.")) {
    fail("give a key with PEGBAR_LICENCE_KEY or as the first argument");
  }

  await mkdir(outDir, { recursive: true });
  const external = process.env.PEGBAR_URL;
  const server = external
    ? { url: external.endsWith("/") ? external : `${external}/`, close: async () => {} }
    : await serve(dist);
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const h = new Harness(page, outDir, server.url);
  const problems = [];
  const check = (ok, message) => {
    console.log(`${ok ? "ok  " : "FAIL"} ${message}`);
    if (!ok) problems.push(message);
  };

  await h.open();
  const tierOf = async () => (await page.getByTestId("tier").textContent())?.trim() ?? "";
  const before = await tierOf();
  check(/free/i.test(before), `the studio starts on the free tier ("${before}")`);
  await h.shot("01-free");

  // Paste the key the way a person does: type it into the field and submit the form.
  await page.getByLabel("Licence key").fill(key);
  await page.getByLabel("Licence key").press("Enter");
  await page.waitForFunction(
    () => !/free/i.test(document.querySelector('[data-testid="tier"]')?.textContent ?? ""),
    null,
    { timeout: 15_000 },
  );
  const after = await tierOf();
  check(/pro/i.test(after), `the key unlocks Pro ("${after}")`);
  await h.shot("02-pro");

  // A full-size export is allowed on Pro, and it carries no mark.
  await h.press("tool-pencil");
  await h.stroke(
    [
      [500, 400],
      [900, 400],
      [900, 700],
    ],
    { steps: 3 },
  );
  await page.getByTestId("export-size").selectOption("1");
  const gif = await h.download(() => h.press("export-gif"), "pro.gif");
  check((await readFile(gif)).length > 0, "a full-size GIF exports");
  await h.decodeImage(gif);
  const marked = await page.evaluate(() => {
    const { canvas, context } = window.__probe;
    const width = Math.min(110, canvas.width);
    const height = Math.min(24, canvas.height);
    const pixels = context.getImageData(canvas.width - width, canvas.height - height, width, height)
      .data;
    // The export is laid on the paper, so "unmarked" is the colour of the frame's far corner,
    // not white.
    const paper = context.getImageData(2, 2, 1, 1).data;
    let count = 0;
    for (let i = 0; i + 3 < pixels.length; i += 4) {
      const opaque = pixels[i + 3] > 200;
      const off =
        Math.abs(pixels[i] - paper[0]) + Math.abs(pixels[i + 1] - paper[1]) + Math.abs(pixels[i + 2] - paper[2]);
      if (opaque && off > 24) count += 1;
    }
    return count;
  });
  check(marked === 0, `the exported frame has no free-tier mark (${marked} marked pixels)`);
  await h.shot("03-export");

  // The key belongs to the person, not to the tab: a reload must still be Pro.
  await page.reload();
  await h.open();
  const reloaded = await tierOf();
  check(/pro/i.test(reloaded), `Pro survives a reload ("${reloaded}")`);

  await writeFile(
    join(outDir, "report.json"),
    `${JSON.stringify({ tierBefore: before, tierAfter: after, markedPixels: marked, problems }, null, 2)}\n`,
  );

  await browser.close();
  await server.close();
  if (problems.length > 0) fail(`${problems.length} check${problems.length === 1 ? "" : "s"} failed`);
  console.log("\nthe paid tier works in the application");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
