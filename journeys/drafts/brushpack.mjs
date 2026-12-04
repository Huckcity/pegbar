/**
 * Piece 21: a brush pack I made, exported, and opened in another project.
 *
 * A brush is made in the brush editor and saved, the person's brushes are exported as a pack,
 * another project is opened, the pack is imported there, and a line is drawn with the brush that
 * came out of it.
 *
 * Draft against the frozen test ids in docs/WAVE3.md; it moves into journeys/pieces when the
 * wave lands.
 */

import { readFile } from "node:fs/promises";
import { readGif } from "../lib/gif.mjs";
import { listZip, readZipEntry } from "../lib/zip.mjs";
import { check, checkEqual } from "../lib/harness.mjs";

const BRUSH_NAME = "Chalk line";
const BRUSH_SLUG = "brush-chalk-line";

/** Set an input's value the way a person would, so React sees the change. */
async function setParam(h, testId, value) {
  await h.page.getByTestId(testId).evaluate((element, next) => {
    const proto =
      element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    setter?.call(element, String(next));
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
}

export default {
  name: "brushpack",
  piece: 21,

  async run(h) {
    await h.page.context().addInitScript(() => localStorage.setItem("pegbar.firstRunDone", "1"));
    await h.open();

    // Make a brush.
    await h.press("brush-editor");
    await h.page.getByTestId("brush-name").fill(BRUSH_NAME);
    await setParam(h, "brush-param-size", 30);
    await setParam(h, "brush-param-scatter", 0.4);
    await setParam(h, "brush-param-opacity", 0.7);
    await h.press("brush-save");
    await h.page.getByTestId(BRUSH_SLUG).waitFor({ timeout: 15_000 });
    const made = await h.state();
    checkEqual(made.brush.name, BRUSH_NAME, "the saved brush is the active one");

    // Export it as a pack.
    const zipPath = await h.download(() => h.press("pack-export"), "my-brushes.zip");
    const zip = await readFile(zipPath);
    const entries = listZip(zip);
    const manifest = entries.find((entry) => entry.name === "pack.json");
    check(manifest, `the pack carries its manifest (${entries.map((entry) => entry.name).join(", ")})`);
    const pack = JSON.parse(readZipEntry(zip, manifest).toString("utf8"));
    checkEqual(pack.format, 1, "the pack format is 1");
    check(pack.brushes.length >= 1, "the pack lists a brush");
    const brushFile = entries.find((entry) => entry.name === pack.brushes[0]);
    check(brushFile, "the pack's brush file is in the zip");
    const brush = JSON.parse(readZipEntry(zip, brushFile).toString("utf8"));
    checkEqual(brush.name, BRUSH_NAME, "the pack's brush is the one that was saved");

    // Another project.
    await h.press("templates");
    await h.press("template-bouncing-ball");
    await h.press("template-open");
    const before = await h.state();
    check(before.brush.name !== BRUSH_NAME, "the other project starts on a different brush");

    // Import the pack there and draw with it.
    await h.page.getByTestId("pack-file").setInputFiles(zipPath);
    await h.press("pack-import");
    await h.page.getByTestId(BRUSH_SLUG).waitFor({ timeout: 15_000 });
    await h.press(BRUSH_SLUG);
    const after = await h.state();
    checkEqual(after.brush.name, BRUSH_NAME, "the imported brush is the active one");
    checkEqual(after.brush.size, 30, "the imported brush kept its size");
    check(Math.abs(after.brush.scatter - 0.4) < 0.01, "the imported brush kept its scatter");

    const film = await h.film();
    const scene = film.scenes[0];
    const plane = scene.planes.find((candidate) => candidate.kind !== "reference") ?? scene.planes[0];
    const first = plane.exposures.find((exposure) => exposure.drawing !== null);
    await h.gotoFrame(first.start);
    await h.press("tool-pencil");
    await h.stroke(
      [
        [640, 300],
        [960, 360],
        [1280, 300],
      ],
      { steps: 4 },
    );
    await h.shot("02-drawn-with-the-pack-brush");
    const ink = await h.page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="light-table"]');
      const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      let n = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 200) continue;
        if (Math.abs(data[i] - 242) + Math.abs(data[i + 1] - 236) + Math.abs(data[i + 2] - 221) > 60) n += 1;
      }
      return n;
    });
    check(ink > 1000, `the imported brush draws (${ink} pixels)`);

    await h.page.getByTestId("export-size").selectOption("0.5");
    const gif = await h.download(() => h.press("export-gif"), "brushpack.gif");
    const info = readGif(await readFile(gif));
    checkEqual(info.frameCount, scene.length, "the GIF has a frame per film frame");

    return {
      state: "good",
      notes: [
        `a brush made in the editor, exported as a pack of ${pack.brushes.length} brush and imported into another project`,
        `the imported brush kept its size and scatter and drew ${ink} pixels`,
        `the other project exported ${info.frameCount} frames`,
      ],
    };
  },
};
