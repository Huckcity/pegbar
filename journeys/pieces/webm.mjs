/**
 * Piece 16: a 1080p WebM with alpha for a game cutscene.
 *
 * A character on a transparent background, four drawings held for twelve frames each, exported
 * as WebM at the field's size. The file is read the way a game engine would read it: one VP9
 * track with alpha mode on, and a block with an alpha plane for every frame. A field-size export
 * is 1080 pixels high, so it needs a Pro key; without one the journey proves the free-tier
 * refusal and reports the piece as rough.
 */

import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Harness, check, checkEqual } from "../lib/harness.mjs";
import { readWebm } from "../lib/webm.mjs";

const DRAWINGS = 4;
const HOLD = 12;
const FRAMES = DRAWINGS * HOLD;

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");

export default {
  name: "webm",
  piece: 16,

  async run(h) {
    await h.open();
    await h.press("tool-pencil");
    await h.setSlider("brush-size", 12);
    await h.page.getByTestId("colour").fill("#1c1b18");

    // The cutscene: a figure that raises its arm across four drawings.
    for (let index = 0; index < DRAWINGS; index += 1) {
      if (index > 0) await h.press("new-sheet");
      for (const polyline of figure(index / (DRAWINGS - 1))) await h.stroke(polyline, { steps: 3 });
      await h.hold(HOLD - 1);
    }

    const film = await h.film();
    const scene = film.scenes[0];
    checkEqual(scene.length, FRAMES, "two seconds at twenty-four frames a second");
    checkEqual(film.drawings.length, DRAWINGS, "four drawings");
    check(
      scene.planes[0].exposures.every((exposure) => exposure.len === HOLD),
      "every drawing is held for twelve frames",
    );

    await h.setTransparent(true);
    await h.gotoFrame(0);
    await h.shot("01-first-drawing");
    await h.gotoFrame(FRAMES - 1);
    await h.shot("02-last-drawing");

    // A field-size export is a Pro export; without a key the piece is proven at half size.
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
    const expected = key ? [1920, 1080] : [960, 540];

    await h.page.getByTestId("export-format").selectOption("webm");
    if (!key) {
      // The free tier refuses the field size, and says exactly why; the proof then runs at half.
      await h.page.getByTestId("export-size").selectOption("1");
      await h.press("export");
      await h.page.waitForFunction(
        () => /Free exports are limited to 720 pixels high/.test(document.body.textContent ?? ""),
        null,
        { timeout: 15_000 },
      );
      h.note("the free tier refused the field-size export, as it should");
    }
    await h.page.getByTestId("export-size").selectOption(key ? "1" : "0.5");
    const path = await h.download(() => h.press("export"), "cutscene.webm", 600_000);
    const info = readWebm(await readFile(path));
    checkEqual(info.docType, "webm", "the file is a WebM document");
    const video = info.tracks.find((track) => track.type === "video");
    check(Boolean(video), "the file has a video track");
    checkEqual(video?.codecId, "V_VP9", "the picture is VP9");
    checkEqual(video?.width, expected[0], `the picture is ${expected[0]} wide`);
    checkEqual(video?.height, expected[1], `the picture is ${expected[1]} high`);
    checkEqual(video?.alphaMode, 1, "the track declares alpha mode");
    checkEqual(info.videoFrames, FRAMES, "there is a frame per film frame");
    checkEqual(info.alphaFrames, info.videoFrames, "every frame carries its alpha plane");
    check(
      Math.abs(info.durationMs - (FRAMES / 24) * 1000) < 120,
      `the file lasts ${info.durationMs}ms against ${(FRAMES / 24) * 1000}ms`,
    );
    h.note(
      `WebM ${video?.width}x${video?.height}, ${info.videoFrames} frames, ${info.alphaFrames} with alpha, ${info.durationMs}ms`,
    );

    return {
      state: key ? "good" : "rough",
      notes: [
        `${DRAWINGS} drawings on a transparent background, ${FRAMES} frames`,
        `exported as a ${video?.width}x${video?.height} VP9 WebM with alpha mode on`,
        key
          ? `${info.alphaFrames} of ${info.videoFrames} frames carry an alpha plane`
          : "the field-size export needs a Pro key: set PEGBAR_LICENCE_KEY to prove it",
      ],
    };
  },
};

/** The sandbox Pro key, if this machine has one. */
function sandboxKey() {
  const path = join(root, "publish", ".sandbox", "pro.key");
  return existsSync(path) ? readFileSync(path, "utf8").trim() : "";
}

/** The cutscene's figure: a body, a head, two legs and an arm that rises with `raise`. */
function figure(raise) {
  const x = 960;
  const y = 620;
  const armY = y - 120 - raise * 180;
  return [
    [[x, y - 150], [x, y - 40]],
    Harness.circle(x, y - 190, 34, 34, 16),
    [[x, y - 40], [x - 40, y + 80]],
    [[x, y - 40], [x + 40, y + 80]],
    [[x, y - 120], [x + 90, armY]],
    [[x, y - 120], [x - 70, y - 60]],
  ];
}
