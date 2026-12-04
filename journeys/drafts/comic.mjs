/**
 * Piece 19: a four-panel comic strip that animates, published to the gallery.
 *
 * The template is a 2x2 page with the camera keyed to each panel in turn, and an exposure sheet
 * that alternates two drawings, so whatever panel the camera is on moves while the others stay
 * off screen. Each panel gets a figure on both drawings, the film is published, and the gallery
 * has to list it until the manage link takes it down again.
 *
 * Draft against the frozen test ids in docs/WAVE3.md; it moves into journeys/pieces when the
 * wave lands.
 */

import { check, checkEqual } from "../lib/harness.mjs";

/** The four panels of a 1920x1080 page, as centres. */
const PANELS = [
  [480, 270],
  [1440, 270],
  [480, 810],
  [1440, 810],
];

/** A figure for a panel: a body and a head, offset so the second drawing is a step to the right. */
function figure(panel, shift) {
  const [cx, cy] = PANELS[panel];
  const x = cx + shift;
  return [
    [
      [x, cy - 60],
      [x, cy + 70],
    ],
    [
      [x - 40, cy + 10],
      [x + 40, cy + 10],
    ],
    [
      [x - 30, cy + 70],
      [x - 50, cy + 130],
    ],
    [
      [x + 30, cy + 70],
      [x + 50, cy + 130],
    ],
    [
      [x - 28, cy - 100],
      [x, cy - 132],
      [x + 28, cy - 100],
      [x, cy - 68],
      [x - 28, cy - 100],
    ],
  ];
}

export default {
  name: "comic",
  piece: 19,
  browser: "chrome",

  async run(h) {
    await h.page.context().addInitScript(() => localStorage.setItem("pegbar.firstRunDone", "1"));
    await h.open();

    await h.press("templates");
    await h.press("template-comic-four-panel");
    await h.press("template-open");
    const film = await h.film();
    const scene = film.scenes[0];
    const keys = scene.camera.keys;
    check(keys.length >= 4, `the template keys the camera to each panel (${keys.length} keys)`);
    check(
      keys.every((key) => Math.abs(key.zoom - 2) < 0.01),
      "every key frames one panel at twice the field",
    );

    const plane = scene.planes.find((candidate) => candidate.kind !== "reference") ?? scene.planes[0];
    const drawings = [...new Set(plane.exposures.map((exposure) => exposure.drawing).filter((id) => id !== null))];
    check(drawings.length >= 2, `the sheet alternates drawings (${drawings.length})`);
    const firstFrameOf = new Map();
    for (const exposure of plane.exposures) {
      if (exposure.drawing !== null && !firstFrameOf.has(exposure.drawing)) {
        firstFrameOf.set(exposure.drawing, exposure.start);
      }
    }

    await h.page.getByTestId("film-title").fill("Four panels");
    await h.press("tool-pencil");
    await h.setSlider("brush-size", 12);
    await h.page.getByTestId("colour").fill("#1c1b18");
    for (let panel = 0; panel < PANELS.length; panel += 1) {
      for (let index = 0; index < drawings.length; index += 1) {
        await h.gotoFrame(firstFrameOf.get(drawings[index]));
        for (const polyline of figure(panel, index * 60)) await h.stroke(polyline, { steps: 3 });
      }
      if (panel === 0 || panel === PANELS.length - 1) await h.shot(`02-panel-${panel + 1}`);
    }

    // It animates: the first panel's figure is in a different place on the two drawings.
    const centroid = async (frame) => {
      await h.gotoFrame(frame);
      return h.page.evaluate(() => {
        const canvas = document.querySelector('[data-testid="light-table"]');
        const data = canvas.getContext("2d").getImageData(0, 0, 960, 540).data;
        let sum = 0;
        let n = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 200) continue;
          if (Math.abs(data[i] - 242) + Math.abs(data[i + 1] - 236) + Math.abs(data[i + 2] - 221) < 60) continue;
          const pixel = i / 4;
          sum += pixel % 960;
          n += 1;
        }
        return n === 0 ? -1 : sum / n;
      });
    };
    const a = await centroid(firstFrameOf.get(drawings[0]));
    const b = await centroid(firstFrameOf.get(drawings[1]));
    check(a >= 0 && b >= 0, "the first panel has ink on both drawings");
    check(Math.abs(a - b) > 20, `the first panel's figure moves between the drawings (${a.toFixed(0)} then ${b.toFixed(0)})`);

    // Publish it to the gallery.
    await h.press("publish");
    await h.page.getByTestId("publish-format").selectOption("mp4");
    await h.page.getByTestId("publish-listed").check();
    await h.press("publish-submit");
    await h.page.waitForFunction(
      () => (document.querySelector('[data-testid="publish-url"]')?.value ?? "") !== "",
      null,
      { timeout: 240_000 },
    );
    const url = await h.page.getByTestId("publish-url").inputValue();
    const gallery = `${new URL(url).origin}/gallery`;
    const listed = await (await fetch(gallery)).text();
    check(listed.includes("Four panels"), "the gallery lists the film");

    const view = await h.page.context().browser().newContext({ viewport: { width: 1280, height: 900 } });
    const page = await view.newPage();
    await page.goto(gallery, { waitUntil: "load" });
    await page.screenshot({ path: `${h.outDir}/03-gallery.png` });
    await view.close();

    // The manage link takes it down, and the gallery stops listing it.
    await h.press("publish-unpublish");
    await h.waitFor(
      async () => !(await (await fetch(gallery)).text()).includes("Four panels"),
      { timeout: 60_000, message: "the gallery still lists the film after unpublishing" },
    );

    return {
      state: "good",
      notes: [
        `four panels in a ${scene.length}-frame page, the camera keyed to each at twice the field`,
        `the first panel's figure moves from ${a.toFixed(0)} to ${b.toFixed(0)} px between the two drawings`,
        "published to the gallery, listed there, and taken down again by the manage link",
      ],
    };
  },
};
