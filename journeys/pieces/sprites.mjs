/**
 * Piece 5: a six-frame run cycle exported as a sprite sheet with a JSON atlas, for a game.
 *
 * The sheet is laid out in a grid and the atlas says where each frame is, so a game engine can
 * cut it up. The journey checks the sheet's size against the grid and the atlas against the
 * frames the film holds.
 */

import { readFile } from "node:fs/promises";
import { Harness, check, checkEqual } from "../lib/harness.mjs";

const FRAMES = 6;
const HOLD = 2;
const SIZE = { w: 480, h: 270 };

/** A runner's pose on frame `index` of the cycle, as strokes. */
function runner(index) {
  const phase = (index / FRAMES) * Math.PI * 2;
  const lean = 0.35;
  const hip = { x: 960, y: 600 };
  const shoulder = { x: hip.x + Math.sin(lean) * 200, y: hip.y - Math.cos(lean) * 200 };
  const head = { x: shoulder.x + Math.sin(lean) * 60, y: shoulder.y - Math.cos(lean) * 60 };
  const stride = Math.sin(phase);
  const foot = (side) => ({
    x: hip.x + side * stride * 190,
    y: hip.y + Math.cos(side * stride * 0.9) * 210,
  });
  const hand = (side) => ({
    x: shoulder.x - side * stride * 150,
    y: shoulder.y + 150 - Math.abs(stride) * 30,
  });
  return [
    Harness.circle(head.x, head.y, 44, 44, 20),
    Harness.line(hip.x, hip.y, shoulder.x, shoulder.y, 6),
    Harness.line(hip.x, hip.y, foot(1).x, foot(1).y, 8),
    Harness.line(hip.x, hip.y, foot(-1).x, foot(-1).y, 8),
    Harness.line(shoulder.x, shoulder.y, hand(1).x, hand(1).y, 6),
    Harness.line(shoulder.x, shoulder.y, hand(-1).x, hand(-1).y, 6),
  ];
}

export default {
  name: "sprites",
  piece: 5,

  async run(h) {
    await h.open();
    await h.setSlider("brush-size", 12);
    await h.press("tool-pencil");
    await h.page.getByTestId("colour").fill("#1c1b18");

    for (let index = 0; index < FRAMES; index += 1) {
      if (index > 0) await h.press("new-sheet");
      for (const stroke of runner(index)) await h.stroke(stroke, { steps: 2 });
      await h.hold(HOLD - 1);
    }

    const film = await h.film();
    const scene = film.scenes[0];
    checkEqual(film.drawings.length, FRAMES, "six drawings");
    checkEqual(scene.length, FRAMES * HOLD, "twelve frames");

    // A sprite sheet at a quarter of the field, three frames to a row.
    await h.page.getByTestId("export-size").selectOption("0.25");
    const sheet = await h.download(() => h.press("export-sprites"), "run.png");
    const atlasPath = await h.download(() => h.press("export-sprites"), "run.json");
    const atlas = JSON.parse(await readFile(atlasPath, "utf8"));
    const frames = atlas.frames;
    checkEqual(frames.length, FRAMES, "the atlas has one cell per drawing");
    checkEqual(atlas.width, SIZE.w * 3, "three cells across");
    checkEqual(atlas.height, SIZE.h * 2, "two rows");
    checkEqual(frames[0].w, SIZE.w, "a cell is a quarter of the field wide");
    checkEqual(frames[0].h, SIZE.h, "a cell is a quarter of the field tall");
    checkEqual(frames[0].frames, HOLD, "a cell stands for the frames its drawing is held for");
    checkEqual(frames[1].x, SIZE.w, "the second cell is one cell to the right");
    checkEqual(frames[3].x, 0, "the fourth cell starts a new row");
    checkEqual(frames[3].y, SIZE.h, "the fourth cell is on the second row");
    h.note(`atlas ${atlas.width}x${atlas.height} with ${frames.length} frames`);

    // The sheet is a PNG of the size the atlas says.
    const sheetSize = await h.decodeImage(sheet);
    checkEqual(sheetSize.width, atlas.width, "the sheet is as wide as the atlas says");
    checkEqual(sheetSize.height, atlas.height, "the sheet is as tall as the atlas says");

    // Each cell holds a different pose: no two neighbouring cells are identical. The browser
    // decodes the sheet, and each cell is hashed in the page so nothing large crosses the wire.
    const hashes = await h.page.evaluate(
      ({ size, frames, columns }) => {
        const { context } = window.__probe;
        const out = [];
        for (let index = 0; index < frames; index += 1) {
          const x = (index % columns) * size.w;
          const y = Math.floor(index / columns) * size.h;
          const pixels = context.getImageData(x, y, size.w, size.h).data;
          let hash = 2166136261;
          for (let i = 0; i < pixels.length; i += 1) {
            hash ^= pixels[i];
            hash = Math.imul(hash, 16777619);
          }
          out.push(hash >>> 0);
        }
        return out;
      },
      { size: SIZE, frames: FRAMES, columns: 3 },
    );
    for (let index = 1; index < hashes.length; index += 1) {
      check(hashes[index] !== hashes[index - 1], `cell ${index} differs from cell ${index - 1}`);
    }
    h.note("every cell of the sheet holds a different pose");

    await h.gotoFrame(0);
    await h.shot("02-studio");

    return {
      state: "good",
      notes: [
        `${FRAMES} drawings, ${scene.length} frames`,
        `sprite sheet ${atlas.width}x${atlas.height} with a ${frames.length}-entry JSON atlas`,
      ],
    };
  },
};
