/**
 * Piece 17: a fifteen-second animated logo made from a template, in my own colours.
 *
 * The template brings the timing, the holds and the camera. The mark is drawn here, in the
 * colours of a palette chosen from the library, so the film is the template's structure and my
 * own colours. The template's construction guides sit on a reference plane, which the light
 * table shows and an export never contains.
 *
 * Draft against the frozen test ids in docs/WAVE3.md; it moves into journeys/pieces when the
 * wave lands.
 */

import { readFile } from "node:fs/promises";
import { readGif } from "../lib/gif.mjs";
import { check, checkEqual } from "../lib/harness.mjs";

const hex = (color) =>
  `#${[color.r, color.g, color.b].map((part) => part.toString(16).padStart(2, "0")).join("")}`;

/** The mark's parts, as polylines in a 1920x1080 field. */
const PARTS = [
  // The ring.
  [
    [960, 300],
    [1180, 420],
    [1240, 660],
    [1100, 860],
    [820, 860],
    [680, 660],
    [740, 420],
    [960, 300],
  ],
  // The bar through it.
  [
    [620, 560],
    [1300, 560],
  ],
  // The dot.
  [
    [910, 700],
    [1010, 700],
  ],
  // The underline.
  [
    [700, 950],
    [1220, 950],
  ],
];

export default {
  name: "logo",
  piece: 17,

  async run(h) {
    await h.page.context().addInitScript(() => localStorage.setItem("pegbar.firstRunDone", "1"));
    await h.open();

    await h.press("templates");
    await h.press("template-logo-sting");
    await h.press("template-open");
    let film = await h.film();
    const scene = film.scenes[0];
    checkEqual(film.fps, 24, "the template plays at 24 frames a second");
    checkEqual(scene.length, 360, "the template is fifteen seconds long");
    check(
      scene.planes.some((plane) => plane.kind === "reference"),
      "the template's guides are on a reference plane, so they stay out of the export",
    );

    const plane = scene.planes.find((candidate) => candidate.kind !== "reference") ?? scene.planes[0];
    const exposures = plane.exposures.filter((exposure) => exposure.drawing !== null);
    check(exposures.length >= 2, `the template has drawings to draw on (${exposures.length})`);

    // My own colours: a palette from the library replaces the film's swatches.
    await h.press("palette-library");
    await h.press("palette-blueprint");
    film = await h.film();
    const colours = film.palette.swatches.map((swatch) => hex(swatch.color));
    check(colours.length >= 4, `the palette brought ${colours.length} colours`);

    await h.press("tool-pencil");
    await h.setSlider("brush-size", 18);
    for (let index = 0; index < exposures.length; index += 1) {
      await h.gotoFrame(exposures[index].start);
      await h.page.getByTestId("colour").fill(colours[index % colours.length]);
      await h.stroke(PARTS[index % PARTS.length], { steps: 3 });
      if (index === 0 || index === exposures.length - 1) await h.shot(`02-part-${index}`);
    }

    // The last frame carries the whole mark: pixels that are not the paper.
    await h.gotoFrame(scene.length - 1);
    const ink = await h.page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="light-table"]');
      const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      let n = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 200) continue;
        if (Math.abs(data[i] - 242) + Math.abs(data[i + 1] - 236) + Math.abs(data[i + 2] - 221) > 60) {
          n += 1;
        }
      }
      return n;
    });
    check(ink > 2000, `the finished mark has ink (${ink} pixels)`);

    await h.page.getByTestId("export-size").selectOption("0.5");
    const gif = await h.download(() => h.press("export-gif"), "logo.gif");
    const info = readGif(await readFile(gif));
    checkEqual(info.frameCount, scene.length, "the GIF has a frame per film frame");

    await h.shot("03-finished-logo");
    return {
      state: "good",
      notes: [
        `the template's ${scene.length} frames at ${film.fps} fps, drawn in ${colours.length} colours from the Blueprint palette`,
        `${exposures.length} drawings, one part each, and a GIF of ${info.frameCount} frames`,
      ],
    };
  },
};
