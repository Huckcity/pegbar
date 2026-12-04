/**
 * Piece 12: a paper cut-out scene. A background is painted once and held, a cut-out figure walks
 * in on twos and stops, and a camera zoomed to 150% pans across the whole thing in four seconds.
 *
 * The pan is what the piece is for: the background is a single drawing, so nothing in it changes
 * between frames, and the only thing that can move it across the frame is the camera.
 */

import { readFile } from "node:fs/promises";
import { Harness, check, checkEqual } from "../lib/harness.mjs";
import { readGif } from "../lib/gif.mjs";

const FRAMES = 96;
const POSES = 24;
const ZOOM = 1.5;
const PAN_FROM = 800;
const PAN_TO = 1120;

export default {
  name: "cutout",
  piece: 12,

  async run(h) {
    await h.open();
    await h.press("tool-pencil");

    // The cut-out figure first, on the plane the film starts with: twenty-four poses on twos,
    // walking in from the left.
    await h.setSlider("brush-size", 10);
    await h.page.getByTestId("colour").fill("#1c1b18");
    for (let pose = 0; pose < POSES; pose += 1) {
      if (pose > 0) await h.press("new-sheet");
      for (const polyline of figure(240 + pose * 26, pose % 2 === 0 ? 26 : 12)) {
        await h.stroke(polyline, { steps: 3 });
      }
      await h.hold(1);
    }
    // It stops mid-walk and stays where it stopped for the rest of the film.
    await h.hold(FRAMES - POSES * 2);

    // The background on a second plane, which lands behind the figure: painted once, held.
    await h.addPlane();
    await h.gotoFrame(0);
    await h.setSlider("brush-size", 18);
    await h.page.getByTestId("colour").fill("#5b7a8c");
    await h.stroke(HORIZON, { steps: 6 });
    await h.page.getByTestId("colour").fill("#4a6b53");
    await h.stroke(HILL_FAR, { steps: 8 });
    await h.stroke(HILL_NEAR, { steps: 8 });
    await h.page.getByTestId("colour").fill("#b3543a");
    await h.stroke(SUN, { steps: 6 });
    await h.hold(FRAMES - 1);

    const film = await h.film();
    const scene = film.scenes[0];
    checkEqual(scene.planes.length, 2, "a figure plane and a background plane");
    checkEqual(scene.length, FRAMES, "four seconds at twenty-four frames a second");
    checkEqual(film.drawings.length, POSES + 1, "twenty-four poses and one background");
    const background = scene.planes[1];
    checkEqual(background.exposures.length, 1, "the background is one drawing");
    checkEqual(background.exposures[0].len, FRAMES, "the background is held for the whole film");
    const figurePlane = scene.planes[0];
    checkEqual(figurePlane.exposures.length, POSES, "one exposure per pose");
    checkEqual(
      figurePlane.exposures[figurePlane.exposures.length - 1].len,
      FRAMES - (POSES - 1) * 2,
      "the last pose is held to the end of the film",
    );

    // The camera: zoomed in on the first frame, panned right on the last.
    const zoom = h.page.getByLabel("Camera zoom on this frame");
    const min = Number(await zoom.getAttribute("min"));
    const max = Number(await zoom.getAttribute("max"));
    await h.gotoFrame(0);
    await h.setSliderByLabel("Camera zoom on this frame", (ZOOM - min) / (max - min));
    await h.setSliderByLabel("Camera centre across", PAN_FROM / 1920);
    await h.gotoFrame(FRAMES - 1);
    await h.setSliderByLabel("Camera centre across", PAN_TO / 1920);
    await h.page.getByLabel("How the camera travels into this key").selectOption("linear");

    const keys = (await h.film()).scenes[0].camera.keys;
    checkEqual(keys.length, 2, "two camera keys");
    check(
      Math.abs(keys[0].zoom - ZOOM) < 0.11,
      `the camera is zoomed to 150% (it is at ${Math.round(keys[0].zoom * 100)}%)`,
    );
    check(
      keys[1].x - keys[0].x > 200,
      `the camera pans right (${Math.round(keys[0].x)} px to ${Math.round(keys[1].x)} px)`,
    );
    // At 150% the view is 1280 field pixels wide, so a centre outside 640..1280 would show the
    // edge of the field.
    check(
      keys[0].x >= 640 && keys[1].x <= 1280,
      "the view stays inside the field for the whole pan",
    );

    // The sun is part of the background, so it can only move because the camera does.
    await h.gotoFrame(0);
    const start = await sunCentre(h);
    await h.gotoFrame(FRAMES - 1);
    const end = await sunCentre(h);
    check(start.count > 0 && end.count > 0, "the sun is on screen at both ends of the pan");
    check(
      start.centre - end.centre > 100,
      `the background slides left as the camera pans right (the sun moves ${Math.round(start.centre - end.centre)} px)`,
    );
    h.note(`the sun moves ${Math.round(start.centre - end.centre)}px across the frame during the pan`);

    await h.gotoFrame(0);
    await h.shot("01-start");
    await h.gotoFrame(Math.floor(FRAMES / 2));
    await h.shot("02-middle");
    await h.gotoFrame(FRAMES - 1);
    await h.shot("03-end");

    await h.press("play");
    await h.page.waitForTimeout(900);
    check((await h.state()).playing, "playback started");
    await h.shot("04-playing");
    await h.press("play");

    await h.page.getByTestId("export-size").selectOption("0.5");
    const gif = await h.download(() => h.press("export"), "cutout.gif");
    const info = readGif(await readFile(gif));
    checkEqual(info.frameCount, FRAMES, "the GIF has a frame per film frame");
    h.note(`GIF ${info.width}x${info.height}, ${info.frameCount} frames`);

    return {
      state: "good",
      notes: [
        `${FRAMES} frames: a background held for the film, a figure of ${POSES} poses on twos`,
        `the camera pans from ${Math.round(keys[0].x)} px to ${Math.round(keys[1].x)} px at ${Math.round(keys[0].zoom * 100)}%`,
        `the background slides ${Math.round(start.centre - end.centre)}px across the frame`,
      ],
    };
  },
};

