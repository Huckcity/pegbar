/**
 * Piece 1: a bouncing ball drawn on twos that loops without a seam.
 *
 * This is the five-minute piece. It is made the way a person makes it: a pencil circle, a fill, a
 * hold, a new sheet, twelve times; then played and exported. The journey checks that the ball
 * really moves, that every drawing is held for two frames, that the loop has no seam, and that
 * the exported GIF has the frames the film has.
 */

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { Harness, check, checkEqual } from "../lib/harness.mjs";

const run = promisify(execFile);

const BALL = { r: 63, g: 157, b: 119 };
const RADIUS = 92;
const GROUND = 820;
const BOUNCE = 430;
const SHEETS = 12;

/** Where the ball's centre is on sheet `index` of a full bounce. */
function ballAt(index) {
  const t = index / SHEETS;
  const height = BOUNCE * Math.abs(Math.sin(Math.PI * t));
  // Squash on the ground, stretch in the air.
  const squash = height < 70 ? 1 - height / 220 : 1;
  return {
    x: 960,
    y: GROUND - RADIUS - height,
    rx: RADIUS * (1 + 0.2 * squash),
    ry: RADIUS * (1 - 0.22 * squash),
  };
}

export default {
  name: "ball",
  piece: 1,

  async run(h) {
    await h.open();
    await h.shot("01-empty");

    // A pencil thin enough to read as a drawing, and a colour the onion skin cannot be confused
    // with (the light table tints earlier sheets blue and later ones orange).
    await h.setSlider("brush-size", 7);
    await h.page.getByTestId("colour").fill("#3f9d77");
    await h.press("tool-pencil");

    const centres = [];
    for (let sheet = 0; sheet < SHEETS; sheet += 1) {
      if (sheet > 0) await h.press("new-sheet");
      const ball = ballAt(sheet);
      await h.stroke(Harness.circle(ball.x, ball.y, ball.rx, ball.ry), { steps: 2 });
      await h.press("tool-fill");
      await h.clickFilm(ball.x, ball.y);
      await h.press("tool-pencil");
      // On twos: this drawing is held for two frames.
      await h.press("hold-1");
      centres.push(ball.y);
      if (sheet === 0 || sheet === 6) await h.shot(`02-sheet-${String(sheet).padStart(2, "0")}`);
    }

    const film = await h.film();
    const scene = film.scenes[0];
    checkEqual(film.drawings.length, SHEETS, "one drawing per sheet");
    checkEqual(scene.length, SHEETS * 2, "twelve drawings on twos is twenty-four frames");
    const runs = scene.planes[0].exposures;
    checkEqual(runs.length, SHEETS, "twelve runs on the exposure sheet");
    check(
      runs.every((run) => run.len === 2 && run.drawing !== null),
      `every run is a drawing held for two frames: ${JSON.stringify(runs)}`,
    );
    h.note(`${SHEETS} drawings, ${scene.length} frames, every run two frames long`);

    // The ball really moves, and the loop has no seam: the step from the last sheet back to the
    // first is no bigger than the steps inside the cycle. The light table draws ghosts over the
    // current drawing, so it is switched off while the ball is measured.
    await h.press("onion");
    const measured = [];
    for (let sheet = 0; sheet < SHEETS; sheet += 1) {
      await h.gotoFrame(sheet * 2);
      const y = await h.page.evaluate(() => {
        const canvas = document.querySelector('[data-testid="light-table"]');
        const context = canvas.getContext("2d");
        const { width, height } = canvas;
        const data = context.getImageData(0, 0, width, height).data;
        let sum = 0;
        let count = 0;
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const i = (y * width + x) * 4;
            if (data[i + 3] > 200 && data[i + 1] > data[i] + 30 && data[i + 1] > data[i + 2] + 20) {
              sum += y;
              count += 1;
            }
          }
        }
        return count === 0 ? null : sum / count;
      });
      check(y !== null, `sheet ${sheet} has a filled ball`);
      measured.push(y);
    }
    const steps = [];
    for (let i = 0; i < SHEETS; i += 1) {
      steps.push(Math.abs(measured[(i + 1) % SHEETS] - measured[i]));
    }
    const sorted = [...steps].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const seam = steps[SHEETS - 1];
    check(
      Math.max(...steps) > 20,
      `the ball moves: the largest step is ${Math.max(...steps).toFixed(1)} pixels`,
    );
    check(
      seam <= median * 1.8,
      `the loop has no seam: the last step back to the first is ${seam.toFixed(1)}, the median step is ${median.toFixed(1)}`,
    );
    h.note(
      `ball centre moves ${Math.min(...steps).toFixed(0)}-${Math.max(...steps).toFixed(0)} pixels a sheet; the seam step is ${seam.toFixed(0)}`,
    );
    await h.press("onion");

    // Play it, and catch it moving.
    await h.gotoFrame(0);
    await h.press("play");
    await h.page.waitForTimeout(900);
    const playing = await h.state();
    check(playing.playing, "playback started");
    await h.shot("03-playing");
    await h.press("play");

    // Export a GIF at half the field, the way a person sharing a loop would, and check it against
    // the film.
    await h.page.getByTestId("export-size").selectOption("0.5");
    const gif = await h.download(() => h.press("export-gif"), "ball.gif");
    const bytes = await readFile(gif);
    checkEqual(bytes.subarray(0, 6).toString("latin1"), "GIF89a", "the export is a GIF");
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
    checkEqual(Number(frames), scene.length, "the GIF has a frame per film frame");
    checkEqual(Number(width), film.field.w / 2, "the GIF is half the field's width");
    checkEqual(Number(height), film.field.h / 2, "the GIF is half the field's height");
    h.note(`GIF ${width}x${height}, ${frames} frames`);

    // The free tier's mark is on the exported frame: its corner is not plain white.
    const corner = await run(
      "ffmpeg",
      [
        "-v",
        "error",
        "-i",
        gif,
        "-vf",
        "select=eq(n\\,0),crop=110:24:iw-110:ih-24",
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-",
      ],
      { encoding: "buffer", maxBuffer: 8 * 1024 * 1024 },
    );
    const pixels = corner.stdout;
    let marked = 0;
    for (let i = 0; i + 3 < pixels.length; i += 4) {
      if (pixels[i] !== 255 || pixels[i + 1] !== 255 || pixels[i + 2] !== 255) marked += 1;
    }
    check(marked > 100, `the free tier's mark is on the exported frame (${marked} marked pixels)`);
    h.note(`the exported frame carries the free tier's mark (${marked} pixels in the corner)`);

    // Save the project and check the file.
    const project = await h.download(() => h.press("save"), "ball.pegbar");
    const saved = await readFile(project);
    checkEqual(saved.subarray(0, 2).toString("latin1"), "PK", "the project is a zip");
    check(saved.includes(Buffer.from("film.json")), "the project holds film.json");
    h.note(`project file ${saved.length} bytes`);

    await h.gotoFrame(0);
    await h.shot("04-first-sheet");
    await h.gotoFrame(12);
    await h.shot("05-top-of-bounce");
    await h.shot("06-studio");

    return {
      state: "good",
      notes: [
        `${SHEETS} drawings on twos, ${scene.length} frames, looping`,
        `GIF ${width}x${height} with ${frames} frames`,
        `seam step ${seam.toFixed(0)}px against a median step of ${median.toFixed(0)}px`,
      ],
    };
  },
};
