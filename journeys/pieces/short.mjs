/**
 * Piece 10: a sixty-second short film with a sound track, exported as 1080p MP4.
 *
 * Twelve drawings of a figure crossing a hill, five seconds each, with a sixty-second music bed
 * imported underneath. The export is an MP4 at the field's size with the mix in it, which needs
 * a Pro key and a browser with an H.264 and an AAC encoder: the rig launches the installed Chrome
 * for this piece, because Playwright's bundled Chromium has neither. The file is read the way a
 * player would read it: the brand, the tracks and their codecs, and how many frames the picture
 * has.
 */

import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Harness, check, checkEqual } from "../lib/harness.mjs";
import { readMp4 } from "../lib/mp4.mjs";

const SECONDS = 60;
const FPS = 24;
const FRAMES = SECONDS * FPS;
const POSES = 12;
const HOLD = FRAMES / POSES;

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");

export default {
  name: "short",
  piece: 10,
  // MP4 needs H.264 and AAC, which the bundled Chromium cannot encode.
  browser: "chrome",

  async run(h) {
    await h.open();
    await h.press("tool-pencil");
    await h.setSlider("brush-size", 10);
    await h.page.getByTestId("colour").fill("#1c1b18");

    // The figure first, on the plane the film starts with: twelve poses, five seconds each.
    for (let pose = 0; pose < POSES; pose += 1) {
      if (pose > 0) await h.press("new-sheet");
      for (const polyline of figure(pose / (POSES - 1))) await h.stroke(polyline, { steps: 3 });
      await h.hold(HOLD - 1);
    }

    // The hill behind it, drawn once and held for the whole film.
    await h.addPlane();
    await h.gotoFrame(0);
    await h.setSlider("brush-size", 18);
    await h.page.getByTestId("colour").fill("#4a6b53");
    await h.stroke(HILL, { steps: 8 });
    await h.hold(FRAMES - 1);

    const film = await h.film();
    const scene = film.scenes[0];
    checkEqual(scene.length, FRAMES, "sixty seconds at twenty-four frames a second");
    checkEqual(film.drawings.length, POSES + 1, "twelve poses and one hill");

    // The sound: a sixty-second music bed, imported through the engine's own sniffing.
    await h.page.getByTestId("sound-import").setInputFiles(join(root, "journeys", "fixtures", "bed.mp3"));
    await h.page.waitForFunction(
      () => window.__pegbar.state().film.sound.tracks.some((track) => track.clips.length > 0),
      null,
      { timeout: 60_000 },
    );
    const withSound = await h.film();
    const clips = withSound.sound.tracks.flatMap((track) => track.clips);
    checkEqual(clips.length, 1, "the bed is one clip");
    check(
      withSound.sound.tracks.length >= 1,
      `the bed is on ${withSound.sound.tracks.length} track(s)`,
    );
    h.note(
      `the bed is ${clips[0].lenS.toFixed(1)} seconds long, starting on frame ${clips[0].startFrame}`,
    );

    await h.gotoFrame(0);
    await h.shot("01-first-frame");
    await h.gotoFrame(FRAMES - 1);
    await h.shot("02-last-frame");

    // Play it: the picture and the mix share the audio clock.
    await h.press("play");
    await h.page.waitForTimeout(1200);
    check((await h.state()).playing, "playback started");
    await h.shot("03-playing");
    await h.press("play");

    // A field-size export is a Pro export.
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

    await h.page.getByTestId("export-format").selectOption("mp4");
    if (!key) {
      // The free tier refuses the field size, and says exactly why; the proof then runs at half.
      await h.page.getByTestId("export-size").selectOption("1");
      await h.press("export");
      await h.page.waitForFunction(
        () => /Free exports are limited to 720 pixels high/.test(document.body.textContent ?? ""),
        null,
        { timeout: 15_000 },
      );
      h.note("the free tier refused the field-size export, as it should");
    }
    await h.page.getByTestId("export-size").selectOption(key ? "1" : "0.5");
    // A thousand frames at 1080p takes a while to encode.
    const path = await h.download(() => h.press("export"), "short.mp4", 900_000);
    const info = readMp4(await readFile(path));
    checkEqual(info.brand, "isom", "the file is an ISO base media file");
    const video = info.tracks.find((track) => track.handler === "vide");
    const audio = info.tracks.find((track) => track.handler === "soun");
    check(Boolean(video), "the file has a picture track");
    checkEqual(video?.codec, "avc1", "the picture is H.264");
    checkEqual(video?.width, expected[0], `the picture is ${expected[0]} wide`);
    checkEqual(video?.height, expected[1], `the picture is ${expected[1]} high`);
    checkEqual(info.videoFrames, FRAMES, "there is a frame per film frame");
    check(Boolean(audio), "the file has a sound track");
    check(
      audio?.codec === "mp4a" || audio?.codec === "Opus",
      `the sound is AAC or Opus, whichever the browser could encode (${audio?.codec})`,
    );
    check(
      Math.abs(info.durationSeconds - SECONDS) < 0.5,
      `the file lasts ${info.durationSeconds.toFixed(2)}s against ${SECONDS}s`,
    );
    h.note(
      `MP4 ${video?.width}x${video?.height}, ${info.videoFrames} frames, ${audio?.codec} at ${audio?.sampleRate} Hz, ${info.durationSeconds.toFixed(2)}s`,
    );

    return {
      state: key ? "good" : "rough",
      notes: [
        `${FRAMES} frames: ${POSES} poses five seconds each over a hill, with a sixty-second bed`,
        `exported as a ${video?.width}x${video?.height} H.264 MP4 with ${audio?.codec === "mp4a" ? "AAC" : "Opus"} sound, ${info.durationSeconds.toFixed(1)}s`,
        key
          ? `${info.videoFrames} frames and ${audio?.sampleCount} sound packets in one file`
          : "the field-size export needs a Pro key: set PEGBAR_LICENCE_KEY to prove it",
      ],
    };
  },
};

/** The sandbox Pro key, if this machine has one. */
function sandboxKey() {
  const path = join(root, "publish", ".sandbox", "pro.key");
  return existsSync(path) ? readFileSync(path, "utf8").trim() : "";
}

/** A walking figure at `t` across the field, 0 at the left edge and 1 at the right. */
function figure(t) {
  const x = 200 + t * 1500;
  const y = 640;
  const stride = 28;
  return [
    [[x, y - 150], [x, y - 40]],
    Harness.circle(x, y - 190, 34, 34, 16),
    [[x, y - 40], [x - stride, y + 80]],
    [[x, y - 40], [x + stride, y + 80]],
    [[x, y - 120], [x - 60, y - 70]],
    [[x, y - 120], [x + 60, y - 70]],
  ];
}

/** A hill across the lower half of the field. */
const HILL = [[0, 820], [400, 700], [800, 760], [1200, 660], [1600, 740], [1920, 690]];
