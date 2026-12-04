/**
 * Piece 11: a character saying one line, with the mouth shapes on the exposure sheet.
 *
 * The line goes on the sheet as a dialogue cue; lip-sync turns it into one mouth shape per sound
 * the mouth makes, paced at three frames each; and the character is drawn to match: a head held
 * for the whole line on a plane behind, and one mouth drawing per shape on the plane in front,
 * each starting on the frame its cue sits on. Playing the film shows the character talking.
 */

import { readFile } from "node:fs/promises";
import { Harness, check, checkEqual } from "../lib/harness.mjs";
import { readGif } from "../lib/gif.mjs";

const LINE = "Hello there";
const PACE = 3;
const LENGTH = 48;

export default {
  name: "lipsync",
  piece: 11,

  async run(h) {
    await h.open();
    await h.press("tool-pencil");

    // The head goes on a plane behind the mouth, and its hold makes the scene long enough for
    // the whole line: lip-sync writes cues only up to the end of the scene.
    await h.addPlane();
    await h.gotoFrame(0);
    await h.setSlider("brush-size", 10);
    await h.page.getByTestId("colour").fill("#1c1b18");
    for (const polyline of HEAD) await h.stroke(polyline, { steps: 4 });
    await h.hold(LENGTH - 1);

    // Back to the plane in front, where the mouth will be drawn.
    await h.page.getByRole("button", { name: /Work on sheet column A/ }).click();
    await h.gotoFrame(0);

    // The line, as a dialogue cue on the first frame, then lip-synced.
    await h.page.getByLabel("Cue text").fill(LINE);
    await h.page.getByRole("button", { name: "Add cue" }).click();
    await h.page.getByTestId("lipsync-pace").selectOption(String(PACE));
    await h.page.getByTestId("lipsync").click();

    const cues = (await h.film()).scenes[0].cues;
    const line = cues.find((cue) => cue.kind === "dialogue");
    const visemes = cues.filter((cue) => cue.kind === "viseme").sort((a, b) => a.frame - b.frame);
    check(Boolean(line), "the line is on the sheet as a dialogue cue");
    checkEqual(line?.text, LINE, "the cue carries the line");
    check(visemes.length >= 4, `the line has ${visemes.length} mouth shapes`);
    checkEqual(visemes[0]?.frame, line?.frame, "the first mouth shape sits on the line's frame");
    checkEqual(visemes[visemes.length - 1]?.viseme, "rest", "the mouth closes at the end of the line");
    const steps = visemes.slice(1).map((cue, index) => cue.frame - visemes[index].frame);
    check(
      steps.every((step) => step === PACE || step === PACE + 1),
      `every shape lasts ${PACE} frames, with one more between words (${steps.join(", ")})`,
    );
    h.note(`${visemes.length} mouth shapes: ${visemes.map((cue) => cue.viseme).join(" ")}`);

    // One mouth drawing per shape, each starting on its cue's frame. The mouth plane is blank
    // from the head's hold, so each shape is drawn straight onto the frame its cue sits on and
    // then held to the next one: a new sheet would insert a frame into the film and punch a
    // hole in the head behind it.
    await h.setSlider("brush-size", 9);
    for (let index = 0; index < visemes.length; index += 1) {
      const cue = visemes[index];
      const next = visemes[index + 1];
      await h.gotoFrame(cue.frame);
      for (const polyline of mouth(cue.viseme)) await h.stroke(polyline, { steps: 3 });
      await h.hold((next ? next.frame : LENGTH) - cue.frame - 1);
    }

    const film = await h.film();
    const scene = film.scenes[0];
    checkEqual(scene.length, LENGTH, "two seconds at twenty-four frames a second");
    checkEqual(scene.planes.length, 2, "a mouth plane and a head plane");
    const mouthPlane = scene.planes[0];
    checkEqual(mouthPlane.exposures.length, visemes.length, "one drawing per mouth shape");
    check(
      mouthPlane.exposures.every((exposure, index) => exposure.start === visemes[index].frame),
      `each drawing starts on its shape's frame (${mouthPlane.exposures.map((e) => e.start).join(", ")})`,
    );
    checkEqual(film.drawings.length, visemes.length + 1, "a drawing per shape and one head");

    await h.gotoFrame(0);
    await h.shot("01-first-shape");
    await h.gotoFrame(visemes[1].frame);
    await h.shot("02-second-shape");
    await h.shot("03-sheet");
    await h.gotoFrame(LENGTH - 1);
    await h.shot("04-mouth-closed");

    await h.press("play");
    await h.page.waitForTimeout(900);
    check((await h.state()).playing, "playback started");
    await h.press("play");

    await h.page.getByTestId("export-size").selectOption("0.5");
    const gif = await h.download(() => h.press("export"), "lipsync.gif");
    const info = readGif(await readFile(gif));
    checkEqual(info.frameCount, LENGTH, "the GIF has a frame per film frame");
    h.note(`GIF ${info.width}x${info.height}, ${info.frameCount} frames`);

    return {
      state: "good",
      notes: [
        `the line "${LINE}" became ${visemes.length} mouth shapes at ${PACE} frames each`,
        `one drawing per shape, each starting on its cue's frame: ${visemes.map((cue) => cue.viseme).join(" ")}`,
        `the mouth closes on frame ${visemes[visemes.length - 1].frame} and the head is held for all ${LENGTH} frames`,
      ],
    };
  },
};

/** The mouth for a shape, drawn around the mouth's place on the head. */
function mouth(viseme) {
  const [cx, cy] = [960, 610];
  switch (viseme) {
    // Wide open.
    case "ah":
      return [Harness.circle(cx, cy, 46, 64, 24)];
    // Spread.
    case "ee":
      return [Harness.circle(cx, cy, 78, 26, 24)];
    // Rounded.
    case "oh":
      return [Harness.circle(cx, cy, 46, 46, 24)];
    // Tight round.
    case "oo":
      return [Harness.circle(cx, cy, 26, 26, 20)];
    // Lower lip under teeth.
    case "teeth":
      return [
        Harness.circle(cx, cy, 62, 22, 24),
        [[cx - 40, cy - 2], [cx + 40, cy - 2]],
      ];
    // Tongue visible.
    case "tongue":
      return [
        Harness.circle(cx, cy, 46, 40, 24),
        Harness.circle(cx, cy + 14, 22, 14, 16),
      ];
    // Closed lips and the resting mouth are both a line.
    default:
      return [[[cx - 58, cy], [cx + 58, cy]]];
  }
}

/** A head with two eyes, drawn once behind the mouth. */
const HEAD = [
  Harness.circle(960, 520, 230, 250, 40),
  Harness.circle(880, 470, 16, 16, 12),
  Harness.circle(1040, 470, 16, 16, 12),
];
