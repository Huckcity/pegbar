/**
 * Piece 4: a hand-lettered title card that writes itself on over two seconds.
 *
 * Each letter is drawn on a copy of the sheet before it, so the word builds up stroke by stroke.
 * Eight letters held for six frames each is forty-eight frames, which is two seconds.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Harness, check, checkEqual } from "../lib/harness.mjs";

const run = promisify(execFile);

/** The word, as strokes in a 1920x1080 field. Each letter is a list of polylines. */
const LETTERS = {
  P: [
    [
      [620, 300],
      [620, 760],
    ],
    [
      [620, 300],
      [760, 300],
      [800, 360],
      [800, 440],
      [760, 500],
      [620, 500],
    ],
  ],
  E: [
    [
      [900, 300],
      [900, 760],
    ],
    [
      [900, 300],
      [1040, 300],
    ],
    [
      [900, 520],
      [1010, 520],
    ],
    [
      [900, 760],
      [1040, 760],
    ],
  ],
  G: [
    [
      [1300, 340],
      [1240, 300],
      [1170, 300],
      [1120, 360],
      [1120, 700],
      [1170, 760],
      [1260, 760],
      [1300, 700],
      [1300, 540],
      [1230, 540],
    ],
  ],
  B: [
    [
      [1420, 300],
      [1420, 760],
    ],
    [
      [1420, 300],
      [1540, 300],
      [1570, 350],
      [1570, 450],
      [1540, 510],
      [1420, 510],
    ],
    [
      [1540, 510],
      [1580, 570],
      [1580, 700],
      [1540, 760],
      [1420, 760],
    ],
  ],
  A: [
    [
      [660, 760],
      [760, 300],
      [860, 760],
    ],
    [
      [700, 600],
      [820, 600],
    ],
  ],
  R: [
    [
      [980, 760],
      [980, 300],
    ],
    [
      [980, 300],
      [1100, 300],
      [1130, 350],
      [1130, 450],
      [1100, 510],
      [980, 510],
    ],
    [
      [1060, 510],
      [1140, 760],
    ],
  ],
};

const WORD = "PEGBAR";
const HOLD = 6;

export default {
  name: "title",
  piece: 4,

  async run(h) {
    await h.open();
    await h.setSlider("brush-size", 14);
    await h.press("tool-pencil");
    await h.page.getByTestId("colour").fill("#1c1b18");

    for (let index = 0; index < WORD.length; index += 1) {
      if (index > 0) await h.press("duplicate-sheet");
      // The second word sits lower, so the card reads as two lines.
      const offset = index >= 3 ? 300 : 0;
      for (const polyline of LETTERS[WORD[index]]) {
        const points = polyline.map(([x, y]) => [x - (index >= 3 ? 420 : 0), y + offset]);
        await h.stroke(points, { steps: 3 });
      }
      await h.hold(HOLD - 1);
      if (index === 0 || index === WORD.length - 1) await h.shot(`02-letter-${index}`);
    }

    const film = await h.film();
    const scene = film.scenes[0];
    checkEqual(film.drawings.length, WORD.length, "one drawing per letter");
    checkEqual(scene.length, WORD.length * HOLD, "forty-eight frames is two seconds");

    // The word builds up: later sheets have more ink than earlier ones.
    const ink = [];
    for (let index = 0; index < WORD.length; index += 1) {
      await h.gotoFrame(index * HOLD);
      const count = await h.page.evaluate(() => {
        const canvas = document.querySelector('[data-testid="light-table"]');
        const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
        let n = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] > 200 && data[i] < 60 && data[i + 1] < 60 && data[i + 2] < 60) n += 1;
        }
        return n;
      });
      ink.push(count);
    }
    for (let index = 1; index < ink.length; index += 1) {
      check(
        ink[index] > ink[index - 1],
        `each letter adds ink: ${ink[index - 1]} then ${ink[index]} at letter ${index}`,
      );
    }
    h.note(`ink grows from ${ink[0]} to ${ink[ink.length - 1]} pixels across the word`);

    await h.page.getByTestId("export-size").selectOption("0.5");
    const gif = await h.download(() => h.press("export-gif"), "title.gif");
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
    await h.shot("03-finished-card");
    await h.shot("04-studio");

    return {
      state: "good",
      notes: [
        `${WORD.length} drawings, ${scene.length} frames: the word writes itself on in two seconds`,
        `ink grows ${ink[0]} to ${ink[ink.length - 1]} pixels`,
      ],
    };
  },
};
