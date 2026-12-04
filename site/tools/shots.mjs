// Retakes the studio screenshots in static/made/ from the built studio.
//
// Each picture is the real studio at 1440 by 900, driven by the showcase journey that makes the
// film it shows (journeys/pieces/*.mjs), stopped at the moment the page describes. A wide screen
// gets the whole window; a narrow one gets the light table cut out of the same moment.
//
//   node tools/shots.mjs --app http://127.0.0.1:48731/ [name ...]
//
// --app is a server for app/dist (any static server). Names are the keys of SHOTS below; with no
// name every picture is retaken. PLAYWRIGHT names the Playwright module to drive Chromium with,
// and PEGBAR_LICENCE_KEY lets the PSD picture be a field-size round trip. ImageMagick writes the
// WebP files. Every browser is launched muted.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(ROOT, '..');
const MADE = join(ROOT, 'static', 'made');
const playwrightPath = process.env.PLAYWRIGHT || join(REPO, 'journeys/node_modules/playwright/index.mjs');
const { chromium } = await import(pathToFileURL(playwrightPath).href);
const { Harness } = await import(pathToFileURL(join(REPO, 'journeys/lib/harness.mjs')).href);

const args = process.argv.slice(2);
const appAt = args.indexOf('--app');
if (appAt < 0 || !args[appAt + 1]) {
  console.error('usage: node tools/shots.mjs --app <url of app/dist> [name ...]');
  process.exit(2);
}
const APP = args[appAt + 1].endsWith('/') ? args[appAt + 1] : `${args[appAt + 1]}/`;
const wanted = args.filter((arg, index) => index !== appAt && index !== appAt + 1);

const work = mkdtempSync(join(tmpdir(), 'pegbar-shots-'));
const sizes = {};

class Stop extends Error {}

function webp(png, name) {
  const out = join(MADE, `${name}.webp`);
  execFileSync('magick', [png, '-quality', '84', '-define', 'webp:method=6', out]);
  const [w, h] = execFileSync('magick', ['identify', '-format', '%w %h', out]).toString().split(' ').map(Number);
  sizes[name] = [w, h];
}

