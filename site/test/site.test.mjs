import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from '../tools/build.mjs';
import { TIERS, TODAY, PLANNED, FREE_LINES, PRO_LINES } from '../src/tiers.mjs';
import { MAKES, TEMPLATES } from '../src/config.mjs';
import { JOBS } from '../src/jobs.mjs';
import worker from '../worker.js';

const ROOT = new URL('..', import.meta.url).pathname;
let out;
const jobFile = (job) => `${job.path.slice(1)}index.html`;
const jobPages = JOBS.map(jobFile);
const pages = ['index.html', 'start/index.html', 'manual/index.html', 'switch/index.html', ...jobPages, 'terms/index.html', 'privacy/index.html'];

before(() => {
  out = mkdtempSync(join(tmpdir(), 'pegbar-site-'));
  build({ out });
});

after(() => rmSync(out, { recursive: true, force: true }));

const read = (path) => readFileSync(join(out, path), 'utf8');
const html = () => pages.map((p) => [p, read(p)]);
const visible = (source) =>
  source
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;?/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&rsquo;/g, '’')
    .replace(/\s+/g, ' ')
    .trim();

test('every page is built with a title, canonical, one h1 and the language', () => {
  for (const [path, source] of html()) {
    assert.match(source, /<!doctype html>/i, path);
    assert.match(source, /<html lang="en-GB">/, path);
    assert.match(source, /<title>[^<]+<\/title>/, path);
    assert.match(source, /<link rel="canonical" href="https:\/\/pegbar\.app\//, path);
    assert.equal((source.match(/<h1[\s>]/g) || []).length, 1, `${path} has one h1`);
  }
});

test('the product page states every price and links Pro to Stripe', () => {
  const home = read('index.html');
  const text = visible(home);
  for (const price of ['£0', '£9', '£12', '£9 to £19']) assert.ok(text.includes(price), `price ${price}`);
  for (const tier of ['Free', 'Pro', 'Studio', 'Content packs']) assert.ok(text.includes(tier), `tier ${tier}`);
  for (const label of ['Included today', 'Planned', 'What is not here yet']) {
    assert.ok(text.includes(label), label);
  }
  // The Pro call to action is a Stripe-hosted payment link, and nothing in the build is left as a
  // placeholder for a later integration.
  assert.match(home, /href="https:\/\/buy\.stripe\.com\/[A-Za-z0-9_/]+"/);
  for (const [path, source] of html()) {
    assert.ok(!source.includes('{{'), `${path} still has a placeholder`);
  }
  assert.ok(!text.includes('adds the desktop app'));
  assert.ok(!text.includes('desktop app with Pro'));
  assert.ok(!text.includes('VAT'), 'no VAT line');
});

test('the price table says what each tier does today and keeps planned work apart', () => {
  // The limits are the engine's own: crates/pegbar-core/src/licence.rs gives the free tier 720
  // lines with the mark and Pro 2160 without it.
  const licence = readFileSync(join(ROOT, '..', 'crates/pegbar-core/src/licence.rs'), 'utf8');
  const limits = [...licence.matchAll(/max_export_height: (\d+),\s*watermark: (true|false)/g)].map((m) => [Number(m[1]), m[2]]);
  assert.deepEqual(limits[0], [FREE_LINES, 'true'], 'the free limit is the engine’s');
  assert.deepEqual(limits[1], [PRO_LINES, 'false'], 'the Pro limit is the engine’s');
  assert.equal(FREE_LINES, 720);
  assert.equal(PRO_LINES, 2160);

  const today = (name) => (TIERS.find((tier) => tier.name === name).groups.find((group) => group.label === TODAY)?.items ?? []).join(' ');
  for (const tier of TIERS) {
    for (const group of tier.groups) assert.ok([TODAY, PLANNED].includes(group.label), `${tier.name}: ${group.label}`);
    // What is not built is never under Included today, in any tier.
    assert.ok(
      !/desktop app|scripting|accounts?\b|(?<!lip-)sync|review|batch rendering|shared library|hosted/i.test(today(tier.name)),
      `${tier.name} Included today claims something that is not built: ${today(tier.name)}`,
    );
  }

  // The whole studio is free, up to 720 pixels high with the mark.
  const free = today('Free');
  assert.ok(free.includes('720 pixels high') && free.includes('1280 by 720') && free.includes('Made with Pegbar'), 'the free limit and the mark');
  for (const feature of [/sound/i, /camera/i, /lip-sync/i, /captions/i, /reference plane/i, /templates/i, /library/i, /packs/i, /share link/i, /GIF/, /APNG/, /WebP/, /PNG sequence/, /sprite sheet/, /PSD/, /OpenRaster/, /WebM/, /MP4/]) {
    assert.match(free, feature, `Free includes ${feature}`);
  }

  // Pro changes the mark and the size, and claims no feature as its own.
  const pro = today('Pro');
  assert.ok(pro.includes('Everything in Free') && pro.includes('No mark') && pro.includes('2160 pixels high'), 'Pro is the mark and the size');
  assert.ok(pro.includes('3840 by 2160') && pro.includes('1920 by 1080'));
  assert.ok(!/sound|camera|lip-sync|rotoscope|PSD|OpenRaster|WebM|MP4|APNG|WebP|sprite/i.test(pro), 'Pro claims no feature the free studio has');
  assert.ok(!/1080p|4K export/.test(JSON.stringify(TIERS)));

  // Studio is planned: nothing under Included today and nothing to press.
  const studio = TIERS.find((tier) => tier.name === 'Studio');
  assert.equal(studio.planned, true);
  assert.ok(!studio.groups.some((group) => group.label === TODAY), 'Studio includes nothing today');
  assert.equal(studio.action, '');
  assert.match(studio.body, /not on sale yet/);
  const home = read('index.html');
  const row = home.match(/<li class="tier">\s*<span class="tier__n">03<\/span>[\s\S]*?<\/li>\s*<li class="tier/)[0];
  assert.ok(!/<a\b/.test(row), 'the Studio row has no link or button');
  assert.ok(!home.includes('Ask about Studio'));
});

test('no page describes the first release or the old layout', () => {
  for (const [path, source] of html()) {
    const text = visible(source);
    assert.ok(!/Coming in M\d/.test(text), `${path} has a Coming in Mx label`);
    assert.ok(!/\bM[1-5]\b/.test(text), `${path} names a milestone code`);
    for (const stale of [/export bar/i, /bar at the top/i, /Film panel/, /Library panel/, /Hold 1|Hold 2/, /Import PNG/, /Half or Quarter/, /does not read PSD/, /1080p/]) {
      assert.ok(!stale.test(text), `${path} matches ${stale}`);
    }
  }
  for (const job of JOBS) {
    const text = visible(read(jobFile(job)));
    assert.ok(text.includes('Two-thirds (1280 by 720)'), `${jobFile(job)} names the largest free size`);
    assert.ok(text.includes('2160 pixels high'), `${jobFile(job)} names the Pro limit`);
  }
  const manual = visible(read('manual/index.html'));
  for (const size of ['Double (3840 by 2160)', 'Field size (1920 by 1080)', 'Two-thirds (1280 by 720)', 'Half (960 by 540)', 'Quarter (480 by 270)']) {
    assert.ok(manual.includes(size), `the manual lists ${size}`);
  }
  for (const word of ['GIF', 'APNG', 'Animated WebP', 'PNG sequence', 'Sprite sheet', 'PSD (layered)', 'OpenRaster', 'WebM', 'MP4', 'Atlas JSON', 'Captions (.vtt)', 'Templates', 'Publish', 'Draw', 'Film', 'Sound', 'Library', 'Planes', 'Cues and lip-sync', 'Camera', 'Slip back', 'Delete frame', 'Share link'.toLowerCase(), 'manage link']) {
    assert.ok(manual.includes(word), `the manual names ${word}`);
  }
  const start = visible(read('start/index.html'));
  assert.ok(start.includes('Two-thirds, 1280 by 720') && start.includes('720 pixels high'));
});

test('the manual lists every key the studio has', () => {
  const source = readFileSync(join(ROOT, '..', 'app/src/shortcuts.ts'), 'utf8');
  const table = source.slice(source.indexOf('export const SHORTCUTS'), source.indexOf('];', source.indexOf('export const SHORTCUTS')));
  const shortcuts = [...table.matchAll(/cap: "([^"]+)", what: "([^"]+)"/g)].map((m) => ({ cap: m[1], what: m[2] }));
  assert.ok(shortcuts.length >= 18, `read ${shortcuts.length} shortcuts`);
  const section = read('manual/index.html').match(/<section id="keyboard"[\s\S]*?<\/section>/)[0];
  const keys = new Set([...section.matchAll(/<kbd>([^<]+)<\/kbd>/g)].map((m) => m[1]));
  for (const { cap, what } of shortcuts) {
    // "Ctrl/⌘ ⇧ Z" is written out as Ctrl or ⌘ + Shift + Z; every other cap is one key.
    const last = cap.split(' ').pop();
    assert.ok(keys.has(last), `the manual has the key for “${what}” (${cap})`);
  }
  const rows = (section.match(/<tr><td>/g) || []).length;
  // ← and →, and , and ., share a row each; Ctrl+Y is the one key the table adds.
  assert.equal(rows, shortcuts.length - 2 + 1, 'the manual has a row for every shortcut');
});

test('the legal pages carry the settled seller block and terms', () => {
  const all = read('terms/index.html') + read('privacy/index.html');
  assert.ok(all.includes('ALGD LTD, company number NI744090, 121 Glencam Road, Omagh, Tyrone, BT79 7HB, United Kingdom'));
  assert.ok(all.includes('support@pegbar.app'));
  assert.ok(all.includes('laws of Northern Ireland'));
  assert.ok(all.includes('fees paid in the 12 months before the claim'));
  assert.ok(all.includes('14 days of a charge'));
  assert.ok(all.includes('48 hours'));
  assert.ok(all.includes('within 30 days'));
  assert.ok(all.includes('within 7 days'));
  assert.ok(all.includes('Stripe, Inc.'));
  assert.ok(all.includes('Fly.io'));
  assert.ok(all.includes('ExtensionPay'));
  assert.ok(all.includes('one session cookie'));
  assert.ok(all.includes('no analytics cookies'));
  assert.ok(!all.includes('VAT'));
  assert.ok(!visible(all).includes('{{'));
});

test('company details are on the legal pages only, never in the footer', () => {
  for (const path of ['index.html', 'start/index.html', 'manual/index.html', 'switch/index.html', ...jobPages]) {
    const source = read(path);
    assert.ok(!source.includes('ALGD LTD'), `${path} has no entity line`);
    assert.ok(!source.includes('NI744090'), `${path} has no company number`);
    assert.ok(!source.includes('121 Glencam'), `${path} has no address`);
  }
});

test('every page carries the analytics beacon and the browser error beacon', () => {
  for (const [path, source] of html()) {
    assert.ok(source.includes('06995c55049c44a690db2415803dc9a5'), `analytics token in ${path}`);
    assert.ok(source.includes('https://static.cloudflareinsights.com/beacon.min.js'), `analytics script in ${path}`);
    assert.ok(source.includes('<script src="/err.js" defer></script>'), `error beacon script in ${path}`);
  }
  assert.ok(read('err.js').includes('https://lookout.adam-p-gibbons.workers.dev/err'));
  assert.ok(read('_headers').includes('https://lookout.adam-p-gibbons.workers.dev'));
});

test('the JSON-LD parses and the home graph carries the offers', () => {
  const home = read('index.html');
  const blocks = [...home.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  assert.ok(blocks.length >= 1);
  const app = blocks.flatMap((b) => b['@graph'] || [b]).find((node) => node['@type'] === 'SoftwareApplication');
  assert.ok(app, 'SoftwareApplication node');
  // Only what is on sale is an offer: Studio and paid packs are planned.
  const prices = app.offers.map((offer) => offer.price ?? offer.lowPrice).sort();
  assert.deepEqual(prices, ['0', '9']);
  assert.match(app.offers.find((offer) => offer.name === 'Free').description, /720 pixels high/);
  assert.match(app.offers.find((offer) => offer.name === 'Pro').description, /2160 pixels high/);
  for (const path of ['start/index.html', 'manual/index.html', 'switch/index.html', ...jobPages]) {
    const source = read(path);
    const json = [...source.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
    assert.ok(json.length >= 1, path);
  }
});

test('the sitemap lists every page and robots points at it', () => {
  const sitemap = read('sitemap.xml');
  for (const path of ['/', '/start/', '/manual/', '/switch/', ...JOBS.map((job) => job.path), '/terms/', '/privacy/']) {
    assert.ok(sitemap.includes(`<loc>https://pegbar.app${path}</loc>`), path);
  }
  assert.ok(!sitemap.includes('/404'));
  assert.ok(read('robots.txt').includes('Sitemap: https://pegbar.app/sitemap.xml'));
});

test('every internal link resolves to a built file', () => {
  const fileFor = (path) => join(out, path === '/' ? 'index.html' : path.endsWith('/') ? `${path}index.html` : path);
  for (const [page, source] of html()) {
    for (const match of source.matchAll(/href="([^"]+)"/g)) {
      // The studio is another directory's build, mounted at /app/; a link into it may name a
      // library template to start from.
      const href = match[1].split('#')[0].split('?')[0];
      if (!href.startsWith('/') || href === '/app/') continue;
      assert.ok(existsSync(fileFor(href)), `${page} links to ${href}`);
    }
  }
});

test('every job page answers its search with a title, a description, steps, a real picture and a way in', () => {
  assert.ok(JOBS.length >= 7, 'at least seven job pages');
  assert.deepEqual(JOBS.map((job) => job.path).sort(), MAKES.map((make) => make.path).sort());
  const titles = new Set();
  for (const job of JOBS) {
    const file = jobFile(job);
    const source = read(file);
    const text = visible(source);
    const title = source.match(/<title>([^<]+)<\/title>/)[1];
    const description = source.match(/<meta name="description" content="([^"]+)"/)[1];
    const h1 = visible(source.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)[1]);

    // The words of the search are in the title or the heading, and no two pages share a title.
    const words = job.term.split(' ').filter((word) => !['for', 'by', 'software', 'maker'].includes(word));
    for (const word of words) {
      assert.ok(`${title} ${h1}`.toLowerCase().replace(/-/g, ' ').includes(word), `${file}: "${word}" is in the title or the heading`);
    }
    assert.ok(!titles.has(title), `${file} has its own title`);
    titles.add(title);
    assert.ok(title.endsWith('| Pegbar'), `${file} title names the product`);
    assert.ok(description.length >= 110 && description.length <= 180, `${file} description is ${description.length} characters`);
    assert.ok(source.includes(`<link rel="canonical" href="https://pegbar.app${job.path}">`), `${file} canonical`);

    // The steps are a numbered list of at least four, each with its own heading.
    const steps = source.match(/<ol class="steps steps--job">([\s\S]*?)<\/ol>/);
    assert.ok(steps, `${file} has its steps`);
    assert.ok((steps[1].match(/<h3>/g) || []).length >= 4, `${file} has at least four steps`);

    // The primary button goes into the studio, from a library template where one fits.
    const buttons = [...source.matchAll(/<a class="buy" href="([^"]+)"/g)].map((match) => match[1]);
    assert.ok(buttons.some((href) => href.startsWith('/app/')), `${file} has a button into the studio`);

    // What is free and what Pro costs are on the page, from the same prices as the price table.
    assert.ok(text.includes('£0') && text.includes('£9'), `${file} states the prices`);
    assert.ok(text.includes('720 pixels high'), `${file} states the free export limit`);
    assert.ok(text.includes('What Pegbar does not do'), `${file} says what it does not do`);

    // Two or three sibling pages are linked from the body, not counting the footer.
    const main = source.match(/<main id="main">([\s\S]*?)<\/main>/)[1];
    const siblings = new Set(
      [...main.matchAll(/href="([^"#?]+)"/g)].map((match) => match[1]).filter((href) => href !== job.path && JOBS.some((other) => other.path === href)),
    );
    assert.ok(siblings.size >= 2, `${file} links ${siblings.size} sibling pages`);

    // The JSON-LD names the page and its picture.
    const ld = [...source.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((match) => JSON.parse(match[1]));
    const node = ld.find((entry) => entry['@type'] === 'WebPage');
    assert.equal(node.url, `https://pegbar.app${job.path}`);
    assert.equal(node.primaryImageOfPage.url, `https://pegbar.app${job.image}`);
    assert.ok(existsSync(join(out, job.image)), `${file} picture ${job.image}`);
  }
});

test('every link into the studio names a template the library has', () => {
  const library = JSON.parse(readFileSync(join(ROOT, '..', 'library/manifest.json'), 'utf8'));
  const ids = library.templates.map((template) => template.id);
  assert.deepEqual([...TEMPLATES].sort(), [...ids].sort(), 'the site knows the library’s templates');
  let links = 0;
  for (const [page, source] of html()) {
    for (const match of source.matchAll(/href="\/app\/\?template=([^"]*)"/g)) {
      links += 1;
      assert.ok(ids.includes(match[1]), `${page} names a template the library has: ${match[1]}`);
    }
  }
  assert.ok(links >= 8, `${links} template links`);
});

test('every picture on a job page is a file in the build, with its size and a description', () => {
  for (const job of JOBS) {
    const file = jobFile(job);
    const source = read(file);
    const images = [...source.matchAll(/<img\b[^>]*>/g)].map((match) => match[0]);
    assert.ok(images.length >= 2, `${file} has at least two pictures`);
    for (const tag of images) {
      const src = tag.match(/src="([^"]+)"/)[1];
      assert.ok(src.startsWith('/made/'), `${file}: ${src} is something made in Pegbar`);
      assert.ok(existsSync(join(out, src)), `${file}: ${src} is in the build`);
      assert.match(tag, /width="\d+" height="\d+"/, `${file}: ${src} has its size`);
      assert.ok(tag.match(/alt="([^"]+)"/)[1].length > 20, `${file}: ${src} is described`);
    }
    for (const match of source.matchAll(/srcset="([^"]+)"/g)) {
      assert.ok(existsSync(join(out, match[1])), `${file}: ${match[1]} is in the build`);
    }
    // The pictures at the top of the page are wanted at once; the rest wait until they are
    // scrolled to. The storyboard page opens with three panels, so the top can be up to three.
    const eager = images.filter((tag) => tag.includes('fetchpriority="high"')).length;
    assert.ok(eager >= 1 && eager <= 3, `${file} loads its opening pictures at once`);
    assert.ok(images.slice(eager).every((tag) => tag.includes('loading="lazy"')), `${file} leaves the rest lazy`);
  }
  // A PNG says what it is, and the sprite sheet is the size its atlas on the page says.
  const sheet = readFileSync(join(out, 'made/run-sheet.png'));
  assert.equal(sheet.toString('ascii', 1, 4), 'PNG');
  assert.equal(sheet.readUInt32BE(16), 1440);
  assert.equal(sheet.readUInt32BE(20), 540);
  const sprite = read('sprite-sheet-maker/index.html');
  assert.ok(sprite.includes('&quot;width&quot;: 1440') && sprite.includes('&quot;height&quot;: 540'));
});

test('the home page and every footer list the job pages, and the header stays short', () => {
  const home = read('index.html');
  const section = home.match(/<section class="section wrap" id="make"[\s\S]*?<\/section>/);
  assert.ok(section, 'the home page has a What you can make section');
  for (const make of MAKES) {
    assert.ok(section[0].includes(`href="${make.path}"`), `home links ${make.path}`);
  }
  for (const [path, source] of html()) {
    const footer = source.match(/<footer class="foot">[\s\S]*?<\/footer>/)[0];
    assert.ok(footer.includes('What you can make'), `${path} footer has the group`);
    for (const make of MAKES) {
      assert.ok(footer.includes(`<a href="${make.path}"`), `${path} footer links ${make.path}`);
    }
    // The legal lines are where they were.
    assert.ok(footer.includes('<a href="/terms/">Terms</a>') && footer.includes('<a href="/privacy/">Privacy</a>'), `${path} footer legal links`);
    assert.ok(footer.includes('© 2026 Pegbar. Made for people who draw.'), `${path} footer note`);
    const header = source.match(/<header class="bar">[\s\S]*?<\/header>/)[0];
    assert.equal((header.match(/<a /g) || []).length, 7, `${path} header has the brand, five links and the buy button`);
  }
});

test('the switching page answers the Adobe Animate alternative search and names controls the studio has', () => {
  const source = read('switch/index.html');
  const text = visible(source);
  assert.match(source, /<title>[^<]*Adobe Animate alternative[^<]*<\/title>/);
  assert.match(visible(source.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)[1]), /Adobe Animate/);
  for (const price of ['US$22.99', '£207', '£926', '£9']) assert.ok(text.includes(price), price);
  assert.ok(text.includes('Import sequence'));
  assert.ok(!text.includes('Import PNG'), 'the studio has no Import PNG button');
  assert.ok(!/Hold 1|Hold 2/.test(text), 'the studio has no Hold 1 or Hold 2 button');
});

