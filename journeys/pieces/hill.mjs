/**
 * Piece 6: a twenty-second film of a figure crossing a hill: saved, closed, reopened, exported as
 * a PNG sequence.
 *
 * The background is a second plane drawn once and held for the whole film; the figure is twelve
 * drawings on the plane in front. The journey saves the project, reloads the page so nothing is
 * left in memory, opens the file again, and exports the frames.
 */

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { Harness, check, checkEqual } from "../lib/harness.mjs";

const run = promisify(execFile);

const POSES = 12;
const HOLD = 40;
const FRAMES = POSES * HOLD;

/** The hill, as one stroke across the field. */
function hill() {
  const points = [];
  for (let i = 0; i <= 40; i += 1) {
    const t = i / 40;
    points.push([60 + t * 1800, 760 - Math.sin(t * Math.PI) * 260]);
  }
  return points;
}

/** A figure standing on the hill at `t` along it. */
function figure(t) {
  const x = 200 + t * 1500;
  const y = 760 - Math.sin(((x - 60) / 1800) * Math.PI) * 260;
  const stride = Math.sin(t * POSES * Math.PI) * 26;
  return [
    Harness.circle(x, y - 190, 34, 34, 18),
    Harness.line(x, y - 156, x, y - 60, 6),
    Harness.line(x, y - 60, x + stride, y, 6),
    Harness.line(x, y - 60, x - stride, y, 6),
    Harness.line(x, y - 130, x + stride * 0.8, y - 80, 5),
    Harness.line(x, y - 130, x - stride * 0.8, y - 80, 5),
  ];
}

export default {
  name: "hill",
  piece: 6,

  async run(h) {
    await h.open();
    await h.setSlider("brush-size", 9);
    await h.press("tool-pencil");
    await h.page.getByTestId("colour").fill("#1c1b18");

    // The figure first, on the plane the film starts with.
    for (let pose = 0; pose < POSES; pose += 1) {
      if (pose > 0) await h.press("new-sheet");
      for (const stroke of figure(pose / (POSES - 1))) await h.stroke(stroke, { steps: 2 });
      await h.hold(HOLD - 1);
    }

    // The hill on a second plane, drawn once and held for the whole film.
    await h.addPlane();
    await h.gotoFrame(0);
    await h.stroke(hill(), { steps: 2 });
    await h.hold(FRAMES - 1);

    const film = await h.film();
    const scene = film.scenes[0];
    checkEqual(scene.length, FRAMES, "twenty seconds at 24 frames a second");
    checkEqual(scene.planes.length, 2, "a figure plane and a hill plane");
    const hillPlane = scene.planes[1];
    checkEqual(hillPlane.exposures.length, 1, "the hill is one drawing held for the film");
    checkEqual(hillPlane.exposures[0].len, FRAMES, "the hill is held for every frame");
    checkEqual(film.drawings.length, POSES + 1, "twelve figures and one hill");
    h.note(`${POSES} figures on twos-forty, one hill held for ${FRAMES} frames`);

    await h.gotoFrame(0);
    await h.shot("02-start");
    await h.gotoFrame(FRAMES / 2);
    await h.shot("03-middle");

    // Save, close, reopen.
    const project = await h.download(() => h.press("save"), "hill.pegbar");
    const saved = await readFile(project);
    checkEqual(saved.subarray(0, 2).toString("latin1"), "PK", "the project is a zip");
    await h.page.reload({ waitUntil: "load" });
    await h.page.waitForFunction(() => window.__pegbar?.state().ready === true);
    const reopened = await h.state();
    checkEqual(reopened.film.scenes[0].length, 1, "a reload starts a fresh film");
    await h.openProject(project);
    const after = await h.film();
    checkEqual(after.scenes[0].length, FRAMES, "the reopened film has every frame");
    checkEqual(after.drawings.length, POSES + 1, "the reopened film has every drawing");
    checkEqual(after.scenes[0].planes.length, 2, "the reopened film has both planes");
    h.note(`saved ${saved.length} bytes, closed, reopened with ${after.drawings.length} drawings`);

    // Export a PNG sequence at half size and count the frames in the zip.
    await h.page.getByTestId("export-size").selectOption("0.5");
    const zip = await h.download(() => h.press("export-png-sequence"), "hill.zip");
    const count = await run("python3", [
      "-c",
      "import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); print(len([n for n in z.namelist() if n.endswith('.png')]))",
      zip,
    ]);
    checkEqual(Number(count.stdout.trim()), FRAMES, "the zip holds one PNG per frame");
    h.note(`PNG sequence with ${count.stdout.trim()} frames`);

    await h.gotoFrame(FRAMES - 1);
    await h.shot("04-end");
    await h.shot("05-studio");

    return {
      state: "good",
      notes: [
        `${FRAMES} frames: twenty seconds, a hill plane held under twelve figure drawings`,
        `saved, closed, reopened and exported ${count.stdout.trim()} PNG frames`,
      ],
    };
  },
};
