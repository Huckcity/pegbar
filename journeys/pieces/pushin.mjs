/**
 * Piece 9: a thirty-second title sequence with a camera push-in over three planes.
 *
 * Three planes sit at different depths, so the same camera move carries them differently: the
 * title in front grows fastest, the hill behind it slower, the horizon slowest. The film is one
 * drawing per plane, held for the whole thirty seconds, and the camera pushes in over all of it.
 */

import { readFile } from "node:fs/promises";
import { Harness, check, checkEqual } from "../lib/harness.mjs";
import { readGif } from "../lib/gif.mjs";

const SECONDS = 30;
const FPS = 24;
const FRAMES = SECONDS * FPS;

export default {
  name: "pushin",
  piece: 9,

  async run(h) {
    await h.open();
    await h.press("tool-pencil");

    // The title, on the plane the film starts with.
    await h.setSlider("brush-size", 12);
    await h.page.getByTestId("colour").fill("#1c1b18");
    for (const polyline of TITLE) {
      await h.stroke(polyline, { steps: 3 });
    }
    await h.hold(FRAMES - 1);

    // A hill on a second plane, further away.
    await h.addPlane();
    await h.setSlider("brush-size", 16);
    await h.page.getByTestId("colour").fill("#4a6b53");
    await h.stroke(HILL, { steps: 6 });
    await h.hold(FRAMES - 1);

    // A horizon and a sun on the third, furthest away.
    await h.addPlane();
    await h.setSlider("brush-size", 10);
    await h.page.getByTestId("colour").fill("#b3543a");
    await h.stroke(HORIZON, { steps: 4 });
    await h.stroke(SUN, { steps: 6 });
    await h.hold(FRAMES - 1);

    const film = await h.film();
    const scene = film.scenes[0];
    checkEqual(scene.planes.length, 3, "three planes");
    checkEqual(scene.length, FRAMES, "thirty seconds at twenty-four frames a second");
    check(
      scene.planes.every((plane) => plane.exposures.length === 1 && plane.exposures[0].len === FRAMES),
      "each plane holds one drawing for the whole film",
    );

    // The camera: home on the first frame, pushed in on the last.
    await h.gotoFrame(0);
    await h.setSliderByLabel("Camera zoom on this frame", 0.25);
    await h.press("camera-key");
    await h.gotoFrame(FRAMES - 1);
    await h.setSliderByLabel("Camera zoom on this frame", 0.75);
    await h.press("camera-key");
    await h.page.getByLabel("How the camera travels into this key").selectOption("linear");

    const keyed = (await h.film()).scenes[0].camera.keys;
    checkEqual(keyed.length, 2, "two camera keys");
    check(keyed[0].zoom < keyed[1].zoom, `the camera pushes in: ${keyed[0].zoom} to ${keyed[1].zoom}`);
    check(keyed[1].frame === FRAMES - 1, "the push ends on the last frame");

    // The title really grows on screen between the first and the last frame.
    const extent = () =>
      h.page.evaluate(() => {
        const canvas = document.querySelector('[data-testid="light-table"]');
        const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
        let minX = canvas.width;
        let maxX = -1;
        let count = 0;
        for (let y = 0; y < canvas.height; y += 1) {
          for (let x = 0; x < canvas.width; x += 1) {
            const i = (y * canvas.width + x) * 4;
            if (data[i + 3] > 200 && data[i] < 60 && data[i + 1] < 60 && data[i + 2] < 60) {
              count += 1;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
            }
          }
        }
        return { count, width: maxX < 0 ? 0 : maxX - minX + 1 };
      });
    await h.gotoFrame(0);
    const first = await extent();
    await h.gotoFrame(FRAMES - 1);
    const last = await extent();
    check(first.count > 0 && last.count > 0, "the title is on screen at both ends");
    check(
      last.width > first.width * 1.15,
      `the title grows as the camera pushes in: ${first.width}px wide, then ${last.width}px`,
    );
    h.note(`the title is ${first.width}px wide at the start and ${last.width}px at the end`);

    await h.shot("01-first-frame");
    await h.gotoFrame(Math.floor(FRAMES / 2));
    await h.shot("02-mid-push");
    await h.gotoFrame(FRAMES - 1);
    await h.shot("03-last-frame");

    await h.press("play");
    await h.page.waitForTimeout(900);
    check((await h.state()).playing, "playback started");
    await h.shot("04-playing");
    await h.press("play");

    await h.page.getByTestId("export-size").selectOption("0.5");
    const gif = await h.download(() => h.press("export"), "pushin.gif");
    const info = readGif(await readFile(gif));
    checkEqual(info.frameCount, FRAMES, "the GIF has a frame per film frame");
    check(
      Math.abs(info.durationMs - SECONDS * 1000) <= 20,
      `the GIF lasts ${info.durationMs}ms against ${SECONDS * 1000}ms`,
    );
    h.note(`GIF ${info.width}x${info.height}, ${info.frameCount} frames, ${info.durationMs}ms`);

    return {
      state: "good",
      notes: [
        `${FRAMES} frames: three planes, one drawing each, held for thirty seconds`,
        `the camera pushes from ${Math.round(keyed[0].zoom * 100)}% to ${Math.round(keyed[1].zoom * 100)}%`,
        `the title grows from ${first.width}px to ${last.width}px wide on screen`,
      ],
    };
  },
};

/** "FILM" in block strokes, in the middle of a 1920x1080 field. */
const TITLE = [
  [[560, 420], [560, 660]],
  [[560, 420], [700, 420]],
  [[560, 540], [680, 540]],
  [[760, 420], [760, 660]],
  [[840, 420], [840, 660]],
  [[920, 660], [920, 420], [1010, 560], [1100, 420], [1100, 660]],
  [[1180, 420], [1180, 660]],
  [[1180, 420], [1240, 420], [1290, 470], [1290, 520], [1240, 540], [1180, 540]],
  [[1180, 540], [1250, 540], [1300, 590], [1300, 620], [1250, 660], [1180, 660]],
];

/** A hill across the lower half of the field. */
const HILL = [[80, 820], [400, 700], [760, 760], [1100, 640], [1500, 740], [1840, 690]];

/** A horizon line and a sun. */
const HORIZON = [[0, 380], [1920, 380]];
const SUN = [
  [1400, 200],
  [1440, 160],
  [1500, 150],
  [1540, 190],
  [1530, 250],
  [1470, 270],
  [1410, 250],
  [1400, 200],
];
