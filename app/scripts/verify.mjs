#!/usr/bin/env node
/**
 * Verify the studio in a real browser, and save the screenshots the milestone needs.
 *
 * What this proves, in order:
 *   - a first-run card appears on a fresh studio, and the keys get a person drawing;
 *   - every keyboard shortcut changes what it says it changes;
 *   - a stroke survives a forced reload through the engine journal;
 *   - a stroke survives a second forced reload after the thirty-second full save, with the
 *     journal empty, so the project file itself is doing the work;
 *   - the layout has no horizontal overflow at 1280x900 and at 380x800;
 *   - every panel is photographed at both sizes.
 *
 * Run after `npm run build`: `npm run verify`.
 */

import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { auditContrast } from "./contrast.mjs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../journeys/package.json", import.meta.url));
const { chromium } = require("playwright");

const here = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(here, "..");
const dist = join(root, "dist");
const shots = join(root, "docs", "shots");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

function serve() {
  const server = createServer(async (request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url ?? "/", "http://local").pathname);
      const target = normalize(join(dist, path === "/" ? "index.html" : path));
      if (!target.startsWith(dist)) throw new Error("outside the build");
      let body;
      try {
        body = await readFile(target);
      } catch {
        body = await readFile(join(dist, "index.html"));
      }
      response.writeHead(200, {
        "content-type": MIME[extname(target)] ?? "application/octet-stream",
        "cache-control": "no-store",
      });
      response.end(body);
    } catch (error) {
      response.writeHead(404);
      response.end(String(error));
    }
  });
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      done({ server, url: `http://127.0.0.1:${address.port}/` });
    });
  });
}

function watch(page, errors) {
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
}

async function state(page) {
  return page.evaluate(() => window.__pegbar?.state());
}

async function waitReady(page) {
  await page.waitForFunction(() => window.__pegbar?.state().ready === true, null, {
    timeout: 30_000,
  });
}

async function waitSaved(page) {
  await page.waitForFunction(
    () => {
      const current = window.__pegbar?.state();
      return current?.ready === true && current.autosave === "saved";
    },
    null,
    { timeout: 20_000 },
  );
}

/** Set a range the way the browser does: value plus an input event, through the real element. */
async function setRange(page, testId, value) {
  await page.getByTestId(testId).evaluate((element, next) => {
    // React tracks the value property; the native setter lets the input event through.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(element, String(next));
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

/** Draw a horizontal line across the light table at a fraction of its height. */
async function drawLine(page, fromX, toX, y) {
  const box = await page.locator('[data-testid="light-table"]').boundingBox();
  assert(box, "the light table has a box");
  await page.mouse.move(box.x + box.width * fromX, box.y + box.height * y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * toX, box.y + box.height * y, { steps: 16 });
  await page.mouse.up();
}

/** True when the screen has the green pencil ink near the middle of a horizontal line. */
async function hasInk(page, y) {
  return page.evaluate((fraction) => {
    const canvas = document.querySelector('[data-testid="light-table"]');
    if (!(canvas instanceof HTMLCanvasElement)) return false;
    const context = canvas.getContext("2d");
    if (!context) return false;
    const x = Math.floor(canvas.width / 2);
    const cy = Math.floor(canvas.height * fraction);
    const data = context.getImageData(x - 10, cy - 10, 21, 21).data;
    for (let i = 0; i + 3 < data.length; i += 4) {
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      if (g > r + 20 && g > b + 10) return true;
    }
    return false;
  }, y);
}

async function noHorizontalOverflow(page, label) {
  const result = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    width: window.innerWidth,
  }));
  assert(
    result.scroll <= result.width + 1,
    `${label}: the page is ${result.scroll}px wide in a ${result.width}px window`,
  );
}

/** Buttons and fields that a screen reader would announce as nothing. */
async function unnamedControls(page) {
  return page.evaluate(() => {
    const unnamed = [];
    for (const element of document.querySelectorAll("button, input, select, textarea")) {
      if (!(element instanceof HTMLElement)) continue;
      if (element.hidden || element.offsetParent === null) continue;
      const name =
        element.getAttribute("aria-label") ??
        element.getAttribute("aria-labelledby") ??
        element.textContent?.trim() ??
        "";
      if (name.length === 0) {
        unnamed.push(`${element.tagName.toLowerCase()}:${element.getAttribute("data-testid") ?? ""}`);
      }
    }
    return unnamed;
  });
}

