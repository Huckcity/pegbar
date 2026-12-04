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

    await h.openTemplate("comic-four-panel");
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

    // It animates: between the two drawings the first panel's figure is in a different place. The
    // light table shows the camera's view, so while the camera sits on the first panel the whole
    // canvas is that panel; and it shows the template's panel frames and the neighbouring drawings
    // as ghosts, so switch the ghosts off and measure the ink that changed rather than all of it.
    if ((await h.state()).onion) await h.press("onion");
    await h.gotoFrame(firstFrameOf.get(drawings[0]));
    await h.page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="light-table"]');
      window.__panel = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    });
    await h.gotoFrame(firstFrameOf.get(drawings[1]));
    const moved = await h.page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="light-table"]');
      const now = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      const before = window.__panel;
      const isInk = (data, i) =>
        data[i + 3] >= 200 &&
        Math.abs(data[i] - 242) + Math.abs(data[i + 1] - 236) + Math.abs(data[i + 2] - 221) > 60;
      let addedSum = 0;
      let added = 0;
      let removedSum = 0;
      let removed = 0;
      for (let i = 0; i < now.length; i += 4) {
        const x = (i / 4) % canvas.width;
        const inkNow = isInk(now, i);
        const inkBefore = isInk(before, i);
        if (inkNow && !inkBefore) {
          addedSum += x;
          added += 1;
        } else if (inkBefore && !inkNow) {
          removedSum += x;
          removed += 1;
        }
      }
      return {
        added,
        removed,
        addedMean: added === 0 ? -1 : addedSum / added,
        removedMean: removed === 0 ? -1 : removedSum / removed,
      };
    });
    const a = moved.removedMean;
    const b = moved.addedMean;
    check(
      moved.added > 200 && moved.removed > 200,
      `the first panel changes between the drawings (${moved.added} pixels in, ${moved.removed} out)`,
    );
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
