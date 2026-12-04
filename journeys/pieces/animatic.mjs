/**
 * Piece 8: a twelve-panel storyboard that plays back as a silent animatic.
 *
 * Each panel is one drawing held for a second, so the film is a storyboard with timing: the
 * panels cut on the beat. The journey plays it and checks that the panels really change.
 */

import { Harness, check, checkEqual } from "../lib/harness.mjs";

const PANELS = 12;
const HOLD = 24;
const FRAMES = PANELS * HOLD;

/** A storyboard panel: a horizon, a sun and a building, each panel a little different. */
function panel(index) {
  const t = index / (PANELS - 1);
  const horizon = 620 - t * 240;
  const sun = { x: 260 + t * 1400, y: horizon - 120 - Math.sin(t * Math.PI) * 180 };
  const building = { x: 1300 - t * 900, w: 220, h: 300 + t * 120 };
  return [
    Harness.line(60, horizon, 1860, horizon, 12),
    Harness.circle(sun.x, sun.y, 70, 70, 24),
    Harness.line(building.x, horizon, building.x, horizon - building.h, 8),
    Harness.line(
      building.x + building.w,
      horizon,
      building.x + building.w,
      horizon - building.h,
      8,
    ),
    Harness.line(
      building.x,
      horizon - building.h,
      building.x + building.w,
      horizon - building.h,
      8,
    ),
    Harness.line(building.x, horizon - building.h / 2, building.x + building.w, horizon - building.h / 2, 6),
  ];
}

export default {
  name: "animatic",
  piece: 8,

  async run(h) {
    await h.open();
    await h.setSlider("brush-size", 10);
    await h.press("tool-pencil");
    await h.page.getByTestId("colour").fill("#1c1b18");

    for (let index = 0; index < PANELS; index += 1) {
      if (index > 0) await h.press("new-sheet");
      for (const stroke of panel(index)) await h.stroke(stroke, { steps: 2 });
      await h.hold(HOLD - 1);
      if (index === 0 || index === 6 || index === PANELS - 1) {
        await h.shot(`02-panel-${String(index + 1).padStart(2, "0")}`);
      }
    }

    const film = await h.film();
    const scene = film.scenes[0];
    checkEqual(film.drawings.length, PANELS, "twelve panels");
    checkEqual(scene.length, FRAMES, "twelve seconds at a second a panel");
    check(
      scene.planes[0].exposures.every((run) => run.len === HOLD),
      "every panel is held for a second",
    );

    // Every panel differs from the one before it.
    const signatures = [];
    for (let index = 0; index < PANELS; index += 1) {
      await h.gotoFrame(index * HOLD);
      const signature = await h.page.evaluate(() => {
        const canvas = document.querySelector('[data-testid="light-table"]');
        const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
        let sum = 0;
        let count = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] > 200 && data[i] < 60) {
            sum += i;
            count += 1;
          }
        }
        return `${count}:${sum}`;
      });
      signatures.push(signature);
    }
    for (let index = 1; index < signatures.length; index += 1) {
      check(
        signatures[index] !== signatures[index - 1],
        `panel ${index + 1} differs from panel ${index}`,
      );
    }
    h.note("every panel is a different drawing");

    // Play it through and catch three panels.
    await h.gotoFrame(0);
    await h.press("play");
    const seen = new Set();
    for (let sample = 0; sample < 6; sample += 1) {
      await h.page.waitForTimeout(2000);
      const frame = (await h.state()).frame;
      seen.add(Math.floor(frame / HOLD));
    }
    await h.press("play");
    check(seen.size >= 4, `playback moved through ${seen.size} panels`);
    h.note(`playback moved through ${seen.size} panels in twelve seconds`);

    await h.gotoFrame(0);
    await h.shot("03-studio");

    return {
      state: "good",
      notes: [
        `${PANELS} panels, ${FRAMES} frames, a second each`,
        `playback moved through ${seen.size} panels`,
        "silent, as an animatic is",
      ],
    };
  },
};
