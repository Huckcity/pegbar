#!/usr/bin/env node
/**
 * The contrast audit.
 *
 * Loads the built studio, scans every visible piece of text against the background it is actually
 * painted on, then repeats the scan with each control hovered and with each control focused. The
 * thresholds are WCAG AA: 4.5:1 for body text, 3:1 for large text and for the focus ring.
 *
 * Run on its own with `npm run contrast`, or as part of `npm run verify`, which audits the richer
 * recovery studio at both sizes. The report lists every colour pair and the smallest ratio it was
 * measured at, so a change to the tokens is visible.
 */

import { revealing } from "./reveal.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../journeys/package.json", import.meta.url));
const { chromium } = require("playwright");

const here = fileURLToPath(new URL(".", import.meta.url));
const dist = resolve(here, "..", "dist");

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

/**
 * Measure, in the page, every visible text colour against the background behind it. The helpers
 * are installed on `window.__contrast` once per page.
 */
function installContrastHelpers() {
  if (window.__contrast) return;

  const parse = (value) => {
    const match = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/.exec(
      value,
    );
    if (!match) return [0, 0, 0, 0];
    return [
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
      match[4] === undefined ? 1 : Number(match[4]),
    ];
  };

  const over = (fg, bg) => {
    const alpha = fg[3] + bg[3] * (1 - fg[3]);
    if (alpha === 0) return [0, 0, 0, 0];
    return [
      (fg[0] * fg[3] + bg[0] * bg[3] * (1 - fg[3])) / alpha,
      (fg[1] * fg[3] + bg[1] * bg[3] * (1 - fg[3])) / alpha,
      (fg[2] * fg[3] + bg[2] * bg[3] * (1 - fg[3])) / alpha,
      alpha,
    ];
  };

  const channel = (value) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };

  const luminance = (colour) =>
    0.2126 * channel(colour[0]) + 0.7152 * channel(colour[1]) + 0.0722 * channel(colour[2]);

  const contrast = (one, two) => {
    const a = luminance(one);
    const b = luminance(two);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };

  const hex = (colour) =>
    `#${[colour[0], colour[1], colour[2]]
      .map((value) => Math.round(value).toString(16).padStart(2, "0"))
      .join("")}`;

  /** The colour actually behind this element, composited through its transparent ancestors. */
  const effectiveBg = (element) => {
    const chain = [];
    for (let node = element; node; node = node.parentElement) chain.push(node);
    let out = [0, 0, 0, 0];
    for (let index = chain.length - 1; index >= 0; index -= 1) {
      // A nearer opaque background covers the farther one, so walk the whole chain rather than
      // stopping at the first opaque colour (the body ink is opaque, the sheet paper is nearer).
      out = over(parse(getComputedStyle(chain[index]).backgroundColor), out);
    }
    if (out[3] < 1) out = over(out, [23, 20, 16, 1]);
    return out;
  };

  const parentOpacity = (element) => {
    let opacity = 1;
    for (let node = element; node; node = node.parentElement) {
      const value = Number(getComputedStyle(node).opacity);
      if (!Number.isNaN(value)) opacity *= value;
    }
    return opacity;
  };

  const directText = (element) =>
    Array.from(element.childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent?.trim() ?? "")
      .filter(Boolean)
      .join(" ")
      .trim();

  const controlText = (element) => {
    const tag = element.tagName.toLowerCase();
    if (tag === "select") {
      return element.selectedOptions?.[0]?.textContent?.trim() ?? "";
    }
    if (tag === "input") {
      if (["range", "color", "checkbox", "file", "hidden"].includes(element.type)) return "";
      return (element.value || element.placeholder || "").trim();
    }
    if (tag === "textarea") {
      return (element.value || element.placeholder || "").trim();
    }
    return "";
  };

  const isVisible = (element) => {
    if (element.closest("[hidden]")) return false;
    if (element.classList.contains("visually-hidden")) return false;
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility !== "visible") return false;
    if (Number(style.opacity) === 0) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const nameOf = (element) => {
    const testId = element.getAttribute("data-testid");
    const firstClass = element.classList[0];
    return [
      element.tagName.toLowerCase(),
      testId ? `[${testId}]` : "",
      firstClass ? `.${firstClass}` : "",
    ].join("");
  };

  const labelOf = (element) =>
    (
      element.getAttribute("aria-label") ??
      element.getAttribute("aria-labelledby") ??
      directText(element) ??
      ""
    )
      .trim()
      .slice(0, 60);

  /** One measurement: the text colour and the background behind that text. */
  const measure = (element, text, state) => {
    if (!text || !isVisible(element)) return null;
    const style = getComputedStyle(element);
    const fg = parse(style.color);
    const ownBg = parse(style.backgroundColor);
    const parentBg = effectiveBg(element.parentElement ?? element);
    const insideBg = over(ownBg, parentBg);
    const opacity = parentOpacity(element);
    const insideText = over(fg, insideBg);
    const textColour = over([...insideText.slice(0, 3), insideText[3] * opacity], parentBg);
    const bgColour = over([...insideBg.slice(0, 3), insideBg[3] * opacity], parentBg);
    const size = Number.parseFloat(style.fontSize);
    const weight = Number(style.fontWeight);
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    return {
      name: nameOf(element),
      text: text.slice(0, 60),
      fg: hex(textColour),
      bg: hex(bgColour),
      ratio: contrast(textColour, bgColour),
      threshold: large ? 3 : 4.5,
      large,
      state: element.closest(":disabled") ? "disabled" : state,
      tag: element.tagName.toLowerCase(),
      label: labelOf(element),
    };
  };

  const textOf = (element) => directText(element) || controlText(element);

  window.__contrast = {
    scan() {
      const results = [];
      for (const element of document.querySelectorAll("body *")) {
        const tag = element.tagName.toLowerCase();
        if (["script", "style", "option", "template"].includes(tag)) continue;
        const text = textOf(element);
        if (!text) continue;
        const measured = measure(element, text, "normal");
        if (measured) results.push(measured);
      }
      return results;
    },
    hoverTree(root) {
      const results = [];
      for (const element of [root, ...root.querySelectorAll("*")]) {
        const text = textOf(element);
        if (!text) continue;
        const measured = measure(element, text, "hover");
        if (measured) results.push(measured);
      }
      return results;
    },
    focus() {
      const active = document.activeElement;
      if (!active || active === document.body) return null;
      let ringElement = null;
      for (let node = active; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        const width = Number.parseFloat(style.outlineWidth);
        if (
          width > 0 &&
          style.outlineStyle !== "none" &&
          Number(style.opacity) > 0 &&
          parse(style.outlineColor)[3] > 0
        ) {
          ringElement = node;
          break;
        }
      }
      if (!ringElement) {
        return {
          name: nameOf(active),
          text: labelOf(active),
          fg: "#000000",
          bg: "#000000",
          ratio: 1,
          threshold: 3,
          large: false,
          state: "focus",
          missingRing: true,
        };
      }
      const parentBg = effectiveBg(ringElement.parentElement ?? ringElement);
      const ring = over(parse(getComputedStyle(ringElement).outlineColor), parentBg);
      return {
        name: nameOf(ringElement),
        text: labelOf(active),
        fg: hex(ring),
        bg: hex(parentBg),
        ratio: contrast(ring, parentBg),
        threshold: 3,
        large: false,
        state: "focus",
        missingRing: false,
      };
    },
    focusableCount() {
      return Array.from(
        document.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter(isVisible).length;
    },
    isVisible,
  };
}

