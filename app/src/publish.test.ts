import { afterEach, describe, expect, it, vi } from "vitest";
import type { Cue, Film, Scene } from "./model";
import {
  DEFAULT_PUBLISH_ORIGIN,
  filmIdentity,
  forgetPublish,
  manageKeyOf,
  publishError,
  publishFilm,
  publishForm,
  publishMeta,
  publishOrigin,
  recallPublish,
  rememberPublish,
  unpublishFilm,
  type KeyValueStore,
  type PublishRecord,
} from "./publish";

function cue(id: number, frame: number, kind: Cue["kind"], text: string): Cue {
  return { id, frame, kind, text, viseme: null };
}

function scene(id: number, length: number, cues: Cue[] = []): Scene {
  return {
    id,
    name: `Scene ${id}`,
    length,
    planes: [],
    camera: { keys: [], guideFields: 0, safeAction: 0.9, safeTitle: 0.8, showGuides: false },
    cues,
    background: null,
  };
}

function film(scenes: Scene[] = [scene(1, 48, [cue(1, 0, "dialogue", "Hello")])]): Film {
  return {
    format: 1,
    id: 1,
    meta: {
      title: "Test film",
      author: "Ada",
      createdUnix: 1_700_000_000,
      modifiedUnix: 1_700_000_000,
      notes: "",
    },
    fps: { num: 24, den: 1 },
    field: { w: 1920, h: 1080, dpi: 96 },
    pegbar: { center: { x: 0.5, y: 0 }, pegSpacing: 60, holeRadius: 4, visible: false },
    paper: null,
    palette: { id: 1, name: "Ink", swatches: [] },
    scenes,
    drawings: [],
    sound: { tracks: [] },
    settings: {
      onion: {
        before: 1,
        after: 1,
        opacity: 0.35,
        previous: { r: 96, g: 130, b: 172, a: 255 },
        next: { r: 206, g: 112, b: 64, a: 255 },
        allPlanes: false,
      },
      loopPlayback: false,
      playRange: null,
      showPegbar: false,
      showField: false,
      simulatePressure: false,
      activeScene: 1,
      activePlane: 1,
      activeChannel: "pencil",
      activeBrush: null,
    },
  };
}

