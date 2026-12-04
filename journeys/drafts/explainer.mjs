/**
 * Piece 20: a two-minute explainer with voice-over and captions.
 *
 * The template is two minutes long with its caption cues already placed. A voice-over is
 * recorded on the scratch track from a synthetic microphone, the captions are shown over the
 * light table and downloaded as WebVTT, and the published film carries them to the player page.
 *
 * Draft against the frozen test ids in docs/WAVE3.md; it moves into journeys/pieces when the
 * wave lands.
 */

import { readFile } from "node:fs/promises";
import { check, checkEqual } from "../lib/harness.mjs";

export default {
  name: "explainer",
  piece: 20,
  browser: "chrome",
  mic: true,

  async run(h) {
    await h.page.context().addInitScript(() => localStorage.setItem("pegbar.firstRunDone", "1"));
    await h.open();

    await h.press("templates");
    await h.press("template-explainer-two-minute");
    await h.press("template-open");
    const film = await h.film();
    const scene = film.scenes[0];
    checkEqual(film.fps, 24, "the template plays at 24 frames a second");
    checkEqual(scene.length, 2880, "the template is two minutes long");
    const lines = scene.cues.filter((cue) => cue.kind === "dialogue");
    check(lines.length >= 8, `the template carries caption cues (${lines.length})`);

    // A diagram on the first drawing.
    const plane = scene.planes.find((candidate) => candidate.kind !== "reference") ?? scene.planes[0];
    const first = plane.exposures.find((exposure) => exposure.drawing !== null);
    await h.gotoFrame(first.start);
    await h.press("tool-pencil");
    await h.setSlider("brush-size", 10);
    await h.page.getByTestId("colour").fill("#1c1b18");
    await h.stroke(
      [
        [600, 620],
        [900, 420],
        [1200, 620],
        [600, 620],
      ],
      { steps: 3 },
    );
    await h.shot("02-diagram");

    // The voice-over, from a synthetic microphone so no real device is opened.
    await h.gotoFrame(0);
    const tracksBefore = (await h.film()).sound.tracks.length;
    await h.press("record");
    await h.page.waitForFunction(() => window.__pegbar.state().recording === true, null, {
      timeout: 15_000,
    });
    await h.page.waitForTimeout(1500);
    await h.press("record");
    await h.page.waitForFunction(() => window.__pegbar.state().recording === false, null, {
      timeout: 15_000,
    });
    const afterTake = await h.film();
    const scratch = afterTake.sound.tracks.find((track) => track.name === "Scratch");
    check(afterTake.sound.tracks.length > tracksBefore || scratch, "the take added a track");
    check(scratch && scratch.clips.length > 0, "the take is on the scratch track");

    // The captions show over the light table.
    await h.press("captions-toggle");
    await h.gotoFrame(lines[0].frame + 1);
    const overlay = (await h.page.getByTestId("captions-overlay").textContent()) ?? "";
    check(overlay.includes(lines[0].text), `the overlay shows the first line (${overlay.trim()})`);
    await h.shot("03-captions");

    // And download as WebVTT.
    const vttPath = await h.download(() => h.press("captions-export"), "explainer.vtt");
    const vtt = await readFile(vttPath, "utf8");
    check(vtt.startsWith("WEBVTT"), "the captions file is WebVTT");
    const stamps = [...vtt.matchAll(/\d\d:\d\d:\d\d\.\d\d\d --> \d\d:\d\d:\d\d\.\d\d\d/g)];
    checkEqual(stamps.length, lines.length, "one caption per dialogue cue");
    check(vtt.includes(lines[0].text), "the first caption carries its line");

    // Published, the captions reach the player page.
    await h.press("publish");
    await h.page.getByTestId("publish-format").selectOption("mp4");
    await h.page.getByTestId("publish-listed").uncheck();
    await h.press("publish-submit");
    await h.page.waitForFunction(
      () => (document.querySelector('[data-testid="publish-url"]')?.value ?? "") !== "",
      null,
      { timeout: 240_000 },
    );
    const url = await h.page.getByTestId("publish-url").inputValue();

    const phone = await h.page.context().browser().newContext({ viewport: { width: 380, height: 800 } });
    const small = await phone.newPage();
    await small.goto(url, { waitUntil: "load" });
    const track = await small.evaluate(() => {
      const element = document.querySelector('track[kind="captions"]');
      return element ? element.src : null;
    });
    check(track, "the player page carries a captions track");
    const served = await (await fetch(track)).text();
    check(served.startsWith("WEBVTT"), "the served captions are WebVTT");
    checkEqual(
      [...served.matchAll(/\d\d:\d\d:\d\d\.\d\d\d --> \d\d:\d\d:\d\d\.\d\d\d/g)].length,
      lines.length,
      "the served captions have one cue per line",
    );
    await small.screenshot({ path: `${h.outDir}/04-player.png` });
    await phone.close();

    await h.press("publish-unpublish");
    await h.waitFor(async () => (await fetch(url)).status === 404, {
      timeout: 60_000,
      message: "the share link still answers after unpublishing",
    });

    return {
      state: "good",
      notes: [
        `a ${scene.length}-frame film at ${film.fps} fps, with a recorded take on the scratch track`,
        `${lines.length} captions, shown over the light table and downloaded as WebVTT`,
        "published with its captions, which the player page serves as a captions track",
      ],
    };
  },
};
