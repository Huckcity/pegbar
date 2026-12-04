// The manage link and the CC toggle: the markup the player page carries, the
// script route the CSP allows, and the request the script really makes. The
// script is run in a small fake DOM by node:vm so the assertions are about its
// behaviour, not only about the strings in its source.

import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { PLAYER_SCRIPT } from "../src/player-script.js";
import { makeWorld, mp4, partsFor, vtt } from "./world.mjs";

const POLICY =
  "default-src 'none'; img-src 'self'; media-src 'self'; script-src 'self'; " +
  "connect-src 'self'; style-src 'unsafe-inline'; font-src 'self'; form-action 'self'; " +
  "base-uri 'none'; frame-ancestors 'none'";

class FakeElement {
  constructor(id, { hidden = false, text = "", attributes = {} } = {}) {
    this.id = id;
    this.hidden = hidden;
    this.disabled = false;
    this.textContent = text;
    this.attributes = { ...attributes };
    this.listeners = new Map();
    this.removed = false;
    this.focusCount = 0;
  }

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }

  click() {
    for (const listener of this.listeners.get("click") || []) listener({ type: "click" });
  }

  getAttribute(name) {
    return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  remove() {
    this.removed = true;
  }

  focus() {
    this.focusCount += 1;
  }
}

/**
 * The nodes the player page renders, plus a location, a history that records
 * replaceState and a fetch that answers `status`. `track` adds a caption track.
 */