function fakeStore(entries: Record<string, string> = {}): KeyValueStore & { entries: Map<string, string> } {
  const map = new Map(Object.entries(entries));
  return {
    entries: map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

const RECORD: PublishRecord = {
  id: "film-1",
  slug: "a-film",
  url: "https://films.test/f/a-film",
  manageUrl: "https://films.test/f/a-film#manage=sekret",
  galleryUrl: "https://films.test/gallery",
  listed: false,
  publishedUnix: 1_700_000_100,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the publish metadata", () => {
  it("describes the picture the export makes", () => {
    const meta = publishMeta({
      film: film([scene(1, 48), scene(2, 72)]),
      title: "  My Film  ",
      fps: 25,
      scale: 0.5,
      format: "webm",
      listed: true,
    });
    expect(meta).toEqual({
      title: "My Film",
      author: "Ada",
      width: 960,
      height: 540,
      fps: 25,
      frames: 120,
      durationMs: 4_800,
      mime: "video/webm",
      listed: true,
    });
  });

  it("falls back for a film with no title or author", () => {
    const blank = film();
    blank.meta.title = "   ";
    blank.meta.author = "";
    const meta = publishMeta({
      film: blank,
      title: "",
      fps: 24,
      scale: 1,
      format: "gif",
      listed: false,
    });
    expect(meta.title).toBe("Untitled film");
    expect(meta.author).toBe("Anonymous");
    expect(meta.mime).toBe("image/gif");
  });
});

describe("the multipart body", () => {
  const meta = publishMeta({
    film: film(),
    title: "Test film",
    fps: 24,
    scale: 1,
    format: "mp4",
    listed: false,
  });

  it("carries file, poster, captions and meta, in that order", () => {
    const form = publishForm({
      bytes: Uint8Array.of(1, 2, 3),
      format: "mp4",
      poster: Uint8Array.of(9),
      captions: "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello\n",
      meta,
    });
    expect([...form.keys()]).toEqual(["file", "poster", "captions", "meta"]);

    const file = form.get("file") as File;
    expect(file.name).toBe("test-film.mp4");
    expect(file.type).toBe("video/mp4");
    expect(file.size).toBe(3);

    const poster = form.get("poster") as File;
    expect(poster.name).toBe("test-film.png");
    expect(poster.type).toBe("image/png");

    const captions = form.get("captions") as File;
    expect(captions.name).toBe("test-film.vtt");
    expect(captions.type).toBe("text/vtt");

    expect(JSON.parse(String(form.get("meta")))).toEqual(meta);
  });

  it("leaves the optional parts out when there is no poster and no dialogue", () => {
    const form = publishForm({
      bytes: Uint8Array.of(1),
      format: "gif",
      poster: null,
      captions: null,
      meta,
    });
    expect([...form.keys()]).toEqual(["file", "meta"]);
    expect((form.get("file") as File).name).toBe("test-film.gif");
  });
});

describe("publishing a film", () => {
  it("exports, draws the poster, builds the captions and posts one multipart request", async () => {
    const storage = fakeStore();
    const stages: string[] = [];
    const asked: { url: string; init: RequestInit }[] = [];
    const picture = film([scene(1, 48, [cue(1, 0, "dialogue", "Hello")])]);

    const record = await publishFilm({
      film: picture,
      fps: 24,
      title: "Test film",
      scale: 1,
      format: "webm",
      listed: false,
      exportBytes: async (format) => {
        expect(format).toBe("webm");
        return Uint8Array.of(4, 5, 6);
      },
      poster: async () => Uint8Array.of(7),
      fetchImpl: async (url, init) => {
        asked.push({ url, init });
        return new Response(
          JSON.stringify({
            id: "film-1",
            slug: "a-film",
            url: "https://films.test/f/a-film",
            manageUrl: "https://films.test/f/a-film#manage=sekret",
            galleryUrl: "https://films.test/gallery",
          }),
          { status: 201 },
        );
      },
      storage,
      report: (stage) => stages.push(stage),
    });

    expect(stages).toEqual(["Exporting the film…", "Drawing the poster…", "Uploading the film…"]);
    expect(asked).toHaveLength(1);
    const sent = asked[0]!;
    expect(sent.url).toBe(`${DEFAULT_PUBLISH_ORIGIN}/api/films`);
    expect(sent.init.method).toBe("POST");
    const form = sent.init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect([...form.keys()]).toEqual(["file", "poster", "captions", "meta"]);
    expect((form.get("file") as File).type).toBe("video/webm");
    const captionsFile = form.get("captions") as File;
    expect(captionsFile.name).toBe("test-film.vtt");
    expect(await captionsFile.text()).toContain("00:00:00.000 --> 00:00:02.000");
    expect(JSON.parse(String(form.get("meta")))).toMatchObject({
      width: 1920,
      height: 1080,
      fps: 24,
      frames: 48,
      durationMs: 2_000,
      mime: "video/webm",
      listed: false,
    });

    expect(record.id).toBe("film-1");
    expect(record.manageUrl).toContain("#manage=sekret");
    expect(recallPublish(picture, storage)).toEqual(record);
  });

  it("still publishes when the poster cannot be drawn", async () => {
    const storage = fakeStore();
    const forms: FormData[] = [];
    const picture = film([scene(1, 48)]);
    await publishFilm({
      film: picture,
      fps: 24,
      title: "Test film",
      scale: 1,
      format: "gif",
      listed: false,
      exportBytes: async () => Uint8Array.of(1),
      poster: async () => {
        throw new Error("the canvas refused");
      },
      fetchImpl: async (_url, init) => {
        forms.push(init.body as FormData);
        return new Response(JSON.stringify({ id: "2", url: "https://films.test/f/b", manageUrl: "https://films.test/f/b#manage=k" }), { status: 201 });
      },
      storage,
    });
    expect([...forms[0]!.keys()]).toEqual(["file", "meta"]);
  });

  it("respects the origin the build sets", async () => {
    const storage = fakeStore();
    const urls: string[] = [];
    await publishFilm({
      film: film(),
      fps: 24,
      title: "Test",
      scale: 1,
      format: "gif",
      listed: false,
      origin: "http://127.0.0.1:8787/",
      exportBytes: async () => Uint8Array.of(1),
      poster: async () => null,
      fetchImpl: async (url) => {
        urls.push(url);
        return new Response(JSON.stringify({ id: "3", url: "http://127.0.0.1:8787/f/c", manageUrl: "http://127.0.0.1:8787/f/c#manage=k" }), { status: 201 });
      },
      storage,
    });
    expect(urls).toEqual(["http://127.0.0.1:8787/api/films"]);
  });

  it("says a Worker refusal in a sentence, never as a status code", async () => {
    for (const status of [400, 413, 415, 429]) {
      const failure = publishFilm({
        film: film(),
        fps: 24,
        title: "Test",
        scale: 1,
        format: "gif",
        listed: false,
        exportBytes: async () => Uint8Array.of(1),
        poster: async () => null,
        fetchImpl: async () => new Response("", { status }),
        storage: fakeStore(),
      });
      await expect(failure).rejects.toThrow(publishError(status));
      expect(publishError(status)).not.toMatch(/\b(400|413|415|429)\b/);
      expect(publishError(status).length).toBeGreaterThan(20);
    }
  });

  it("says the Worker could not be reached, and could not be read", async () => {
    const base = {
      film: film(),
      fps: 24,
      title: "Test",
      scale: 1,
      format: "gif" as const,
      listed: false,
      exportBytes: async () => Uint8Array.of(1),
      poster: async () => null,
      storage: fakeStore(),
    };
    await expect(
      publishFilm({
        ...base,
        fetchImpl: async () => {
          throw new TypeError("Failed to fetch");
        },
      }),
    ).rejects.toThrow("Could not reach the films Worker");

    await expect(
      publishFilm({ ...base, fetchImpl: async () => new Response("not json", { status: 201 }) }),
    ).rejects.toThrow("could not read");
  });
});

describe("the manage link", () => {
  it("finds the key in the fragment", () => {
    expect(manageKeyOf("https://films.test/f/a#manage=sekret")).toBe("sekret");
    expect(manageKeyOf("https://films.test/f/a#manage=sekret&other=1")).toBe("sekret");
    expect(manageKeyOf("https://films.test/f/a#other=1&manage=a%2Bb")).toBe("a+b");
    expect(manageKeyOf("https://films.test/f/a")).toBe("");
    expect(manageKeyOf("https://films.test/f/a#manage=")).toBe("");
  });

  it("is remembered under the film's identity and offered again", () => {
    const store = fakeStore();
    const picture = film();
    rememberPublish(picture, RECORD, store);
    expect(recallPublish(picture, store)).toEqual(RECORD);

    const otherTake = film();
    otherTake.meta.title = "Another film";
    expect(recallPublish(otherTake, store)).toBeNull();

    forgetPublish(picture, store);
    expect(recallPublish(picture, store)).toBeNull();
    expect(store.entries.size).toBe(0);
  });

  it("names a film by its title, because the engine stamps nothing else", () => {
    const one = film();
    const same = film();
    one.meta.createdUnix = 0;
    same.meta.createdUnix = 0;
    expect(filmIdentity(one)).toBe(filmIdentity(same));
    same.meta.title = "  Another   Film ";
    expect(filmIdentity(same)).toBe("another film:0");
  });

  it("ignores a stored value that is not a record", () => {
    const store = fakeStore({ "pegbar.publish.test film:0": "{\"nope\":true}" });
    expect(recallPublish(film(), store)).toBeNull();
    store.entries.set("pegbar.publish.test film:0", "not json");
    expect(recallPublish(film(), store)).toBeNull();
  });

  it("unpublishes with the key alone", async () => {
    const asked: { url: string; init: RequestInit }[] = [];
    await unpublishFilm(RECORD, async (url, init) => {
      asked.push({ url, init });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const sent = asked[0]!;
    expect(sent.url).toBe("https://films.test/api/films/film-1/unpublish");
    expect(sent.init.method).toBe("POST");
    expect((sent.init.headers as Record<string, string>)["X-Pegbar-Manage"]).toBe("sekret");
  });

  it("reports a wrong key as a sentence, and refuses a link with no key", async () => {
    await expect(
      unpublishFilm(RECORD, async () => new Response("", { status: 403 })),
    ).rejects.toThrow(publishError(403));

    let called = false;
    await expect(
      unpublishFilm({ ...RECORD, manageUrl: "https://films.test/f/a-film" }, async () => {
        called = true;
        return new Response("", { status: 200 });
      }),
    ).rejects.toThrow("carries no key");
    expect(called).toBe(false);
  });
});

describe("the publish origin", () => {
  it("defaults to the deployed films Worker", () => {
    expect(publishOrigin()).toBe(DEFAULT_PUBLISH_ORIGIN);
  });

  it("follows the build's setting, without a trailing slash", () => {
    vi.stubEnv("VITE_PUBLISH_ORIGIN", "http://127.0.0.1:8787/");
    expect(publishOrigin()).toBe("http://127.0.0.1:8787");
  });
});