test('no page styles itself inline, because the site policy would refuse it', () => {
  for (const [path, source] of html()) {
    assert.ok(!/\sstyle="/.test(source), `${path} has an inline style`);
    assert.ok(!/<style\b/.test(source), `${path} has a style element`);
  }
});

test('the job pages keep to plain copy', () => {
  // The set-up-and-twist shapes the house copy rules name, and a claim of privacy as a pitch.
  const twists = [/, not (a |an |the |just |only |your )?[a-z’'-]+( [a-z’'-]+){0,4}[.!]/i, /[—–] not\b/, /\brather than\b/i, /\bnot (just |only |merely )[a-z’'-]+( [a-z’'-]+){0,5},? but\b/i];
  for (const job of JOBS) {
    const file = jobFile(job);
    const source = read(file);
    const text = visible(source.match(/<main id="main">([\s\S]*?)<\/main>/)[1]);
    for (const pattern of twists) assert.ok(!pattern.test(text), `${file} matches ${pattern}`);
    assert.ok(!/<(em|i)\b/.test(source), `${file} has no italic payoff line`);
    assert.ok((text.match(/stay on your machine/g) || []).length <= 1, `${file} states where files stay at most once`);
    assert.ok(!/\bprivate\b|\bprivacy\b/i.test(text), `${file} does not pitch privacy`);
    assert.ok(!/\bcolor\b|\bcenter\b|\blicense\b/.test(text), `${file} uses British spelling`);
  }
});

