import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from '../tools/build.mjs';
import { TIERS } from '../src/tiers.mjs';
import worker from '../worker.js';

const ROOT = new URL('..', import.meta.url).pathname;
let out;
const pages = ['index.html', 'start/index.html', 'manual/index.html', 'switch/index.html', 'terms/index.html', 'privacy/index.html'];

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
  for (const price of ['£0', '£79', '£12', '£9 to £19']) assert.ok(text.includes(price), `price ${price}`);
  for (const tier of ['Free', 'Pro', 'Studio', 'Content packs']) assert.ok(text.includes(tier), `tier ${tier}`);
  for (const label of ['Included today', 'Coming in M2', 'Coming in M3', 'Coming in M4', 'What is not here yet']) {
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

test('the price table keeps M1 and every milestone separate', () => {
  const allowed = new Set(['Included today', 'Coming in M2', 'Coming in M3', 'Coming in M4']);
  const later = /desktop app|4K|8K|sound|MP4|WebM|APNG|WebP|PSD|OpenRaster|share link|hosted|rotoscope|lip-sync|scripting|camera that moves|batch rendering/i;
  for (const tier of TIERS) {
    const labels = tier.groups.map((group) => group.label);
    assert.ok(labels.includes('Included today'), `${tier.name} has Included today`);
    for (const label of labels) assert.ok(allowed.has(label), `${tier.name}: ${label}`);
    const included = tier.groups.find((group) => group.label === 'Included today').items.join(' ');
    assert.ok(!later.test(included), `${tier.name} Included today claims a later feature: ${included}`);
  }
  const pro = TIERS.find((tier) => tier.name === 'Pro');
  assert.ok(pro.groups.find((group) => group.label === 'Coming in M4').items.some((item) => /desktop app/i.test(item)));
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
  for (const path of ['index.html', 'start/index.html', 'manual/index.html', 'switch/index.html']) {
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
  const prices = app.offers.map((offer) => offer.price ?? offer.lowPrice).sort();
  assert.deepEqual(prices, ['0', '12', '79', '9']);
  assert.ok(app.offers.some((offer) => offer.highPrice === '19'));
  for (const path of ['start/index.html', 'manual/index.html', 'switch/index.html']) {
    const source = read(path);
    const json = [...source.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
    assert.ok(json.length >= 1, path);
  }
});

test('the sitemap lists every page and robots points at it', () => {
  const sitemap = read('sitemap.xml');
  for (const path of ['/', '/start/', '/manual/', '/switch/', '/terms/', '/privacy/']) {
    assert.ok(sitemap.includes(`<loc>https://pegbar.app${path}</loc>`), path);
  }
  assert.ok(!sitemap.includes('/404'));
  assert.ok(read('robots.txt').includes('Sitemap: https://pegbar.app/sitemap.xml'));
});

test('every internal link resolves to a built file', () => {
  const fileFor = (path) => join(out, path === '/' ? 'index.html' : path.endsWith('/') ? `${path}index.html` : path);
  for (const [page, source] of html()) {
    for (const match of source.matchAll(/href="([^"]+)"/g)) {
      const href = match[1].split('#')[0];
      if (!href.startsWith('/') || href === '/app/') continue;
      assert.ok(existsSync(fileFor(href)), `${page} links to ${href}`);
    }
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
    /connect-src[^;]*https:\/\/pegbar-films\.adam-p-gibbons\.workers\.dev/,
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