/** Hover every interactive element and measure the text inside it. */
async function hoverMeasurements(page) {
  const handles = await page.$$(
    'button:not([disabled]), a[href], select:not([disabled]), input:not([disabled]):not([type="range"]):not([type="color"]):not([type="checkbox"]):not([type="file"])',
  );
  const results = [];
  for (const handle of handles) {
    const visible = await handle.evaluate((element) => window.__contrast.isVisible(element));
    if (!visible) continue;
    try {
      await handle.hover({ timeout: 1500 });
    } catch {
      continue;
    }
    const measured = await handle.evaluate((element) => window.__contrast.hoverTree(element));
    results.push(...measured);
  }
  return results;
}

/** Tab through the studio and check the visible focus ring of each stop. */
async function focusMeasurements(page) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  const count = await page.evaluate(() => window.__contrast.focusableCount());
  const results = [];
  const seen = new Set();
  for (let index = 0; index < count + 2; index += 1) {
    await page.keyboard.press("Tab");
    const measured = await page.evaluate(() => window.__contrast.focus());
    if (!measured) continue;
    const key = `${measured.name}|${measured.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(measured);
  }
  return results;
}

/**
 * Audit one studio state at the current viewport. Throws with the failing pairs, and prints the
 * full pair table so the measured colours are on the record.
 *
 * The main studio runs every state. The first-run, keyboard and error surfaces share the button,
 * disabled and focus tokens, so `{ hover: false }` audits their unique text and disabled controls
 * without hovering the same buttons again.
 */
export async function auditContrast(page, label, options = {}) {
  await auditVisible(page, label, options);
  // The rail's other tabs, the Export menu and the folded sections are part of the studio too.
  // Open each one the way a person would and measure what it shows, then put the desk back.
  // A modal dialog owns the page while it is open; there is nothing behind it to open.
  if (await page.evaluate(() => document.querySelector("dialog[open]") !== null)) return;
  const openers = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[hidden][data-reveal-by]")]
        .filter((node) => !node.parentElement?.closest("[hidden]"))
        .map((node) => node.getAttribute("data-reveal-by")),
    ),
  ]);
  for (const opener of openers) {
    const button = page.locator(`[data-testid="${opener}"]`);
    if (!(await button.isVisible()) || !(await button.isEnabled())) continue;
    await button.click();
    await auditVisible(page, `${label}, ${opener} open`, options);
    // A tab is closed by choosing another; everything else closes with a second press.
    if (!opener.startsWith("tab-")) await button.click();
  }
  const first = page.locator('[data-testid="tab-draw"]');
  if (await first.isVisible()) await first.click();
}

async function auditVisible(page, label, { hover: withHover = true, focus: withFocus = true } = {}) {
  await page.evaluate(installContrastHelpers);
  await page.evaluate(() => window.scrollTo(0, 0));

  const normal = await page.evaluate(() => window.__contrast.scan());
  const hover = withHover ? await hoverMeasurements(page) : [];
  const focus = withFocus ? await focusMeasurements(page) : [];

  const all = [...normal, ...hover, ...focus];
  const failures = all.filter((item) => item.ratio + 0.005 < item.threshold);
  const pairs = new Map();
  for (const item of all) {
    const key = `${item.fg} on ${item.bg}`;
    const pair = pairs.get(key) ?? {
      fg: item.fg,
      bg: item.bg,
      min: Infinity,
      count: 0,
      states: new Set(),
    };
    pair.min = Math.min(pair.min, item.ratio);
    pair.count += 1;
    pair.states.add(item.state);
    pairs.set(key, pair);
  }
  const sorted = [...pairs.values()].sort((a, b) => a.min - b.min);
  for (const pair of sorted) {
    console.log(
      `  ${pair.min.toFixed(2)}  ${pair.fg} on ${pair.bg}  (${pair.count} measured, ${[...pair.states].join("/")})`,
    );
  }

  assert.equal(
    failures.length,
    0,
    `${label}: ${failures
      .map(
        (item) =>
          `${item.ratio.toFixed(2)} < ${item.threshold} ${item.state} ${item.name} "${item.text}" ${item.fg} on ${item.bg}${item.missingRing ? " (no focus ring)" : ""}`,
      )
      .join("\n")}`,
  );
  console.log(`contrast ${label}: ${all.length} measurements, ${pairs.size} colour pairs, 0 failures`);

  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    window.scrollTo(0, 0);
  });
  await page.mouse.move(0, 0);
}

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

async function main() {
  const { server, url } = await serve();
  const browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
  const page = revealing(await browser.newPage({ viewport: { width: 1280, height: 900 } }));
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.__pegbar?.state().ready === true, null, {
      timeout: 30_000,
    });
    await page.waitForTimeout(250);
    const start = page.getByRole("button", { name: "Start drawing" });
    if (await start.count()) await start.click();
    await page.waitForTimeout(150);
    await auditContrast(page, "1280x900");
    await page.setViewportSize({ width: 380, height: 800 });
    await page.waitForTimeout(250);
    await auditContrast(page, "380x800");
  } finally {
    await page.close();
    await browser.close();
    await new Promise((done) => server.close(done));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
