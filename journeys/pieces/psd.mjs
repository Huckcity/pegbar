/**
 * Piece 15: a film exported as a layered PSD that opens with its planes intact.
 *
 * Two planes, with two channels on the front one, are exported as a Photoshop document at field
 * size. The file is read the way Photoshop's panel reads it: the layer count in its header. Then
 * it is opened again in a clean studio, the way a person would open it, and the film that comes
 * back has the same planes, the same drawings on them, and the same picture on the light table.
 */

import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Harness, check, checkEqual } from "../lib/harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");

export default {
  name: "psd",
  piece: 15,

  async run(h) {
    await h.open();
    await h.press("tool-pencil");

    // The front plane: a pencil outline on the pencil channel, a coloured scarf on the ink one.
    await h.setSlider("brush-size", 10);
    await h.page.getByTestId("colour").fill("#1c1b18");
    for (const polyline of FIGURE) await h.stroke(polyline, { steps: 3 });
    await h.press("channel-ink");
    await h.setSlider("brush-size", 24);
    await h.page.getByTestId("colour").fill("#b3543a");
    await h.stroke(SCARF, { steps: 4 });

    // A hill behind it, on a second plane.
    await h.addPlane();
    await h.gotoFrame(0);
    await h.press("channel-pencil");
    await h.setSlider("brush-size", 18);
    await h.page.getByTestId("colour").fill("#4a6b53");
    await h.stroke(HILL, { steps: 8 });

    const before = await h.film();
    const planes = before.scenes[0].planes;
    checkEqual(planes.length, 2, "two planes");
    checkEqual(before.drawings.length, 2, "a drawing on each plane");
    const pictureBefore = await tablePicture(h);
    await h.shot("01-before-export");

    // A field-size export is 1080 pixels high and the free tier allows 720, so the piece is
    // proven at field size with a key and at half size without one.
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

    await h.page.getByTestId("export-format").selectOption("psd");
    await h.page.getByTestId("export-size").selectOption(key ? "1" : "0.5");
    const path = await h.download(() => h.press("export"), "film.psd");
    const bytes = await readFile(path);
    const header = readPsd(bytes);
    checkEqual(header.signature, "8BPS", "the file is a Photoshop document");
    checkEqual(header.width, expected[0], `the PSD is ${expected[0]} wide`);
    checkEqual(header.height, expected[1], `the PSD is ${expected[1]} high`);
    check(header.layers >= 3, `the PSD is layered (${header.layers} layers)`);
    h.note(`PSD ${header.width}x${header.height} with ${header.layers} layers, ${bytes.length} bytes`);

    // Open it again in a clean studio, the way a person would.
    const context = await h.page.context().browser().newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
      deviceScaleFactor: 1,
    });
    const fresh = new Harness(await context.newPage(), h.outDir, h.baseUrl);
    await fresh.open();
    await fresh.importImage(path);
    await fresh.page.waitForFunction(
      (expected) => window.__pegbar.state().film.drawings.length >= expected,
      before.drawings.length,
      { timeout: 30_000 },
    );

    const after = await fresh.film();
    for (const original of planes) {
      const imported = after.scenes[0].planes.find((plane) => plane.name === original.name);
      check(Boolean(imported), `the plane "${original.name}" came back`);
      if (imported) {
        checkEqual(
          imported.exposures.length,
          original.exposures.length,
          `"${original.name}" opens with the same number of exposures`,
        );
      }
    }
    // The picture can only be compared when the export was the field's size: a half-size document
    // comes back as drawings smaller than the field.
    let apart = 0;
    let scale = 1;
    if (key) {
      const pictureAfter = await tablePicture(fresh);
      apart = difference(pictureBefore.cells, pictureAfter.cells);
      scale = total(pictureBefore.cells);
      check(
        apart <= 0.01 * scale,
        `the picture is the same after the round trip (${apart.toFixed(0)} of ${scale.toFixed(0)} units apart)`,
      );
    } else {
      h.note("the picture was not compared: a half-size document comes back smaller than the field");
    }
    await fresh.shot("02-after-import");
    await context.close();

    return {
      state: key ? "good" : "rough",
      notes: [
        `two planes, two channels on the front one, exported as a ${header.width}x${header.height} PSD with ${header.layers} layers`,
        "opened in a clean studio: both planes came back with their exposures",
        key
          ? `the picture matches to ${((apart / scale) * 100).toFixed(3)}%`
          : "the field-size round trip needs a Pro key: set PEGBAR_LICENCE_KEY to prove it",
      ],
    };
  },
};

/** The sandbox Pro key, if this machine has one. */
function sandboxKey() {
  const path = join(root, "publish", ".sandbox", "pro.key");
  return existsSync(path) ? readFileSync(path, "utf8").trim() : "";
}

/**
 * The head of a Photoshop document: its signature, size, channel count and layer count. The
 * layer count lives past the colour mode data and the image resources, in the layer information
 * block, and is negative when the first alpha channel carries the transparency.
 */
function readPsd(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const channels = view.getUint16(12);
  const height = view.getUint32(14);
  const width = view.getUint32(18);
  let offset = 26;
  offset += 4 + view.getUint32(offset); // colour mode data
  offset += 4 + view.getUint32(offset); // image resources
  const layerAndMask = view.getUint32(offset);
  offset += 4;
  let layers = 0;
  if (layerAndMask > 0) {
    const layerInfo = view.getUint32(offset);
    offset += 4;
    if (layerInfo > 0) layers = Math.abs(view.getInt16(offset));
  }
  return { signature, channels, width, height, layers };
}

/** The light table's picture as coarse luminance columns, so two studios can be compared. */
function tablePicture(h) {
  return h.page.evaluate(() => {
    const table = document.querySelector('[data-testid="light-table"]');
    const canvas = document.createElement("canvas");
    canvas.width = 960;
    canvas.height = 540;
    const context = canvas.getContext("2d");
    context.drawImage(table, 0, 0, canvas.width, canvas.height);
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const cells = [];
    for (let cell = 0; cell < 80; cell += 1) {
      let sum = 0;
      for (let y = 0; y < canvas.height; y += 1) {
        for (let x = cell * 12; x < cell * 12 + 12; x += 1) {
          const i = (y * canvas.width + x) * 4;
          sum += data[i] + data[i + 1] + data[i + 2];
        }
      }
      cells.push(sum);
    }
    return { cells };
  });
}

function difference(left, right) {
  let total = 0;
  for (let index = 0; index < left.length; index += 1) total += Math.abs(left[index] - right[index]);
  return total;
}

function total(cells) {
  return cells.reduce((sum, value) => sum + value, 0);
}

/** A standing figure, drawn as a cut-out outline. */
const FIGURE = [
  [[900, 380], [900, 700]],
  [[860, 340], [940, 340], [940, 380], [860, 380], [860, 340]],
  [[900, 700], [850, 860]],
  [[900, 700], [950, 860]],
  [[900, 460], [820, 560]],
  [[900, 460], [980, 560]],
];

/** A scarf across the figure's neck, on the second channel. */
const SCARF = [[840, 400], [960, 400], [990, 470]];

/** A hill behind the figure. */
const HILL = [[0, 900], [400, 820], [900, 860], [1400, 800], [1920, 850]];