test('the pages carry no implementation talk or coming-later promises', () => {
  const forbidden = [/repository/i, /\brepo\b/i, /\bdeploy(ed|s|ing|ment)?\b/i, /\bbackend\b/i, /\bAPI\b/, /\bworkflow\b/i, /\broadmap\b/i, /coming soon/i, /coming later/i, /\bMVP\b/, /\bv0\b/, /\bv1\b/, /\bTODO\b/];
  for (const [page, source] of html()) {
    const text = visible(source);
    for (const pattern of forbidden) assert.ok(!pattern.test(text), `${page} matches ${pattern}`);
  }
});

test('paragraphs have no measure cap and the CSS keeps a paper accent', () => {
  const css = readFileSync(join(ROOT, 'src/styles.css'), 'utf8');
  for (const match of css.matchAll(/(^|\n)\s*(p|\.prose-page p|\.legal p)\s*\{([^}]*)\}/g)) {
    assert.ok(!/max-width\s*:\s*(?!none)/.test(match[3]), `paragraph cap: ${match[0]}`);
  }
  assert.ok(css.includes('--accent: #9f2f22'));
});

test('the worker redirects www to the apex and preserves the path and query', async () => {
  const env = {
    ASSETS: {
      fetch: async () => new Response('<html>asset</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    },
  };
  const paths = ['/', '/start/', '/manual/?x=1', '/terms/', '/privacy/', '/og.png', '/a/b/c?q=two&r=3'];
  for (const path of paths) {
    const response = await worker.fetch(new Request(`https://www.pegbar.app${path}`), env);
    assert.equal(response.status, 301);
    assert.equal(response.headers.get('location'), `https://pegbar.app${path}`);
  }
  const apex = await worker.fetch(new Request('https://pegbar.app/'), env);
  assert.equal(apex.status, 200);
  assert.equal(await apex.text(), '<html>asset</html>');
  assert.equal(apex.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(apex.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
});

test('the address the site had before its domain redirects to the apex, and a preview is served', async () => {
  const assets = {
    fetch: async () => new Response('<html>asset</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  };
  const old = 'https://pegbar-site.adam-p-gibbons.workers.dev';
  for (const path of ['/', '/app/', '/app/?template=walk-cycle', '/prices/']) {
    const response = await worker.fetch(new Request(`${old}${path}`), { ASSETS: assets });
    assert.equal(response.status, 301);
    assert.equal(response.headers.get('location'), `https://pegbar.app${path}`);
  }
  const preview = await worker.fetch(new Request(`${old}/`), { ASSETS: assets, PREVIEW: '1' });
  assert.equal(preview.status, 200);
});

test('the share image is a 1200 by 630 PNG and the fonts are bundled', () => {
  const png = readFileSync(join(out, 'og.png'));
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
  for (const file of [
    'styles.css',
    'favicon.svg',
    'fonts/familjen-grotesk-latin-400-normal.woff2',
    'fonts/familjen-grotesk-latin-700-normal.woff2',
    'fonts/courier-prime-latin-400-normal.woff2',
  ]) {
    assert.ok(existsSync(join(out, file)), file);
  }
});

test('a built studio is mounted at /app/ and an absent one is skipped', () => {
  const appSrc = mkdtempSync(join(tmpdir(), 'pegbar-app-src-'));
  mkdirSync(join(appSrc, 'assets'), { recursive: true });
  writeFileSync(join(appSrc, 'index.html'), '<!doctype html><p>studio</p>');
  writeFileSync(join(appSrc, 'assets/app.js'), 'console.log(1)');

  const mounted = mkdtempSync(join(tmpdir(), 'pegbar-site-app-'));
  const result = build({ out: mounted, appDist: appSrc });
  assert.equal(result.app, true);
  assert.match(readFileSync(join(mounted, 'app/index.html'), 'utf8'), /studio/);
  assert.ok(existsSync(join(mounted, 'app/assets/app.js')));

  const skipped = mkdtempSync(join(tmpdir(), 'pegbar-site-noapp-'));
  const missing = build({ out: skipped, appDist: join(appSrc, 'missing') });
  assert.equal(missing.app, false);
  assert.ok(!existsSync(join(skipped, 'app')));

  for (const dir of [appSrc, mounted, skipped]) rmSync(dir, { recursive: true, force: true });
});

test('the app has its own CSP and the site policy stays strict', () => {
  const headers = read('_headers');
  assert.ok(headers.includes('/app/*'));
  assert.ok(headers.includes("script-src 'self' 'wasm-unsafe-eval'"));
  assert.ok(headers.includes("style-src 'self' 'unsafe-inline'"));
  assert.ok(headers.includes("media-src 'self' blob:"));
  assert.ok(headers.includes("connect-src 'self' blob:"));
  assert.ok(headers.includes("object-src 'none'"));
});

test("the studio's own paths allow blob media and the microphone, and the site does not", async () => {
  const env = {
    ASSETS: {
      fetch: async () => new Response('<html>studio</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    },
  };
  // A video imported onto a reference plane is a blob: media element, and a sound take is the
  // microphone. The site-wide policy refuses both, so the Worker has to say otherwise for the
  // studio's paths or those two features are dead on the deployed site and alive everywhere else.
  const studio = await worker.fetch(new Request('https://pegbar.app/app/'), env);
  assert.match(studio.headers.get('content-security-policy'), /media-src 'self' blob:/);
  // The studio publishes to the films Worker, which is another origin: without this the upload
  // is refused by the browser before it leaves the page.
  assert.match(
    studio.headers.get('content-security-policy'),
    /connect-src[^;]*https:\/\/films\.pegbar\.app/,
  );
  assert.equal(studio.headers.get('permissions-policy'), 'camera=(), microphone=(self), geolocation=()');

  const site = await worker.fetch(new Request('https://pegbar.app/'), env);
  assert.equal(site.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
  assert.equal(site.headers.get('content-security-policy'), null);
});

test('the Worker config has observability and the lookout tail consumer', () => {
  const source = readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8');
  const config = JSON.parse(source.replace(/^\s*\/\/.*$/gm, ''));
  assert.equal(config.observability.enabled, true);
  assert.deepEqual(config.tail_consumers, [{ service: 'lookout-tail' }]);
  assert.equal(config.assets.run_worker_first, true);
  assert.equal(config.assets.binding, 'ASSETS');
  assert.ok(config.routes.some((route) => route.pattern === 'www.pegbar.app'));
  assert.ok(config.routes.some((route) => route.pattern === 'pegbar.app'));
});
