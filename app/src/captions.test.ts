import { describe, expect, it } from "vitest";
import type { Cue, Film, Scene } from "./model";
import {
  CAPTION_CAP_MS,
  buildCaptions,
  captionAt,
  captionCues,
  formatCaptionTime,
  frameTimeMs,
  parseCaptions,
} from "./captions";

function cue(id: number, frame: number, kind: Cue["kind"], text: string): Cue {
  return { id, frame, kind, text, viseme: null };
}

function scene(id: number, length: number, cues: Cue[]): Scene {
  return {
    id,
    name: `Scene ${id}`,
    length,
    planes: [],
    camera: {
      keys: [],
      guideFields: 0,
      safeAction: 0.9,
      safeTitle: 0.8,
      showGuides: false,
    },
    cues,
    background: null,
  };
}

function film(scenes: Scene[]): Film {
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

describe("the captions the studio writes", () => {
  it("makes one cue per dialogue cue, in frame order, and skips every other kind", () => {
    const picture = film([
      scene(1, 96, [
        cue(1, 0, "dialogue", "Hello"),
        cue(2, 2, "viseme", "ah"),
        cue(3, 24, "dialogue", "Goodbye"),
        cue(4, 30, "sfx", "a door"),
        cue(5, 40, "note", "hold"),
      ]),
      scene(2, 48, [cue(6, 0, "dialogue", "The end")]),
    ]);
    const cues = captionCues(picture, 24);
    expect(cues.map((entry) => entry.text)).toEqual(["Hello", "Goodbye", "The end"]);
    expect(cues.map((entry) => entry.startMs)).toEqual([0, 1_000, 4_000]);
    expect(cues.map((entry) => entry.endMs)).toEqual([1_000, 4_000, 6_000]);

    const parsed = parseCaptions(buildCaptions(picture, 24));
    expect(parsed).toEqual(cues);
  });

  it("ends a caption at the next dialogue cue in the same scene", () => {
    const picture = film([
      scene(1, 120, [cue(1, 0, "dialogue", "One"), cue(2, 12, "dialogue", "Two")]),
    ]);
    expect(captionCues(picture, 24)).toEqual([
      { startMs: 0, endMs: 500, text: "One" },
      { startMs: 500, endMs: 5_000, text: "Two" },
    ]);
  });

  it("ends the last cue of a scene at the scene's end, not the film's", () => {
    const picture = film([
      scene(1, 24, [cue(1, 0, "dialogue", "A short line")]),
      scene(2, 240, []),
    ]);
    expect(captionCues(picture, 24)).toEqual([
      { startMs: 0, endMs: 1_000, text: "A short line" },
    ]);
  });

  it("caps a lone cue at six seconds", () => {
    const picture = film([scene(1, 480, [cue(1, 0, "dialogue", "A very long hold")])]);
    expect(captionCues(picture, 24)).toEqual([
      { startMs: 0, endMs: CAPTION_CAP_MS, text: "A very long hold" },
    ]);
  });

  it("keeps the later of two lines written on the same frame", () => {
    const picture = film([
      scene(1, 48, [cue(1, 0, "dialogue", "First"), cue(2, 0, "dialogue", "Second")]),
    ]);
    expect(captionCues(picture, 24)).toEqual([{ startMs: 0, endMs: 2_000, text: "Second" }]);
  });

  it("starts a caption on the frame it is written on when the frame's time falls between milliseconds", () => {
    const picture = film([scene(1, 48, [cue(1, 1, "dialogue", "Off the grid")])]);
    const cues = captionCues(picture, 24);
    expect(cues).toEqual([{ startMs: 41, endMs: 2_000, text: "Off the grid" }]);
    expect(captionAt(cues, frameTimeMs(picture, 1, 1, 24))).toBe("Off the grid");
  });

  it("hands the next line its frame rather than overlapping the one before", () => {
    const picture = film([
      scene(1, 48, [cue(1, 0, "dialogue", "First"), cue(2, 1, "dialogue", "Second")]),
    ]);
    const cues = captionCues(picture, 24);
    expect(cues.map((line) => line.startMs)).toEqual([0, 41]);
    expect(captionAt(cues, frameTimeMs(picture, 1, 1, 24))).toBe("Second");
  });

  it("writes an empty file when there is no dialogue", () => {
    const picture = film([scene(1, 24, [cue(1, 0, "sfx", "a bell")])]);
    expect(buildCaptions(picture, 24)).toBe("WEBVTT\n");
    expect(parseCaptions(buildCaptions(picture, 24))).toEqual([]);
  });
});

describe("the WebVTT text", () => {
  it("starts WEBVTT and uses HH:MM:SS.mmm on the timing line", () => {
    const picture = film([scene(1, 24, [cue(1, 0, "dialogue", "Hello")])]);
    expect(buildCaptions(picture, 24)).toBe(
      "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello\n",
    );
  });

  it("pads the clock", () => {
    expect(formatCaptionTime(0)).toBe("00:00:00.000");
    expect(formatCaptionTime(3_723_004)).toBe("01:02:03.004");
    expect(formatCaptionTime(-5)).toBe("00:00:00.000");
  });

  it("keeps the words of a line, but not the blank lines a cue cannot hold", () => {
    const picture = film([
      scene(1, 48, [cue(1, 0, "dialogue", "  First line\r\n\r\nsecond line  ")]),
    ]);
    const parsed = parseCaptions(buildCaptions(picture, 24));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.text).toBe("First line\nsecond line");
  });

  it("reads a cue that carries an identifier and ignores the header's own block", () => {
    const parsed = parseCaptions(
      "WEBVTT\n\nNOTE made by hand\n\nline-1\n00:00:01.000 --> 00:00:02.500\nA line\n",
    );
    expect(parsed).toEqual([{ startMs: 1_000, endMs: 2_500, text: "A line" }]);
  });

  it("finds the caption over a moment of the film", () => {
    const cues = [
      { startMs: 0, endMs: 1_000, text: "One" },
      { startMs: 2_000, endMs: 3_000, text: "Two" },
    ];
    expect(captionAt(cues, -1)).toBe("");
    expect(captionAt(cues, 0)).toBe("One");
    expect(captionAt(cues, 999)).toBe("One");
    expect(captionAt(cues, 1_000)).toBe("");
    expect(captionAt(cues, 2_500)).toBe("Two");
    expect(captionAt(cues, 3_000)).toBe("");
  });

  it("puts a later scene's frames further along the film's clock", () => {
    const picture = film([scene(1, 24, []), scene(2, 24, [])]);
    expect(frameTimeMs(picture, 1, 0, 24)).toBe(0);
    expect(frameTimeMs(picture, 2, 0, 24)).toBe(1_000);
    expect(frameTimeMs(picture, 2, 12, 24)).toBe(1_500);
  });
});
