/**
 * Piece 13: a looping hand-drawn pattern that boils, exported at 4K.
 *
 * Twelve drawings of the same pattern, each with its lines a few pixels out of place, cycle on
 * twos for one second: the lines wobble from drawing to drawing the way a hand-drawn loop does.
 * The wobble is periodic, so the last drawing leads back into the first and the loop has no
 * seam. The export is a PNG sequence at double the field size, which the free tier refuses and a
 * Pro key allows.
 *
 * The 4K export needs a licence: set PEGBAR_LICENCE_KEY, or keep the sandbox key at
 * publish/.sandbox/pro.key. Without one the journey proves the refusal instead and reports the
 * piece as rough, because the piece is the 4K file.
 */

import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Harness, check, checkEqual } from "../lib/harness.mjs";
import { listZip, readZipEntry } from "../lib/zip.mjs";

const DRAWINGS = 12;
const FRAMES = DRAWINGS * 2;
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");

export default {
  name: "boil",
  piece: 13,

  async run(h) {
    await h.open();
    await h.press("tool-pencil");
    await h.setSlider("brush-size", 9);
    await h.page.getByTestId("colour").fill("#1c1b18");

    for (let index = 0; index < DRAWINGS; index += 1) {
      if (index > 0) await h.press("new-sheet");
      for (const polyline of pattern(index)) await h.stroke(polyline, { steps: 2 });
      await h.hold(1);
    }

    const film = await h.film();
    const scene = film.scenes[0];
    checkEqual(film.drawings.length, DRAWINGS, "twelve drawings");
    checkEqual(scene.length, FRAMES, "one second at twenty-four frames a second");
    const plane = scene.planes[0];
    checkEqual(plane.exposures.length, DRAWINGS, "one exposure per drawing");
    check(
      plane.exposures.every((exposure) => exposure.len === 2),
      "every drawing is held for two frames",
    );

    await h.gotoFrame(0);
    await h.shot("01-first-drawing");
    await h.gotoFrame(2);
    await h.shot("02-second-drawing");
    await h.gotoFrame(FRAMES - 2);
    await h.shot("03-last-drawing");

    // The key, if there is one to use.
    const key = process.env.PEGBAR_LICENCE_KEY?.trim() || sandboxKey();
    if (key) {
      await h.page.getByLabel("Licence key").fill(key);
      await h.page.getByLabel("Licence key").press("Enter");
      await h.page.waitForFunction(
        () => !/free/i.test(document.querySelector('[data-testid="tier"]')?.textContent ?? ""),
        null,
        { timeout: 15_000 },
      );
      h.note("a Pro key unlocked the studio");
    }

    await h.page.getByTestId("export-format").selectOption("pngSequence");
    await h.page.getByTestId("export-size").selectOption("2");
    if (!key) {
      // The free tier says exactly why, and the film still exports at a size it allows.
      await h.press("export");
      await h.page.waitForFunction(
        () => /Free exports are limited to 720 pixels high/.test(document.body.textContent ?? ""),
        null,
        { timeout: 15_000 },
      );
      h.note("the free tier refused the 4K export, as it should");
      await h.page.getByTestId("export-size").selectOption("0.5");
    }

    const zipPath = await h.download(() => h.press("export"), "boil.zip");
    const zip = await readFile(zipPath);
    const entries = listZip(zip).filter((entry) => entry.name.toLowerCase().endsWith(".png"));
    checkEqual(entries.length, FRAMES, "the sequence has a PNG per film frame");
    const size = pngSize(readZipEntry(zip, entries[0]));
    const expected = key ? [3840, 2160] : [960, 540];
    checkEqual(size.width, expected[0], `the frames are ${expected[0]} wide`);
    checkEqual(size.height, expected[1], `the frames are ${expected[1]} high`);

    // The boil: neighbouring drawings differ, and the last one leads back into the first as
    // gently as any other step, so the loop has no seam.
    const signatures = [];
    for (let index = 0; index < DRAWINGS; index += 1) {
      signatures.push(await signature(h, readZipEntry(zip, entries[index * 2])));
    }
    const steps = [];
    for (let index = 0; index < DRAWINGS; index += 1) {
      steps.push(difference(signatures[index], signatures[(index + 1) % DRAWINGS]));
    }
    const sorted = [...steps].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    check(steps.every((step) => step > 0), "every drawing differs from the one after it");
    check(
      steps[DRAWINGS - 1] <= median * 2,
      `the loop closes: the last drawing differs from the first by ${steps[DRAWINGS - 1].toFixed(0)} against a median step of ${median.toFixed(0)}`,
    );
    h.note(
      `the boil moves ${median.toFixed(0)} units per drawing and ${steps[DRAWINGS - 1].toFixed(0)} across the seam`,
    );

    return {
      state: key ? "good" : "rough",
      notes: [
        `${DRAWINGS} drawings on twos, ${FRAMES} frames, the lines wobble and the loop closes`,
        key
          ? `exported ${entries.length} PNG frames at ${size.width}x${size.height}`
          : "the 4K export was refused on the free tier: set PEGBAR_LICENCE_KEY to prove it",
        `the boil is ${median.toFixed(0)} units per drawing, ${steps[DRAWINGS - 1].toFixed(0)} across the seam`,
      ],
    };
  },
};

/** The sandbox Pro key, if this machine has one. */
function sandboxKey() {
  const path = join(root, "publish", ".sandbox", "pro.key");
  return existsSync(path) ? readFileSync(path, "utf8").trim() : "";
}

/**
 * The same pattern drawn a little differently each time. The wobble follows a circle through the
 * twelve drawings, so the last one is one ordinary step away from the first.
 */
function pattern(index) {
  const phase = (index / DRAWINGS) * Math.PI * 2;
  const wobble = (k) => 7 * Math.sin(phase + k * 1.7);
  const strokes = [];
  // A ring of eight dots.
  for (let dot = 0; dot < 8; dot += 1) {
    const angle = (dot / 8) * Math.PI * 2;
    strokes.push(
      Harness.circle(
        960 + Math.cos(angle) * 360 + wobble(dot),
        500 + Math.sin(angle) * 360 + wobble(dot + 20),
        28,
        28,
        14,
      ),
    );
  }
  // A wavy line under it.
  const wave = [];
  for (let step = 0; step <= 24; step += 1) {
    wave.push([260 + step * 58, 960 + Math.sin(step * 0.7) * 40 + wobble(step + 40)]);
  }
  strokes.push(wave);
  return strokes;
}

/** A PNG's size, from its IHDR chunk. */
function pngSize(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * A coarse luminance signature of a frame: the picture drawn down to 960x540 and summed in
 * twelve-pixel columns. Two frames that differ in a few lines differ here too.
 */
function signature(h, bytes) {
  const source = `data:image/png;base64,${bytes.toString("base64")}`;
  return h.page.evaluate(async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 960;
    canvas.height = 540;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const cells = [];
    for (let cell = 0; cell < 80; cell += 1) {
      let sum = 0;
      for (let y = 0; y < canvas.height; y += 1) {
        for (let x = cell * 12; x < cell * 12 + 12; x += 1) {
          const i = (y * canvas.width + x) * 4;
          sum += data[i] + data[i + 1] + data[i + 2];
        }
      }
      cells.push(sum);
    }
    return cells;
  }, source);
}

/** How far apart two signatures are. */
function difference(left, right) {
  let total = 0;
  for (let index = 0; index < left.length; index += 1) total += Math.abs(left[index] - right[index]);
  return total;
}
