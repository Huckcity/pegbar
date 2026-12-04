/**
 * Piece 7: a pencil test made from scans of paper drawings.
 *
 * The journey makes the scans itself, standing in for a scanner: pencil lines on paper, saved as
 * PNGs and zipped, exactly as a scanner's software would hand them over. The application imports
 * the zip as a run of drawings, and the journey flips them and exports a GIF.
 */

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { Harness, check, checkEqual } from "../lib/harness.mjs";

const run = promisify(execFile);

const SCANS = 12;
const WIDTH = 960;
const HEIGHT = 540;

/** A minimal PNG writer: 8-bit RGBA, no interlacing. */
function png(width, height, rgba) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Draw a soft pencil line into an RGBA buffer. */
function pencil(rgba, x0, y0, x1, y1, thickness, shade) {
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - thickness));
  const maxX = Math.min(WIDTH - 1, Math.ceil(Math.max(x0, x1) + thickness));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - thickness));
  const maxY = Math.min(HEIGHT - 1, Math.ceil(Math.max(y0, y1) + thickness));
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lengthSquared = dx * dx + dy * dy || 1;
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / lengthSquared));
      const distance = Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy));
      const cover = Math.max(0, 1 - distance / thickness);
      if (cover <= 0) continue;
      const i = (y * WIDTH + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        rgba[i + c] = Math.round(rgba[i + c] * (1 - cover) + shade[c] * cover);
      }
    }
  }
}

/** One scanned sheet: a ball at a height, with a ground line. */
function scan(index) {
  const rgba = Buffer.alloc(WIDTH * HEIGHT * 4);
  for (let i = 0; i < WIDTH * HEIGHT; i += 1) {
    rgba[i * 4] = 244;
    rgba[i * 4 + 1] = 240;
    rgba[i * 4 + 2] = 230;
    rgba[i * 4 + 3] = 255;
  }
  const graphite = [52, 50, 48];
  const t = index / SCANS;
  const height = 200 * Math.abs(Math.sin(Math.PI * t));
  const cx = 480;
  const cy = 400 - height;
  // A ground line and a ball, as a scanner would see them.
  pencil(rgba, 60, 430, 900, 430, 3, graphite);
  for (let step = 0; step < 48; step += 1) {
    const a = (step / 48) * Math.PI * 2;
    const b = ((step + 1) / 48) * Math.PI * 2;
    pencil(
      rgba,
      cx + Math.cos(a) * 70,
      cy + Math.sin(a) * 70,
      cx + Math.cos(b) * 70,
      cy + Math.sin(b) * 70,
      4,
      graphite,
    );
  }
  return png(WIDTH, HEIGHT, rgba);
}

export default {
  name: "scans",
  piece: 7,

  async run(h) {
    await h.open();

    // Make the scans and zip them, the way a scanner's software would.
    const paths = [];
    for (let index = 0; index < SCANS; index += 1) {
      const path = await h.write(`scan_${String(index + 1).padStart(3, "0")}.png`, scan(index));
      paths.push(path);
    }
    const zipPath = `${h.outDir}/scans.zip`;
    await run("python3", [
      "-c",
      "import sys, zipfile, os\nz = zipfile.ZipFile(sys.argv[1], 'w')\nfor p in sys.argv[2:]:\n    z.write(p, arcname=os.path.basename(p))\nz.close()",
      zipPath,
      ...paths,
    ]);
    h.note(`${SCANS} scans written and zipped`);

    await h.importSequence(zipPath);
    await h.page.waitForFunction(
      (expected) => window.__pegbar.state().film.drawings.length === expected,
      SCANS,
      { timeout: 30_000 },
    );

    const film = await h.film();
    const scene = film.scenes[0];
    checkEqual(film.drawings.length, SCANS, "one drawing per scan");
    const plane = scene.planes[scene.planes.length - 1];
    checkEqual(plane.exposures.length, SCANS, "one run per scan");
    check(
      plane.exposures.every((run) => run.len === 2),
      "each scan is held for two frames",
    );
    checkEqual(scene.length, SCANS * 2, "twenty-four frames");
    h.note(`imported ${SCANS} scans as ${scene.length} frames on twos`);

    // The imported drawings really carry the scans' pixels.
    await h.gotoFrame(0);
    const lit = await h.page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="light-table"]');
      const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      let paper = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 230 && data[i + 1] > 225 && data[i + 2] > 215) paper += 1;
      }
      return paper;
    });
    check(lit > 100_000, `the scan's paper is on the light table (${lit} paper pixels)`);

    await h.shot("02-first-scan");
    await h.press("play");
    await h.page.waitForTimeout(700);
    await h.shot("03-playing");
    await h.press("play");

    await h.page.getByTestId("export-size").selectOption("0.5");
    const gif = await h.download(() => h.press("export-gif"), "scans.gif");
    const bytes = await readFile(gif);
    checkEqual(bytes.subarray(0, 6).toString("latin1"), "GIF89a", "the export is a GIF");
    const probe = await run("ffprobe", [
      "-v",
      "error",
      "-count_frames",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=nb_read_frames",
      "-of",
      "csv=p=0",
      gif,
    ]);
    checkEqual(Number(probe.stdout.trim()), scene.length, "the GIF has a frame per film frame");

    await h.gotoFrame(scene.length - 1);
    await h.shot("04-last-scan");
    await h.shot("05-studio");

    return {
      state: "good",
      notes: [
        `${SCANS} scans imported as a run of drawings on twos`,
        `GIF with ${probe.stdout.trim()} frames`,
        "the scans are made by the journey, standing in for a scanner",
      ],
    };
  },
};