/** Where the sun's ink sits on the light table, in canvas pixels. */
function sunCentre(h) {
  return h.page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="light-table"]');
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    let minX = canvas.width;
    let maxX = -1;
    let count = 0;
    for (let y = 0; y < canvas.height; y += 1) {
      for (let x = 0; x < canvas.width; x += 1) {
        const i = (y * canvas.width + x) * 4;
        // The sun's red-brown ink, at full strength so the faint onion skin does not count.
        if (data[i + 3] > 200 && data[i] > 150 && data[i + 1] < 110 && data[i + 2] < 90) {
          count += 1;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
    }
    return { count, centre: count > 0 ? (minX + maxX) / 2 : -1 };
  });
}

/** One pose of the cut-out figure, standing at x with its legs apart by stride. */
function figure(x, stride) {
  const y = 620;
  return [
    // The body.
    [[x, y - 150], [x, y - 40]],
    // The head, a cut-out box.
    [
      [x - 30, y - 190],
      [x + 30, y - 190],
      [x + 30, y - 150],
      [x - 30, y - 150],
      [x - 30, y - 190],
    ],
    // The legs.
    [[x, y - 40], [x - stride, y + 60]],
    [[x, y - 40], [x + stride, y + 60]],
    // The arms.
    [[x, y - 120], [x - 50, y - 80]],
    [[x, y - 120], [x + 50, y - 80]],
  ];
}

/** The background: a horizon, two hills and a sun across the whole field. */
const HORIZON = [[0, 620], [1920, 620]];
const HILL_FAR = [[0, 690], [400, 650], [900, 670], [1300, 630], [1920, 660]];
const HILL_NEAR = [[0, 780], [300, 720], [700, 760], [1100, 680], [1500, 740], [1920, 700]];
const SUN = Harness.circle(1500, 300, 90, 90, 30);
