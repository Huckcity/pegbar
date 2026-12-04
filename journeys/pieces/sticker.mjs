/**
 * Piece 3: a coloured three-second looping sticker with a transparent background, exported as a
 * GIF.
 *
 * A sticker is a loop with nothing behind it. The journey draws a face that blinks, fills it,
 * and exports with the background left clear, then checks that the exported frame's corner is
 * transparent and that the loop closes on itself.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Harness, check, checkEqual } from "../lib/harness.mjs";

const run = promisify(execFile);

const HEAD = { x: 960, y: 540, r: 300 };
const FRAMES = 72;

/** The sticker's sheets: eyes open, eyes open again, a blink, and back to open. */
const SHEETS = [
  { eyes: "open", hold: 30 },
  { eyes: "open", hold: 30 },
  { eyes: "closed", hold: 6 },
  { eyes: "open", hold: 6 },
];

export default {
  name: "sticker",
  piece: 3,

  async run(h) {
    await h.open();
    await h.setSlider("brush-size", 10);
    await h.press("tool-pencil");
    await h.page.getByTestId("colour").fill("#1c1b18");

    // The head, filled, on the first sheet.
    await h.stroke(Harness.circle(HEAD.x, HEAD.y, HEAD.r, HEAD.r, 48), { steps: 2 });
    await h.press("tool-fill");
    await h.page.getByTestId("colour").fill("#f2c14e");
    await h.clickFilm(HEAD.x, HEAD.y);
    await h.press("tool-pencil");
    await h.page.getByTestId("colour").fill("#1c1b18");

    for (let index = 0; index < SHEETS.length; index += 1) {
      const sheet = SHEETS[index];
      if (index > 0) {
        // Every later sheet starts as a copy of the head, so only the eyes change.
        await h.press("duplicate-sheet");
      }
      const eyeY = HEAD.y - 60;
      if (sheet.eyes === "open") {
        for (const side of [-1, 1]) {
          await h.stroke(Harness.circle(HEAD.x + side * 110, eyeY, 38, 46, 20), { steps: 2 });
          await h.press("tool-fill");
          await h.page.getByTestId("colour").fill("#1c1b18");
          await h.clickFilm(HEAD.x + side * 110, eyeY);
          await h.press("tool-pencil");
        }
      } else {
        for (const side of [-1, 1]) {
          await h.stroke(
            Harness.line(HEAD.x + side * 110 - 44, eyeY, HEAD.x + side * 110 + 44, eyeY, 6),
            { steps: 2 },
          );
        }
      }
      // A smile on every sheet.
      await h.stroke(
        Harness.line(HEAD.x - 110, HEAD.y + 90, HEAD.x + 110, HEAD.y + 90, 10),
        { steps: 2 },
      );
      await h.hold(sheet.hold - 1);
      if (index === 0 || index === 2) await h.shot(`02-sheet-${index}`);
    }

    const film = await h.film();
    const scene = film.scenes[0];
    checkEqual(scene.length, FRAMES, "seventy-two frames is three seconds at 24 a second");
    checkEqual(film.drawings.length, SHEETS.length, "one drawing per sheet");

    // The loop closes: the first and last sheets are the same pose, so the ink sits in the same
    // place and covers about as much.
    const pose = () =>
      h.page.evaluate(() => {
        const canvas = document.querySelector('[data-testid="light-table"]');
        const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
        let sum = 0;
        let count = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] > 200 && data[i] < 60 && data[i + 1] < 60 && data[i + 2] < 60) {
            sum += i;
            count += 1;
          }
        }
        return { centre: count === 0 ? null : sum / count, count };
      });
    await h.gotoFrame(0);
    const first = await pose();
    await h.gotoFrame(FRAMES - 1);
    const last = await pose();
    check(first.centre !== null && last.centre !== null, "both ends of the loop are drawn");
    check(
      Math.abs(first.centre - last.centre) < 4000 &&
        Math.abs(first.count - last.count) / first.count < 0.15,
      `the loop closes on the same pose: ink ${first.count} at ${Math.round(first.centre)}, then ${last.count} at ${Math.round(last.centre)}`,
    );
    h.note(
      `the first and last sheets match: ${first.count} ink pixels against ${last.count}`,
    );

    // Export with the background left clear.
    await h.setTransparent(true);
    await h.page.getByTestId("export-size").selectOption("0.25");
    const gif = await h.download(() => h.press("export-gif"), "sticker.gif");
    const probe = await run("ffprobe", [
      "-v",
      "error",
      "-count_frames",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=nb_read_frames,width,height",
      "-of",
      "csv=p=0",
      gif,
    ]);
    const [width, height, frames] = probe.stdout.trim().split(",");
    checkEqual(Number(frames), FRAMES, "the GIF has a frame per film frame");

    // The corner of the exported frame is transparent.
    const corner = await run(
      "ffmpeg",
      [
        "-v",
        "error",
        "-i",
        gif,
        "-vf",
        "select=eq(n\\,0),crop=8:8:0:0",
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-",
      ],
      { encoding: "buffer", maxBuffer: 1024 * 1024 },
    );
    const alpha = corner.stdout[3];
    checkEqual(alpha, 0, "the exported frame's corner is transparent");
    h.note(`GIF ${width}x${height}, ${frames} frames, transparent background`);

    await h.gotoFrame(0);
    await h.shot("03-studio");

    return {
      state: "good",
      notes: [
        `${SHEETS.length} drawings, ${FRAMES} frames, a three-second loop`,
        `GIF ${width}x${height} with ${frames} frames and a transparent background`,
      ],
    };
  },
};
