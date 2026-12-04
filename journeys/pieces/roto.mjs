/**
 * Piece 14: a rotoscope: a video of a hand traced over twenty-four frames.
 *
 * A short video comes in as a reference plane, which shows under the drawing on the light table
 * and is never in an export. Every frame of it is traced the way a person would trace it: the
 * journey looks at where the figure is in the reference on the light table and draws an outline
 * around it, one drawing per frame. The export is checked for the reference's colour, which must
 * not be there at all.
 */

import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Harness, check, checkEqual } from "../lib/harness.mjs";
import { readGif } from "../lib/gif.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");

export default {
  name: "roto",
  piece: 14,

  async run(h) {
    await h.open();

    // The video comes in as a reference plane.
    await h.page
      .getByTestId("import-video")
      .setInputFiles(join(root, "journeys", "fixtures", "rotoscope.webm"));
    await h.page.waitForFunction(
      () =>
        window.__pegbar
          .state()
          .film.scenes[0].planes.some(
            (plane) => plane.kind === "reference" && plane.exposures.length > 0,
          ),
      null,
      { timeout: 120_000 },
    );

    const imported = await h.film();
    const scene = imported.scenes[0];
    const reference = scene.planes.find((plane) => plane.kind === "reference");
    check(Boolean(reference), "the video came in as a reference plane");
    const frames = reference.exposures;
    check(frames.length >= 2, `the reference holds ${frames.length} frames`);
    const length = scene.length;
    h.note(`the reference holds ${frames.length} frames over ${length} film frames`);

    // Trace it on the plane in front of the reference.
    const drawingIndex = scene.planes.findIndex((plane) => plane.kind !== "reference");
    const letter = String.fromCharCode(65 + drawingIndex);
    await h.page.getByRole("button", { name: new RegExp(`Work on sheet column ${letter}`) }).click();
    await h.press("tool-pencil");
    await h.setSlider("brush-size", 6);
    await h.page.getByTestId("colour").fill("#1c1b18");

    const traced = [];
    for (let index = 0; index < frames.length; index += 1) {
      const frame = frames[index];
      await h.gotoFrame(frame.start);
      const box = await referenceFigure(h);
      check(Boolean(box), `the reference shows its figure on frame ${frame.start}`);
      if (!box) continue;
      traced.push(box);
      const points = Harness.circle(
        box.x + box.w / 2,
        box.y + box.h / 2,
        box.w / 2 + 8,
        box.h / 2 + 8,
        28,
      );
      await h.stroke(points, { steps: 3 });
      // A reference frame is one film frame here, and the hold control adds at least one frame,
      // so there is nothing to hold.
      if (frame.len > 1) await h.hold(frame.len - 1);
    }

    const film = await h.film();
    const drawingPlane = film.scenes[0].planes[drawingIndex];
    checkEqual(drawingPlane.exposures.length, frames.length, "one drawing per reference frame");
    check(
      drawingPlane.exposures.every((exposure, index) => exposure.start === frames[index].start),
      "each drawing sits on its reference frame",
    );
    check(
      traced.length === frames.length && traced[0].x < traced[traced.length - 1].x,
      `the trace follows the figure across the frame (${Math.round(traced[0].x)} px to ${Math.round(traced[traced.length - 1].x)} px)`,
    );

    await h.gotoFrame(0);
    await h.shot("01-first-trace");
    await h.gotoFrame(frames[frames.length - 1].start);
    await h.shot("02-last-trace");

    // The reference is under the drawing, never in an export.
    await h.page.getByTestId("export-size").selectOption("0.5");
    const gif = await h.download(() => h.press("export"), "roto.gif");
    const info = readGif(await readFile(gif));
    checkEqual(info.frameCount, length, "the GIF has a frame per film frame");
    const warm = await warmPixels(h, gif);
    checkEqual(warm, 0, "the export holds none of the reference's colour");
    h.note(`GIF ${info.width}x${info.height}, ${info.frameCount} frames, ${warm} reference-coloured pixels`);

    return {
      state: "good",
      notes: [
        `a ${frames.length}-frame video came in as a reference plane and was traced frame by frame`,
        `the trace follows the figure from ${Math.round(traced[0].x)} px to ${Math.round(traced[traced.length - 1].x)} px`,
        `the export holds none of the reference's colour: ${warm} pixels`,
      ],
    };
  },
};

/**
 * Where the reference's figure is on the light table, in film pixels. The reference is a dark
 * frame with one warm figure in it, so the figure is where red exceeds blue by a wide margin,
 * whatever the paper does to the colour. Only ink that is still warm four pixels away counts,
 * which leaves out the light table's thin field guide and peg bar and keeps the solid figure.
 */
function referenceFigure(h) {
  return h.page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="light-table"]');
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    const warm = (x, y) => {
      if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return false;
      const i = (y * canvas.width + x) * 4;
      return data[i + 3] > 100 && data[i] - data[i + 2] > 60;
    };
    let minX = canvas.width;
    let maxX = -1;
    let minY = canvas.height;
    let maxY = -1;
    let count = 0;
    for (let y = 0; y < canvas.height; y += 1) {
      for (let x = 0; x < canvas.width; x += 1) {
        if (
          warm(x, y) &&
          warm(x - 4, y) &&
          warm(x + 4, y) &&
          warm(x, y - 4) &&
          warm(x, y + 4)
        ) {
          count += 1;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (count === 0) return null;
    return {
      count,
      x: (minX / canvas.width) * 1920,
      y: (minY / canvas.height) * 1080,
      w: ((maxX - minX + 1) / canvas.width) * 1920,
      h: ((maxY - minY + 1) / canvas.height) * 1080,
    };
  });
}

/** How many pixels of an exported image carry the reference's warm colour. */
async function warmPixels(h, path) {
  await h.decodeImage(path);
  return h.page.evaluate(() => {
    const { canvas, context } = window.__probe;
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let i = 0; i + 3 < data.length; i += 4) {
      if (data[i + 3] > 100 && data[i] - data[i + 2] > 60) count += 1;
    }
    return count;
  });
}
