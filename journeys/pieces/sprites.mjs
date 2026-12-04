/**
 * Piece 5: a six-frame run cycle exported as a sprite sheet with a JSON atlas, for a game.
 *
 * The sheet is laid out in a grid and the atlas says where each frame is, so a game engine can
 * cut it up. The journey checks the sheet's size against the grid and the atlas against the
 * frames the film holds.
 */

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { Harness, check, checkEqual } from "../lib/harness.mjs";

const run = promisify(execFile);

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
    checkEqual(frames.length, scene.length, "the atlas has an entry per film frame");
    checkEqual(atlas.width, SIZE.w * 3, "three frames across");
    checkEqual(atlas.height, SIZE.h * 2, "two rows");
    checkEqual(frames[0].w, SIZE.w, "a frame is a quarter of the field wide");
    checkEqual(frames[0].h, SIZE.h, "a frame is a quarter of the field tall");
    checkEqual(frames[1].x, SIZE.w, "the second frame is one cell to the right");
    checkEqual(frames[3].x, 0, "the fourth frame starts a new row");
    checkEqual(frames[3].y, SIZE.h, "the fourth frame is on the second row");
    h.note(`atlas ${atlas.width}x${atlas.height} with ${frames.length} frames`);

    // The sheet is a PNG of the size the atlas says.
    const probe = await run("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height",
      "-of",
      "csv=p=0",
      sheet,
    ]);
    const [width, height] = probe.stdout.trim().split(",").map(Number);
    checkEqual(width, atlas.width, "the sheet is as wide as the atlas says");
    checkEqual(height, atlas.height, "the sheet is as tall as the atlas says");

    // Each cell holds a different pose: no two neighbouring cells are identical.
    const cells = [];
    for (let index = 0; index < FRAMES; index += 1) {
      const cell = await run(
        "ffmpeg",
        [
          "-v",
          "error",
          "-i",
          sheet,
          "-vf",
          `crop=${SIZE.w}:${SIZE.h}:${(index % 3) * SIZE.w}:${Math.floor(index / 3) * SIZE.h}`,
          "-frames:v",
          "1",
          "-f",
          "rawvideo",
          "-pix_fmt",
          "gray",
          "-",
        ],
        { encoding: "buffer", maxBuffer: 4 * 1024 * 1024 },
      );
      cells.push(Buffer.from(cell.stdout));
    }
    for (let index = 1; index < cells.length; index += 1) {
      check(!cells[index].equals(cells[index - 1]), `cell ${index} differs from cell ${index - 1}`);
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