/** Let the studio come to rest: pointer off the controls, nothing focused, the canvas painted. */
async function settle(page) {
  await page.mouse.move(700, 12);
  await page.evaluate(() => {
    for (const column of document.querySelectorAll('.studio__tools, .rail, .rail__panel, .tools')) column.scrollTop = 0;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  await page.waitForTimeout(1300);
}

/** The whole window, and the light table cut out of it for a narrow screen. */
async function studio(page, name, { menu = false, note = false } = {}) {
  await settle(page);
  const crop = join(work, `${name}-paper.png`);
  if (note) {
    // The first-run note sits above the light table; the narrow picture keeps both.
    const top = await page.locator('.first-run').boundingBox();
    const table = await page.locator('.table').boundingBox();
    const x = Math.min(top.x, table.x);
    const right = Math.max(top.x + top.width, table.x + table.width);
    await page.screenshot({
      path: crop,
      clip: { x, y: top.y, width: right - x, height: table.y + table.height - top.y },
    });
  } else {
    await page.locator('.table').screenshot({ path: crop });
  }
  webp(crop, `${name}-paper`);
  // The Export menu drops over the corner of the paper, so it opens after the paper is taken.
  if (menu) {
    await exportMenu(page);
    await settle(page);
  }
  const png = join(work, `${name}.png`);
  await page.screenshot({ path: png });
  webp(png, name);
}

/** The paper alone, as it lies on the light table. */
async function paperOnly(page, name) {
  await settle(page);
  const png = join(work, `${name}.png`);
  await page.locator('.table__paper-frame').screenshot({ path: png });
  webp(png, name);
}

const tab = (page, id) => page.getByTestId(`tab-${id}`).click();

/** Open the Export menu if it is shut. */
async function exportMenu(page) {
  const button = page.getByTestId('export-menu');
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
}

/**
 * One entry per journey. `at` maps a journey's own screenshot points to what is taken there;
 * returning true ends the journey, so nothing after it (an export, a publish) runs.
 */
const SHOTS = {
  run: {
    piece: 'sprites',
    at: {
      '02-studio': async (h) => {
        await tab(h.page, 'draw');
        await h.page.getByTestId('export-format').selectOption('spriteSheet');
        await h.page.keyboard.press('Escape');
        await studio(h.page, 'studio-run', { menu: true });
        return true;
      },
    },
  },
  sticker: {
    piece: 'sticker',
    at: {
      '02-sheet-2': async (h) => {
        await tab(h.page, 'draw');
        await studio(h.page, 'studio-sticker');
        return true;
      },
    },
  },
  walk: {
    piece: 'walk',
    at: {
      '02-pose-2': async (h) => {
        await tab(h.page, 'draw');
        await studio(h.page, 'studio-walk');
        return true;
      },
    },
  },
  cutout: {
    piece: 'cutout',
    at: {
      '03-end': async (h) => {
        await h.gotoFrame(23);
        await tab(h.page, 'draw');
        await studio(h.page, 'studio-cutout');
        return true;
      },
    },
  },
  roto: {
    piece: 'roto',
    // The clip before a line is drawn over it: taken as the journey puts the pencil down.
    beforeFirstStroke: async (h) => {
      await paperOnly(h.page, 'roto-reference');
    },
    at: {
      '02-last-trace': async (h) => {
        await tab(h.page, 'draw');
        await studio(h.page, 'studio-roto');
        return true;
      },
    },
  },
  animatic: {
    piece: 'animatic',
    at: {
      '02-panel-01': async (h) => {
        await paperOnly(h.page, 'panel-01');
      },
      '02-panel-07': async (h) => {
        await paperOnly(h.page, 'panel-07');
        await tab(h.page, 'draw');
        await studio(h.page, 'studio-animatic');
      },
      '02-panel-12': async (h) => {
        await paperOnly(h.page, 'panel-12');
        return true;
      },
    },
  },
  captions: {
    piece: 'explainer',
    mic: true,
    at: {
      '03-captions': async (h) => {
        await tab(h.page, 'sound');
        await studio(h.page, 'studio-captions');
        return true;
      },
    },
  },
  short: {
    piece: 'short',
    // The page it is on says the picture was taken in Chrome on Linux, so it is.
    chrome: true,
    at: {
      '03-playing': async (h) => {
        await h.press('play');
        await h.gotoFrame(31);
        await tab(h.page, 'sound');
        await h.page.getByTestId('export-format').selectOption('mp4').catch(() => {});
        await h.page.keyboard.press('Escape');
        await studio(h.page, 'studio-short', { menu: true });
        return true;
      },
    },
  },
  psd: {
    piece: 'psd',
    at: {
      '02-after-import': async (h) => {
        await tab(h.page, 'film');
        await studio(h.page, 'studio-psd');
        return true;
      },
    },
  },
  'ball-template': {
    run: async (h) => {
      await h.open();
      await h.openTemplate('bouncing-ball');
      await tab(h.page, 'draw');
      await studio(h.page, 'studio-ball-template');
    },
  },
  'walk-template': {
    run: async (h) => {
      await h.open();
      await h.openTemplate('walk-cycle');
      await tab(h.page, 'draw');
      await studio(h.page, 'studio-walk-template');
    },
  },
  'first-run': {
    firstRun: true,
    run: async (h) => {
      await h.open();
      await studio(h.page, 'studio-first-run', { note: true });
    },
  },
};

async function take(name, shot) {
  const browser = await chromium.launch({
    channel: shot.chrome ? 'chrome' : undefined,
    args: [
      '--mute-audio',
      ...(shot.mic ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] : []),
    ],
  });
  // A journey may open a second, clean studio of its own; it gets the same start as the first.
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const context = await newContext(options);
    if (!shot.firstRun) {
      await context.addInitScript(() => localStorage.setItem('pegbar.firstRunDone', '1'));
    }
    return context;
  };
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    deviceScaleFactor: 1,
  });
  const out = join(work, name);
  mkdirSync(out, { recursive: true });
  const harness = new Harness(await context.newPage(), out, APP);

  const plainShot = Harness.prototype.shot;
  const plainStroke = Harness.prototype.stroke;
  let drawn = false;
  Harness.prototype.shot = async function (point) {
    const hook = shot.at?.[point];
    if (hook && (await hook(this))) throw new Stop();
    return join(out, `${point}.png`);
  };
  Harness.prototype.stroke = async function (...rest) {
    if (!drawn) {
      drawn = true;
      if (shot.beforeFirstStroke) await shot.beforeFirstStroke(this);
    }
    return plainStroke.apply(this, rest);
  };
  try {
    if (shot.run) await shot.run(harness);
    else {
      const piece = await import(pathToFileURL(join(REPO, 'journeys/pieces', `${shot.piece}.mjs`)).href);
      await piece.default.run(harness);
      throw new Error(`${name}: the journey ended without reaching its picture`);
    }
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
  } finally {
    Harness.prototype.shot = plainShot;
    Harness.prototype.stroke = plainStroke;
    await browser.close();
  }
}

const names = wanted.length > 0 ? wanted : Object.keys(SHOTS);
for (const name of names) {
  const shot = SHOTS[name];
  if (!shot) {
    console.error(`no picture called ${name}; the names are ${Object.keys(SHOTS).join(', ')}`);
    process.exit(2);
  }
  const started = Date.now();
  await take(name, shot);
  console.log(`${name.padEnd(14)} ${((Date.now() - started) / 1000).toFixed(1)}s`);
}
rmSync(work, { recursive: true, force: true });
console.log(JSON.stringify(sizes, null, 1));