async function screenshotPanels(page, prefix) {
  const panels = [
    [".tools", `${prefix}-tools`],
    ['.panel[aria-labelledby="palette-title"]', `${prefix}-palette`],
    ['.panel[aria-labelledby="light-title"]', `${prefix}-light-table-panel`],
    [".sheet", `${prefix}-exposure-sheet`],
    [".stage", `${prefix}-light-table`],
    [".camera", `${prefix}-camera-lane`],
    [".scenes", `${prefix}-scene-list`],
    [".strip-wrap", `${prefix}-film-strip`],
    [".sound-panel", `${prefix}-sound-panel`],
  ];
  for (const [selector, name] of panels) {
    await page.locator(selector).screenshot({ path: join(shots, `${name}.png`) });
  }
  await page.getByRole("heading", { name: "Licence" }).scrollIntoViewIfNeeded();
  await page.locator(".panel").last().screenshot({ path: join(shots, `${prefix}-licence.png`) });
}

async function firstRunAndKeys(browser, url, errors) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 1,
    permissions: ["microphone"],
  });
  const page = await context.newPage();
  watch(page, errors);
  try {
    await page.goto(url);
    await waitReady(page);
    await waitSaved(page);
    let current = await state(page);
    assert.equal(current.firstRun, true, "a fresh studio shows the first-run card");
    await page.screenshot({ path: join(shots, "1280-first-run.png") });
    await page.locator(".first-run").screenshot({ path: join(shots, "1280-panel-first-run.png") });
    await auditContrast(page, "1280x900 first run", { hover: false });
    await page.setViewportSize({ width: 380, height: 800 });
    await page.waitForTimeout(250);
    await noHorizontalOverflow(page, "380 first run");
    await page.screenshot({ path: join(shots, "380-first-run.png") });
    await page.locator(".first-run").screenshot({ path: join(shots, "380-panel-first-run.png") });
    await auditContrast(page, "380x800 first run", { hover: false });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForTimeout(250);

    await page.getByRole("button", { name: "Start drawing" }).click();
    current = await state(page);
    assert.equal(current.firstRun, false, "the first-run card can be dismissed");

    const broken = [];
    const press = async (key, check, label) => {
      await page.keyboard.press(key);
      await page.waitForTimeout(80);
      const after = await state(page);
      if (!check(after)) broken.push(label);
    };
    await press("p", (s) => s.tool === "pencil", "P selects the pencil");
    await press("e", (s) => s.tool === "eraser", "E selects the eraser");
    await press("f", (s) => s.tool === "fill", "F selects the fill");
    await press("p", (s) => s.tool === "pencil", "P returns to the pencil");
    await press("1", (s) => s.channel === "pencil", "1 selects the pencil channel");
    await press("2", (s) => s.channel === "ink", "2 selects the ink channel");
    await press("3", (s) => s.channel === "paint", "3 selects the paint channel");
    await press("1", (s) => s.channel === "pencil", "1 returns to the pencil channel");
    const onionBefore = (await state(page)).onion;
    await press("l", (s) => s.onion !== onionBefore, "L toggles the light table");
    await page.keyboard.press("l");
    await page.keyboard.press("n");
    await page.waitForTimeout(180);
    assert.equal((await state(page)).film.drawings.length, 1, "N makes a sheet");
    await page.keyboard.press("h");
    await page.waitForTimeout(180);
    assert.equal((await state(page)).film.scenes[0].length, 3, "H holds the sheet");
    await page.keyboard.press("ArrowLeft");
    assert.equal((await state(page)).frame, 0, "the left arrow steps back");
    await page.keyboard.press("ArrowRight");
    assert.equal((await state(page)).frame, 1, "the right arrow steps forward");
    await page.keyboard.press(",");
    assert.equal((await state(page)).frame, 0, "comma steps to the previous drawing");
    await page.keyboard.press(".");
    assert.equal((await state(page)).frame, 1, "period steps to the next drawing");
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(150);
    assert.equal((await state(page)).film.scenes[0].length, 2, "Control+Z undoes the hold");
    await page.keyboard.press("Control+Shift+z");
    await page.waitForTimeout(150);
    assert.equal((await state(page)).film.scenes[0].length, 3, "Control+Shift+Z redoes it");
    await page.keyboard.press("d");
    await page.waitForTimeout(180);
    assert.equal((await state(page)).film.drawings.length, 2, "D duplicates the drawing");
    await page.keyboard.press(" ");
    assert.equal((await state(page)).playing, true, "Space plays");
    await page.keyboard.press(" ");
    assert.equal((await state(page)).playing, false, "Space stops");
    assert.deepEqual(broken, [], `shortcuts that did not work: ${broken.join(", ")}`);

    await page.getByRole("button", { name: /Keyboard/ }).click();
    await page.waitForTimeout(120);
    assert.equal(await page.locator("dialog[open]").count(), 1, "the keys dialog opens");
    await page.screenshot({ path: join(shots, "1280-keyboard.png") });
    await auditContrast(page, "1280x900 keyboard", { hover: false });
    await page.setViewportSize({ width: 380, height: 800 });
    await page.waitForTimeout(250);
    await noHorizontalOverflow(page, "380 keyboard");
    await page.screenshot({ path: join(shots, "380-keyboard.png") });
    await auditContrast(page, "380x800 keyboard", { hover: false });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForTimeout(200);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(120);
    assert.equal(await page.locator("dialog[open]").count(), 0, "Escape closes the keys dialog");
  } finally {
    await context.close();
  }
}

