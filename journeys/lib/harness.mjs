/**
 * What a journey is given: the page, and the few helpers that make driving it read like a person
 * at the light table.
 *
 * Everything a journey does goes through the page: real pointer events for drawing, real key
 * presses for shortcuts, real clicks for tools. `state()` only reads what the application
 * already exposes, so a journey can assert on the result of what it did.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { revealing } from "../../app/scripts/reveal.mjs";

export class Harness {
  /**
   * @param {import("playwright").Page} page
   * @param {string} outDir where this journey's output goes
   * @param {string} baseUrl
   */
  constructor(page, outDir, baseUrl) {
    // The studio keeps some controls behind a tab or a menu; a journey opens them as a person
    // would, by clicking the tab or the menu first. See app/scripts/reveal.mjs.
    this.page = revealing(page);
    this.outDir = outDir;
    this.baseUrl = baseUrl;
    this.log = [];
  }

  /** Open the application and wait until the engine is ready. */
  async open(path = "/") {
    await this.page.goto(this.baseUrl + path.replace(/^\//, ""), { waitUntil: "load" });
    await this.page.waitForFunction(() => window.__pegbar?.state().ready === true, null, {
      timeout: 30_000,
    });
    await this.page.waitForSelector('[data-testid="light-table"]');
  }

  /** What the application says about itself. */
  state() {
    return this.page.evaluate(() => window.__pegbar.state());
  }

  /** The film, as the application holds it. */
  film() {
    return this.page.evaluate(() => window.__pegbar.state().film);
  }

  /** The status line's text. */
  async status() {
    return (await this.page.getByTestId("status").textContent()) ?? "";
  }

  note(text) {
    this.log.push(text);
  }

  /** Poll `test` until it holds, or fail with `message`. */
  async waitFor(test, { timeout = 60_000, interval = 250, message = "timed out" } = {}) {
    const deadline = Date.now() + timeout;
    for (;;) {
      if (await test()) return;
      if (Date.now() > deadline) throw new Error(message);
      await this.page.waitForTimeout(interval);
    }
  }

  /**
   * Start a new film from a library template. The dialog reads the library and replaces the film
   * asynchronously, so wait for the dialog to close rather than reading the film straight away.
   */
  async openTemplate(id) {
    await this.press("templates");
    await this.press(`template-${id}`);
    await this.press("template-open");
    await this.page.getByTestId("templates-dialog").waitFor({ state: "hidden", timeout: 30_000 });
  }

  /**
   * Publish the film and return its share link. A films Worker that is rate limiting this
   * address says so in the status line; wait and try again rather than failing the piece.
   */
  async publish({ format = "mp4", listed = false, author = null } = {}) {
    await this.press("publish");
    await this.page.getByTestId("publish-format").selectOption(format);
    if (listed) await this.page.getByTestId("publish-listed").check();
    else await this.page.getByTestId("publish-listed").uncheck();
    if (author !== null) await this.page.getByTestId("publish-author").fill(author);
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await this.press("publish-submit");
      const outcome = await this.page
        .waitForFunction(
          () => {
            const url = document.querySelector('[data-testid="publish-url"]')?.value ?? "";
            const status = document.querySelector('[data-testid="publish-status"]')?.textContent ?? "";
            if (url !== "") return "published";
            if (/try again|too many|wait/i.test(status)) return "limited";
            return false;
          },
          null,
          { timeout: 240_000 },
        )
        .then((handle) => handle.jsonValue());
      if (outcome === "published") return this.page.getByTestId("publish-url").inputValue();
      this.note("the films Worker was rate limiting this address; waiting before trying again");
      await this.page.waitForTimeout(30_000);
    }
    throw new Error("the films Worker kept refusing the upload");
  }

  /** Save a screenshot of the page. */
  async shot(name, options = {}) {
    await mkdir(this.outDir, { recursive: true });
    const path = join(this.outDir, `${name}.png`);
    await this.page.screenshot({ path, ...options });
    return path;
  }

  /** Save a screenshot of one element. */
  async shotOf(testId, name) {
    await mkdir(this.outDir, { recursive: true });
    const path = join(this.outDir, `${name}.png`);
    await this.page.getByTestId(testId).screenshot({ path });
    return path;
  }

  /** Run `action`, wait for the download it starts, and save the file. */
  async download(action, name, timeout = 180_000) {
    await mkdir(this.outDir, { recursive: true });
    const [download] = await Promise.all([
      this.page.waitForEvent("download", { timeout }),
      action(),
    ]);
    const path = join(this.outDir, name);
    await download.saveAs(path);
    return path;
  }

  /** Write a file into this journey's output folder. */
  async write(name, contents) {
    await mkdir(this.outDir, { recursive: true });
    const path = join(this.outDir, name);
    await writeFile(path, contents);
    return path;
  }

  /**
   * Decode an image file in the page and leave it on `window.__probe` for a follow-up
   * `page.evaluate`. The browser already decodes GIF and PNG, so a journey can look at what an
   * export contains without an external tool.
   *
   * @returns {Promise<{ width: number, height: number }>}
   */
  async decodeImage(path) {
    const bytes = await readFile(path);
    const type = path.endsWith(".gif") ? "image/gif" : "image/png";
    const source = `data:${type};base64,${bytes.toString("base64")}`;
    return this.page.evaluate(async (url) => {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      window.__probe = { canvas, context };
      return { width: canvas.width, height: canvas.height };
    }, source);
  }

  /** The light table's box on screen, and the scale from film pixels to screen pixels. */
  async tableBox() {
    const box = await this.page.getByTestId("light-table").boundingBox();
    if (!box) throw new Error("the light table is not on the page");
    const film = await this.film();
    return { box, scale: box.width / film.field.w };
  }

  /** Film pixels to screen pixels. */
  async toScreen(x, y) {
    const { box, scale } = await this.tableBox();
    return [box.x + x * scale, box.y + y * scale];
  }

  /**
   * Draw a stroke through points in film pixels, with the real mouse.
   *
   * @param {[number, number][]} points
   */
  async stroke(points, { steps = 3 } = {}) {
    if (points.length === 0) return;
    const [startX, startY] = await this.toScreen(points[0][0], points[0][1]);
    await this.page.mouse.move(startX, startY);
    await this.page.mouse.down();
    for (const [x, y] of points.slice(1)) {
      const [sx, sy] = await this.toScreen(x, y);
      await this.page.mouse.move(sx, sy, { steps });
    }
    await this.page.mouse.up();
  }

  /** Click once at a point in film pixels, with the real mouse. */
  async clickFilm(x, y) {
    const [sx, sy] = await this.toScreen(x, y);
    await this.page.mouse.click(sx, sy);
  }

  /** Press a tool or a control by its test id. */
  async press(testId) {
    await this.page.getByTestId(testId).click();
  }

  /**
   * Move a range slider to about `value` by clicking its track, the way a person does. A range
   * input cannot be typed into, and its exact value does not matter to a journey.
   */
  async setSlider(testId, value, min = 1, max = 120) {
    const slider = this.page.getByTestId(testId);
    // A control below the fold of a scrolling column has to be brought into view first, or the
    // click lands on whatever is painted at those coordinates.
    await slider.scrollIntoViewIfNeeded();
    const box = await slider.boundingBox();
    if (!box) throw new Error(`no slider ${testId}`);
    const fraction = Math.min(Math.max((value - min) / (max - min), 0), 1);
    await this.page.mouse.click(box.x + box.width * fraction, box.y + box.height / 2);
  }

  /** Press a key. */
  async key(key) {
    await this.page.keyboard.press(key);
  }

  /**
   * Move a range slider to about `fraction` of its travel by clicking the track, the way a
   * person does. The control is found by its accessible label, which is how the camera lane
   * names its sliders.
   */
  async setSliderByLabel(label, fraction) {
    const slider = this.page.getByLabel(label);
    await slider.scrollIntoViewIfNeeded();
    const box = await slider.boundingBox();
    if (!box) throw new Error(`no slider labelled ${label}`);
    await this.page.mouse.click(box.x + box.width * fraction, box.y + box.height / 2);
  }

  /** Go to a frame and wait until the light table has painted it. */
  async gotoFrame(frame) {
    await this.page.getByTestId(`sheet-${frame}`).click();
    await this.page.waitForFunction(
      (expected) =>
        document.querySelector('[data-testid="caption"]')?.textContent?.includes(`Frame ${expected} `) ??
        false,
      frame + 1,
      { timeout: 10_000 },
    );
    // The caption changes with the state; the canvas is painted in an effect after it. Two
    // animation frames later the light table shows the frame that was asked for.
    await this.page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
  }

  /** Hold the current drawing for a typed number of frames. */
  async hold(count) {
    await this.page.getByTestId("hold-count").fill(String(count));
    await this.page.getByTestId("hold-apply").click();
  }

  /** Turn the export's transparent background on, or back to the paper. */
  async setTransparent(on) {
    await this.page.getByTestId("export-background").selectOption(on ? "transparent" : "paper");
  }

  /** Choose what an export has behind the drawing: "paper", "white" or "transparent". */
  async setExportBackground(choice) {
    await this.page.getByTestId("export-background").selectOption(choice);
  }

  /** Import a zip of PNG frames through the real file input. */
  async importSequence(path) {
    await this.page.getByTestId("import-sequence").setInputFiles(path);
  }

  /** Import a file through the Import image control, which opens the browser's file chooser. */
  async importImage(path) {
    const [chooser] = await Promise.all([
      this.page.waitForEvent("filechooser"),
      this.page.getByTestId("import-image").click(),
    ]);
    await chooser.setFiles(path);
  }

  /** Open a project file through the real file input. */
  async openProject(path) {
    await this.page.getByTestId("open-input").setInputFiles(path);
    await this.page.waitForFunction(() => window.__pegbar.state().status.startsWith("Opened"), null, {
      timeout: 30_000,
    });
  }

  /** Add a plane to the scene. */
  async addPlane() {
    await this.page.getByTestId("add-plane").click();
  }

  /** A circle in film pixels, as points for a stroke. */
  static circle(cx, cy, rx, ry = rx, count = 40) {
    const points = [];
    for (let i = 0; i <= count; i += 1) {
      const angle = (i / count) * Math.PI * 2;
      points.push([cx + Math.cos(angle) * rx, cy + Math.sin(angle) * ry]);
    }
    return points;
  }

  /** A straight line in film pixels. */
  static line(x0, y0, x1, y1, count = 8) {
    const points = [];
    for (let i = 0; i <= count; i += 1) {
      const t = i / count;
      points.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]);
    }
    return points;
  }
}

/** Throw unless `condition` holds. */
export function check(condition, message) {
  if (!condition) throw new Error(message);
}

/** Throw unless `left` equals `right`. */
export function checkEqual(left, right, message) {
  if (left !== right) {
    throw new Error(`${message}: expected ${JSON.stringify(right)}, got ${JSON.stringify(left)}`);
  }
}
