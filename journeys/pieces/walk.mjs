/**
 * Piece 2: a pencil test of a walk cycle: eight drawings, onion skin on, played at 12 frames a
 * second.
 *
 * A pencil test is rough on purpose: no colour, no clean-up, just the pose and the timing. Eight
 * drawings on twos in a 24 frame a second film is twelve drawings a second, which is what the
 * piece asks for.
 */

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { Harness, check, checkEqual } from "../lib/harness.mjs";

const run = promisify(execFile);

const POSES = 8;
const HIP = { x: 960, y: 560 };
const GROUND = 820;

/** A stick figure in a walk pose, as strokes in film pixels. */
function figure(phase) {
  const swing = Math.sin(phase) * 0.5;
  const legLength = 250;
  const torso = 190;
  const shoulder = { x: HIP.x, y: HIP.y - torso };
  const head = { x: HIP.x, y: HIP.y - torso - 62 };
  const foot = (side) => {
    const angle = side * swing + 0.12 * side;
    return {
      x: HIP.x + Math.sin(angle) * legLength,
      y: Math.min(GROUND, HIP.y + Math.cos(angle) * legLength),
    };
  };
  const hand = (side) => {
    const angle = -side * swing * 0.9;
    return {
      x: shoulder.x + Math.sin(angle) * 170,
      y: shoulder.y + Math.cos(angle) * 170,
    };
  };
  return [
    Harness.circle(head.x, head.y, 46, 46, 24),
    Harness.line(HIP.x, HIP.y, shoulder.x, shoulder.y, 6),
    Harness.line(HIP.x, HIP.y, foot(1).x, foot(1).y, 8),
    Harness.line(HIP.x, HIP.y, foot(-1).x, foot(-1).y, 8),
    Harness.line(shoulder.x, shoulder.y, hand(1).x, hand(1).y, 6),
    Harness.line(shoulder.x, shoulder.y, hand(-1).x, hand(-1).y, 6),
  ];
}

export default {
  name: "walk",
  piece: 2,

  async run(h) {
    await h.open();
    await h.setSlider("brush-size", 8);
    await h.press("tool-pencil");
    await h.page.getByTestId("colour").fill("#1c1b18");

    for (let pose = 0; pose < POSES; pose += 1) {
      if (pose > 0) await h.press("new-sheet");
      for (const stroke of figure((pose / POSES) * Math.PI * 2)) {
        await h.stroke(stroke, { steps: 2 });
      }
      // On twos: twelve drawings a second in a twenty-four frame a second film.
      await h.hold(1);
      if (pose === 0 || pose === 2) await h.shot(`02-pose-${pose}`);
    }

    const film = await h.film();
    const scene = film.scenes[0];
    checkEqual(film.drawings.length, POSES, "eight drawings");
    checkEqual(scene.length, POSES * 2, "sixteen frames");
    check(
      scene.planes[0].exposures.every((run) => run.len === 2),
      "every drawing is held for two frames",
    );
    const withLightTable = await h.state();
    check(withLightTable.onion, "the light table is on");

    // The feet move: measure the lowest drawn row on each sheet.
    const lowest = [];
    for (let pose = 0; pose < POSES; pose += 1) {
      await h.gotoFrame(pose * 2);
      const row = await h.page.evaluate(() => {
        const canvas = document.querySelector('[data-testid="light-table"]');
        const context = canvas.getContext("2d");
        const { width, height } = canvas;
        const data = context.getImageData(0, 0, width, height).data;
        for (let y = height - 1; y >= 0; y -= 1) {
          for (let x = 0; x < width; x += 1) {
            const i = (y * width + x) * 4;
            // The pencil is near-black and opaque; the guides and ghosts are not.
            if (data[i + 3] > 200 && data[i] < 60 && data[i + 1] < 60 && data[i + 2] < 60) return y;
          }
        }
        return null;
      });
      check(row !== null, `pose ${pose} has a drawing`);
      lowest.push(row);
    }
    check(
      Math.max(...lowest) - Math.min(...lowest) > 20,
      `the feet move: the lowest line ranges over ${Math.max(...lowest) - Math.min(...lowest)} pixels`,
    );
    h.note(`the lowest drawn row ranges from ${Math.min(...lowest)} to ${Math.max(...lowest)}`);

    // Play it and catch two different poses on screen.
    await h.gotoFrame(0);
    await h.press("play");
    await h.page.waitForTimeout(400);
    await h.shot("03-playing-a");
    await h.page.waitForTimeout(400);
    await h.shot("03-playing-b");
    await h.press("play");

    await h.page.getByTestId("export-size").selectOption("0.5");
    const gif = await h.download(() => h.press("export-gif"), "walk.gif");
    const bytes = await readFile(gif);
    checkEqual(bytes.subarray(0, 6).toString("latin1"), "GIF89a", "the export is a GIF");
    const probe = await run("ffprobe", [
      "-v",
      "error",
      "-count_frames",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=nb_read_frames",
      "-of",
      "csv=p=0",
      gif,
    ]);
    checkEqual(Number(probe.stdout.trim()), scene.length, "the GIF has a frame per film frame");

    await h.gotoFrame(0);
    await h.shot("04-studio");

    return {
      state: "good",
      notes: [
        `${POSES} drawings on twos, ${scene.length} frames, light table on`,
        `twelve drawings a second in a ${film.fps.num} frame a second film`,
        `GIF with ${probe.stdout.trim()} frames`,
      ],
    };
  },
};