async function recoveryAndShots(browser, url, errors) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 1,
    permissions: ["microphone"],
  });
  const page = await context.newPage();
  watch(page, errors);
  try {
    await page.goto(url);
    await waitReady(page);
    await waitSaved(page);

    await setRange(page, "brush-size", 22);
    await page.getByTestId("colour").fill("#3f9d77");
    await page.getByRole("button", { name: "Start drawing" }).click();
    await drawLine(page, 0.3, 0.7, 0.5);
    await waitSaved(page);
    const before = await state(page);
    assert.equal(before.film.drawings.length, 1, "the stroke made a drawing");
    assert(before.journalEntries > 0, "the stroke is in the journal");
    assert.equal(await hasInk(page, 0.5), true, "the stroke is on screen before the reload");

    // -------------------------------------------------------------- forced reload
    await page.reload();
    await waitReady(page);
    await page.waitForTimeout(450);
    let after = await state(page);
    assert(after.recovered > 0, "the journal was replayed after the forced reload");
    assert.equal(after.film.drawings.length, 1, "the drawing survived the reload");
    assert.equal(await hasInk(page, 0.5), true, "the stroke is back on screen after the reload");
    assert.match(after.status, /recovered/i, "the status says the session was recovered");

    // -------------------------------------------------------------- thirty-second save
    await setRange(page, "brush-size", 22);
    await page.getByTestId("colour").fill("#3f9d77");
    await drawLine(page, 0.3, 0.7, 0.7);
    await waitSaved(page);
    const beforeFull = await state(page);
    assert(beforeFull.journalEntries > 0, "the second stroke is journalled");
    await page.waitForFunction(
      () => {
        const current = window.__pegbar?.state();
        return current?.ready === true && current.journalEntries === 0 && current.autosave === "saved";
      },
      null,
      { timeout: 40_000 },
    );
    const full = await state(page);
    assert.equal(full.journalEntries, 0, "the full save checkpointed the journal");
    await page.reload();
    await waitReady(page);
    await page.waitForTimeout(450);
    after = await state(page);
    assert.equal(after.recovered, 0, "the second reload did not need the journal");
    assert.equal(after.film.drawings.length, 1, "the drawing survived the full save");
    assert.equal(await hasInk(page, 0.5), true, "the first stroke is in the project file");
    assert.equal(await hasInk(page, 0.7), true, "the second stroke is in the project file");

    // Something real for the panels: a hold, a cue, a background plane, a camera key, a scene.
    await page.getByTestId("hold-apply").click();
    await page.getByLabel("Cue kind").selectOption("dialogue");
    await page.getByLabel("Cue text").fill("“We go on the bell.”");
    await page.getByRole("button", { name: "Add cue" }).click();
    await page.getByTestId("add-plane").click();
    const afterPlane = await state(page);
    assert.notEqual(
      afterPlane.plane,
      afterPlane.film.scenes[0].planes[0].id,
      "add-plane made the new plane active for drawing",
    );
    await page.getByTestId("add-scene").click();
    await page.getByTestId("scene-0").click();
    await page.getByTestId("camera-key").click();
    await waitSaved(page);

    // -------------------------------------------------------------- sound, mouth shapes, setters
    const bed = join(root, "..", "journeys", "fixtures", "bed.mp3");
    await page.getByTestId("sound-panel").scrollIntoViewIfNeeded();
    await page.getByTestId("sound-import").setInputFiles(bed);
    await page.waitForFunction(
      () => window.__pegbar?.state().film?.sound.tracks.length === 1,
      null,
      { timeout: 90_000 },
    );
    let soundState = await state(page);
    assert.match(soundState.status, /Imported 1 sound/, "the MP3 import reports the sound");
    assert.equal(soundState.film.sound.tracks[0].clips.length, 1, "the import placed a clip");
    const waveform = await page.getByTestId("waveform").evaluate((element) => {
      const canvas = element;
      const context = canvas.getContext("2d");
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let accent = 0;
      for (let index = 0; index + 3 < data.length; index += 4) {
        if (data[index] > data[index + 1] + 20 && data[index] > data[index + 2] + 40) {
          accent += 1;
        }
      }
      return { width: canvas.width, height: canvas.height, accent };
    });
    assert(waveform.width > 0 && waveform.height > 0, "the waveform canvas has a size");
    assert(waveform.accent > 10, "the waveform has peaks drawn from engine.peaks");

    await page.getByTestId("clip-add").click();
    await page.waitForTimeout(250);
    soundState = await state(page);
    assert.equal(soundState.film.sound.tracks[0].clips.length, 2, "Add clip adds a second clip");

    await page.getByTestId("track-add").click();
    await page.waitForTimeout(150);
    const trackName = page.getByLabel("Track name");
    await trackName.fill("Voice");
    await trackName.press("Tab");
    await page.waitForTimeout(150);
    const setLabelRange = async (label, value) =>
      page.getByLabel(label).evaluate((element, next) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(element, String(next));
        element.dispatchEvent(new Event("input", { bubbles: true }));
      }, value);
    await setLabelRange("Track gain", 0.5);
    await setLabelRange("Track pan", -0.5);
    await page.getByLabel("Mute this track").check();
    await page.waitForTimeout(150);
    soundState = await state(page);
    const voice = soundState.film.sound.tracks.find((track) => track.name === "Voice");
    assert(voice, "the track was renamed");
    assert.equal(voice.gain, 0.5, "the gain is on the track");
    assert.equal(voice.pan, -0.5, "the pan is on the track");
    assert.equal(voice.muted, true, "the mute is on the track");
    await page.getByTestId("track-remove").click();
    await page.waitForTimeout(150);
    soundState = await state(page);
    assert.equal(soundState.film.sound.tracks.length, 1, "Remove track removes the selected track");

    await page.getByRole("button", { name: "Check levels" }).click();
    await page.waitForFunction(
      () => /Peak/.test(document.querySelector('[data-testid="sound-levels"]')?.textContent ?? ""),
      null,
      { timeout: 90_000 },
    );
    const levels = await page.getByTestId("sound-levels").innerText();
    assert.match(levels, /Peak \d/, "mixSceneLevels reports a peak");

    await page.getByTestId("play").click();
    await page.waitForTimeout(500);
    assert.equal((await state(page)).playing, true, "the scene plays with its mix");
    await page.getByTestId("play").click();
    await page.waitForTimeout(100);

    const tracksBeforeTake = (await state(page)).film.sound.tracks.length;
    await page.getByTestId("record").click();
    await page.waitForFunction(() => window.__pegbar.state().recording === true, null, {
      timeout: 15_000,
    });
    await page.waitForTimeout(700);
    await page.getByTestId("record").click();
    await page.waitForFunction(() => window.__pegbar.state().recording === false, null, {
      timeout: 15_000,
    });
    soundState = await state(page);
    assert(
      soundState.film.sound.tracks.length > tracksBeforeTake,
      "the fake-device take added a track",
    );
    assert(
      soundState.film.sound.tracks.some(
        (track) => track.name === "Scratch" && track.clips.length > 0,
      ),
      "the take is on the scratch track",
    );

    const lipsync = page.getByTestId("lipsync").first();
    assert(await lipsync.count(), "a dialogue cue has Lip-sync this line");
    await lipsync.click();
    await page.waitForFunction(
      () => window.__pegbar.state().film.scenes[0].cues.some((cue) => cue.kind === "viseme"),
      null,
      { timeout: 15_000 },
    );
    const cueLetters = await page.locator(".sheet .cue__letter").allInnerTexts();
    assert(cueLetters.includes("V"), "the sheet's cue column shows viseme cues");

    await page.getByTestId("film-title").fill("M2 sound");
    await page.getByTestId("film-title").press("Tab");
    await page.waitForTimeout(150);
    assert.equal((await state(page)).film.meta.title, "M2 sound", "the title is document state");
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(200);
    assert.notEqual((await state(page)).film.meta.title, "M2 sound", "the title undoes");
    await page.keyboard.press("Control+Shift+z");
    await page.waitForTimeout(200);
    assert.equal((await state(page)).film.meta.title, "M2 sound", "the title redoes");

    const sceneState = await state(page);
    const firstScene = sceneState.film.settings.activeScene;
    const otherScene = sceneState.film.scenes.find((scene) => scene.id !== firstScene)?.id;
    assert(otherScene, "the film has another scene to switch to");
    await page.getByTestId("active-scene").selectOption(String(otherScene));
    await page.waitForTimeout(150);
    let switched = await state(page);
    assert.equal(switched.film.settings.activeScene, otherScene, "the scene switch is document state");
    assert.equal(switched.scene, otherScene);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(200);
    switched = await state(page);
    assert.equal(switched.film.settings.activeScene, firstScene, "the scene switch undoes");
    assert.equal(switched.scene, firstScene);
    await page.keyboard.press("Control+Shift+z");
    await page.waitForTimeout(200);
    switched = await state(page);
    assert.equal(switched.film.settings.activeScene, otherScene, "the scene switch redoes");
    await page.getByTestId("active-scene").selectOption(String(firstScene));
    await page.waitForTimeout(150);

    await waitSaved(page);
    await page.waitForFunction(
      () => {
        const current = window.__pegbar?.state();
        return current?.ready === true && current.journalEntries === 0 && current.autosave === "saved";
      },
      null,
      { timeout: 45_000 },
    );
    const savedSound = await state(page);
    assert.equal(savedSound.film.meta.title, "M2 sound");
    assert(savedSound.film.sound.tracks.length >= 2, "the project holds the imported and scratch tracks");
    await page.reload();
    await waitReady(page);
    await page.waitForTimeout(450);
    const restored = await state(page);
    assert.equal(restored.recovered, 0, "the sound project loaded without the journal");
    assert.equal(restored.film.meta.title, "M2 sound", "the title came back from the project");
    assert.equal(restored.film.settings.activeScene, firstScene, "the active scene came back");
    assert(restored.film.sound.tracks.length >= 2, "the sound tracks came back");
    assert(
      restored.film.sound.tracks.some(
        (track) => track.name === "Scratch" && track.clips.length > 0,
      ),
      "the recorded take came back",
    );
    assert.equal(await page.getByTestId("film-title").inputValue(), "M2 sound");

    const unnamed = await unnamedControls(page);
    assert.deepEqual(unnamed, [], `unnamed controls: ${unnamed.join(", ")}`);
    const sheetText = await page.locator(".sheet").innerText();
    assert.match(sheetText, /We go on the bell/, "the dialogue cue is written in the sheet");
    const sheetColumns = await page.locator(".sheet__plane").count();
    assert(sheetColumns >= 2, "the new plane has a column in the exposure sheet");

    // -------------------------------------------------------------- 1280 screenshots
    await noHorizontalOverflow(page, "1280");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(shots, "1280-full.png") });
    await screenshotPanels(page, "1280");
    await auditContrast(page, "1280x900");

    // -------------------------------------------------------------- 380 screenshots
    await page.setViewportSize({ width: 380, height: 800 });
    await page.waitForTimeout(350);
    await noHorizontalOverflow(page, "380");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(shots, "380-full.png") });
    await screenshotPanels(page, "380");
    await auditContrast(page, "380x800");

    // -------------------------------------------------------------- export formats, 4K, PSD round trip
    const formatOptions = await page
      .getByTestId("export-format")
      .locator("option")
      .evaluateAll((options) => options.map((option) => option.value));
    for (const format of ["apng", "webp", "psd", "ora"]) {
      assert(formatOptions.includes(format), `the format select offers ${format}`);
    }
    const sizeOptions = await page
      .getByTestId("export-size")
      .locator("option")
      .evaluateAll((options) => options.map((option) => option.value));
    assert(sizeOptions.includes("2"), "the export size offers Double (4K)");

    await page.getByTestId("export-format").selectOption("psd");
    await page.getByTestId("export-size").selectOption("2");
    await page.getByTestId("export").click();
    await page.waitForSelector('[data-testid="error"]', { timeout: 30_000 });
    const refusal = await page.getByTestId("error").innerText();
    assert.match(refusal, /720 pixels high/, "the free tier names its 720-line limit");
    assert.match(refusal, /2160/, "the refusal names the real 2160-pixel height");

    await page.getByTestId("export-size").selectOption("0.5");
    const beforePsd = await state(page);
    const downloadPromise = page.waitForEvent("download", { timeout: 60_000 });
    await page.getByTestId("export").click();
    const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /\.psd$/, "the PSD download is named .psd");
    const psdPath = await download.path();
    assert(psdPath, "the PSD download has a path");
    const signature = (await readFile(psdPath)).subarray(0, 4).toString("latin1");
    assert.equal(signature, "8BPS", "the downloaded file is a PSD");
    const chooserPromise = page.waitForEvent("filechooser", { timeout: 15_000 });
    await page.getByTestId("import-image").click();
    const chooser = await chooserPromise;
    await chooser.setFiles(psdPath);
    await page.waitForFunction(() => /Imported/.test(window.__pegbar?.state().status), null, {
      timeout: 30_000,
    });
    const afterPsd = await state(page);
    assert.equal(afterPsd.error, null, "the PSD import did not error");
    assert.match(afterPsd.status, /Imported/, "the PSD import reports its drawings");
    assert(
      afterPsd.film.drawings.length > beforePsd.film.drawings.length,
      "the PSD's layers come back as drawings",
    );
    assert(
      afterPsd.film.scenes[0].planes.length >= beforePsd.film.scenes[0].planes.length,
      "the PSD's planes are intact",
    );

    // -------------------------------------------------------------- states that say what to do
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForTimeout(250);
    await page.getByLabel("Cue text").fill("");
    await page.getByRole("button", { name: "Add cue" }).click();
    await page.waitForSelector('[data-testid="error"]');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(shots, "1280-error.png") });
    await auditContrast(page, "1280x900 error", { hover: false });
    await page.setViewportSize({ width: 380, height: 800 });
    await page.waitForTimeout(200);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(shots, "380-error.png") });
    await auditContrast(page, "380x800 error", { hover: false });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByTestId("new-sheet").click();
    await page.waitForTimeout(200);

    await page.getByLabel("Licence key").fill("not-a-key");
    await page.getByRole("button", { name: "Apply key" }).click();
    await page.getByRole("heading", { name: "Licence" }).scrollIntoViewIfNeeded();
    await page.locator(".panel").last().screenshot({ path: join(shots, "1280-licence-error.png") });
    await auditContrast(page, "1280x900 licence error", { hover: false });
    await page.setViewportSize({ width: 380, height: 800 });
    await page.waitForTimeout(200);
    await auditContrast(page, "380x800 licence error", { hover: false });

    assert.deepEqual(errors, [], `page errors: ${errors.join(" | ")}`);
    console.log("verified: recovery, full save, shortcuts, panels, contrast, 1280 and 380 layouts");
    for (const line of [
      "journal recovery after a forced reload",
      "full-save recovery after thirty seconds",
      "every keyboard shortcut",
      "contrast in every state at 1280x900 and 380x800",
      "sound import, waveform, levels, playback, a fake-device take and lip-sync",
      "the title and active scene are document state and survive a reload",
      "APNG, WebP, PSD and OpenRaster offered; 4K refused on free; a PSD round trip",
      "no horizontal overflow at 1280 and 380",
      "screenshots in app/docs/shots",
    ]) {
      console.log(`  ok  ${line}`);
    }
  } finally {
    await context.close();
  }
}

async function main() {
  await mkdir(shots, { recursive: true });
  const { server, url } = await serve();
  const browser = await chromium.launch({
    headless: true,
    args: [
      "--mute-audio",
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  });
  const errors = [];
  try {
    await firstRunAndKeys(browser, url, errors);
    await recoveryAndShots(browser, url, errors);
  } finally {
    await browser.close();
    await new Promise((done) => server.close(done));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