function fakePlayer({ hash = "", status = 200, track = null } = {}) {
  const nodes = new Map();
  const add = (id, options) => {
    const node = new FakeElement(id, options);
    nodes.set(id, node);
    return node;
  };

  const film = add("film", { attributes: { "data-film-id": "film_test000000000000" } });
  const manage = add("manage", { hidden: true });
  const button = add("manage-unpublish", { text: "Unpublish this film" });
  const statusNode = add("manage-status", { hidden: true });
  const filmView = add("film-view");
  const report = add("report");
  const unpublished = add("unpublished", { hidden: true });
  const unpublishedHeading = add("unpublished-heading");
  const video = add("video");
  video.textTracks = track ? [track] : [];
  const ccToggle = add("cc-toggle", { hidden: true });

  const document = {
    title: "A film · Pegbar",
    getElementById: (id) => nodes.get(id) || null,
    querySelector: (selector) => {
      if (selector === "[data-film-id]") return film;
      if (selector === "video") return video;
      return null;
    },
  };
  const location = { hash, pathname: "/f/a-film", search: "" };
  const history = {
    calls: [],
    replaceState(state, title, url) {
      this.calls.push({ state, title, url });
    },
  };
  const fetchCalls = [];
  const fetch = (url, init) => {
    fetchCalls.push([url, init]);
    return Promise.resolve({ ok: status >= 200 && status < 300, status });
  };

  vm.runInNewContext(
    PLAYER_SCRIPT,
    { document, location, history, fetch, URLSearchParams, encodeURIComponent, Promise, console },
    { filename: "player.js" },
  );

  return {
    film,
    manage,
    button,
    status: statusNode,
    filmView,
    report,
    unpublished,
    unpublishedHeading,
    video,
    ccToggle,
    document,
    location,
    history,
    fetchCalls,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("the player page carries its film id and a hidden manage section", async () => {
  const world = await makeWorld();
  const created = (await world.publish({ title: "Manageable" })).json;
  const page = await world.send(`/f/${created.slug}`);

  assert.equal(page.status, 200);
  assert.ok(page.text.includes(`<article class="film" data-film-id="${created.id}">`));
  assert.match(
    page.text,
    /<section class="manage" id="manage" data-testid="manage-section" aria-labelledby="manage-heading" hidden>/,
  );
  assert.match(
    page.text,
    /<button type="button" id="manage-unpublish" data-testid="manage-unpublish">Unpublish this film<\/button>/,
  );
  assert.match(
    page.text,
    /<p class="manage-status" id="manage-status" data-testid="manage-result" role="status" hidden><\/p>/,
  );
  assert.match(page.text, /<script src="\/player\.js" defer><\/script>/);
  // An ordinary share link has no key, and the server never sees one.
  assert.equal(page.text.includes("#manage="), false);
});

test("the gallery loads no script and every page keeps the strict policy", async () => {
  const world = await makeWorld();
  const created = (await world.publish({ title: "Plain" })).json;

  const page = await world.send(`/f/${created.slug}`);
  assert.equal(page.headers.get("content-security-policy"), POLICY);

  const gallery = await world.send("/gallery");
  assert.equal(gallery.text.includes("player.js"), false);
  assert.equal(gallery.headers.get("content-security-policy"), POLICY);
});

test("the player script is its own route, allowed by script-src 'self'", async () => {
  const world = await makeWorld();
  const response = await world.send("/player.js");

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.match(response.text, /X-Pegbar-Manage/);
  assert.match(response.text, /"\/api\/films\/" \+ encodeURIComponent\(filmId\) \+ "\/unpublish"/);
  assert.match(response.text, /history\.replaceState/);
  // No markup sinks and no inline handler: the DOM only ever gets text.
  assert.equal(/innerHTML|outerHTML|document\.write|eval\(/.test(response.text), false);
  assert.equal(/"onclick"|onerror=/.test(response.text), false);

  const head = await world.send("/player.js", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.bytes.length, 0);
  assert.equal(head.headers.get("content-type"), "text/javascript; charset=utf-8");
});

test("the manage key is stripped from the URL and sent only in the unpublish header", async () => {
  const player = fakePlayer({ hash: "#manage=s3cret-key" });

  assert.equal(player.manage.hidden, false);
  assert.deepEqual(player.history.calls, [
    { state: null, title: "", url: "/f/a-film" },
  ]);

  player.button.click();
  await flush();

  assert.equal(player.fetchCalls.length, 1);
  const [url, init] = player.fetchCalls[0];
  assert.equal(url, "/api/films/film_test000000000000/unpublish");
  assert.equal(init.method, "POST");
  assert.equal(init.headers["X-Pegbar-Manage"], "s3cret-key");
  assert.equal(url.includes("s3cret-key"), false);
  assert.equal(JSON.stringify(init).includes("s3cret-key"), true);
  assert.equal(JSON.stringify(init.headers).includes("s3cret-key"), true);

  // 200: the player and report form go, and the gone view takes their place.
  assert.equal(player.filmView.removed, true);
  assert.equal(player.report.removed, true);
  assert.equal(player.manage.removed, true);
  assert.equal(player.status.removed, false);
  assert.equal(player.status.hidden, false);
  assert.equal(player.status.textContent, "The film has been taken down.");
  assert.equal(player.unpublished.hidden, false);
  assert.equal(player.filmView.hidden, false);
  assert.equal(player.unpublishedHeading.focusCount, 1);
  assert.equal(player.document.title, "This film is no longer published · Pegbar");
  assert.equal(player.film.getAttribute("data-state"), "unpublished");
});

test("a wrong manage key says so and offers nothing else", async () => {
  const player = fakePlayer({ hash: "#manage=wrong-key", status: 403 });

  assert.equal(player.manage.hidden, false);
  player.button.click();
  await flush();

  assert.match(player.status.textContent, /manage key is not right/);
  assert.equal(player.button.hidden, true);
  assert.equal(player.manage.removed, false);
  assert.equal(player.filmView.removed, false);
  assert.equal(player.unpublished.hidden, true);
});

test("an ordinary share link never reveals the manage section", async () => {
  const player = fakePlayer();

  assert.equal(player.manage.hidden, true);
  assert.deepEqual(player.history.calls, []);
  player.button.click();
  await flush();
  assert.equal(player.fetchCalls.length, 0);
  assert.equal(player.manage.hidden, true);
  assert.equal(player.status.hidden, true);
  assert.equal(player.unpublished.hidden, true);
});

test("the CC toggle appears for a caption track and turns it on and off", () => {
  const track = { mode: "showing" };
  const player = fakePlayer({ track });

  assert.equal(player.ccToggle.hidden, false);
  assert.equal(player.ccToggle.getAttribute("aria-pressed"), "true");
  assert.equal(player.ccToggle.getAttribute("title"), "Captions are on");

  player.ccToggle.click();
  assert.equal(track.mode, "disabled");
  assert.equal(player.ccToggle.getAttribute("aria-pressed"), "false");
  assert.equal(player.ccToggle.getAttribute("title"), "Captions are off");

  player.ccToggle.click();
  assert.equal(track.mode, "showing");
  assert.equal(player.ccToggle.getAttribute("aria-pressed"), "true");
});

test("the player page styles its captions and offers a CC control", async () => {
  const world = await makeWorld();
  const created = (
    await world.upload(
      partsFor({
        file: mp4,
        captions: vtt,
        meta: { title: "Captioned", mime: "video/mp4" },
      }),
    )
  ).json;
  const page = await world.send(`/f/${created.slug}`);

  assert.match(page.text, /video::cue \{/);
  assert.match(page.text, /background-color: rgba\(22, 25, 28, 0\.86\)/);
  assert.match(page.text, /color: #fffdf8/);
  assert.match(page.text, /font-family: system-ui/);
  assert.match(
    page.text,
    /<button type="button" class="cc-toggle" id="cc-toggle" aria-pressed="true" aria-label="Captions" title="Captions are on" hidden>CC<\/button>/,
  );
});

test("a film without captions has no CC toggle and no video errors", async () => {
  const world = await makeWorld();
  const created = (await world.publish({ title: "Silent" })).json;
  const page = await world.send(`/f/${created.slug}`);

  assert.equal(page.text.includes('id="cc-toggle"'), false);
});
