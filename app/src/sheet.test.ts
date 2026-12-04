import { describe, expect, it } from "vitest";
import type { Cue, Drawing, Exposure, Plane, Scene } from "./model";
import {
  cueGroup,
  cueLetter,
  exposureRuns,
  holdCount,
  nextCueId,
  planHold,
  planeCells,
  runAt,
  runEnd,
  sheetRows,
  stepDrawing,
} from "./sheet";
import type { Film } from "./model";

function exposure(start: number, len: number, drawing: number | null): Exposure {
  return { start, len, drawing };
}

function plane(exposures: Exposure[], id = 1): Plane {
  return {
    id,
    name: `Plane ${id}`,
    kind: "character",
    depth: 0,
    opacity: 1,
    visible: true,
    locked: false,
    blend: "normal",
    offset: { x: 0, y: 0 },
    exposures,
  };
}

function cue(id: number, frame: number, kind: Cue["kind"], text: string): Cue {
  return { id, frame, kind, text, viseme: null };
}

function scene(planes: Plane[], cues: Cue[] = [], length = 8): Scene {
  return {
    id: 1,
    name: "Scene 1",
    length,
    planes,
    camera: { keys: [], guideFields: 3, safeAction: 0.9, safeTitle: 0.8, showGuides: true },
    cues,
    background: null,
  };
}

function drawing(id: number, name: string): Drawing {
  return { id, name, size: { w: 1920, h: 1080 }, pegOffset: { x: 0, y: 0 }, notes: "" };
}

function film(drawings: Drawing[], scenes: Scene[]): Film {
  return {
    format: 1,
    id: 1,
    meta: { title: "Test film", author: "", createdUnix: 0, modifiedUnix: 0, notes: "" },
    fps: { num: 24, den: 1 },
    field: { w: 1920, h: 1080, dpi: 96 },
    pegbar: { center: { x: 960, y: 1040 }, pegSpacing: 300, holeRadius: 10, visible: true },
    paper: null,
    palette: { id: 1, name: "Palette", swatches: [] },
    scenes,
    drawings,
    sound: { tracks: [] },
    settings: {
      onion: {
        before: 1,
        after: 1,
        opacity: 0.35,
        previous: { r: 0, g: 0, b: 0, a: 255 },
        next: { r: 0, g: 0, b: 0, a: 255 },
        allPlanes: false,
      },
      loopPlayback: true,
      playRange: null,
      showPegbar: true,
      showField: true,
      simulatePressure: true,
      activeScene: 1,
      activePlane: 1,
      activeChannel: "pencil",
      activeBrush: null,
    },
  };
}

describe("exposure runs", () => {
  it("drops empty entries and sorts by frame", () => {
    const runs = exposureRuns(plane([exposure(4, 2, 9), exposure(0, 0, 8), exposure(0, 2, 7)]));
    expect(runs).toEqual([
      { start: 0, len: 2, drawing: 7 },
      { start: 4, len: 2, drawing: 9 },
    ]);
  });

  it("finds the run covering a frame", () => {
    const runs = [{ start: 2, len: 3, drawing: 4 }];
    expect(runAt(runs, 1)).toBeNull();
    expect(runAt(runs, 2)?.drawing).toBe(4);
    expect(runAt(runs, 4)?.drawing).toBe(4);
    expect(runAt(runs, 5)).toBeNull();
  });

  it("puts a hold after the whole run, not inside it", () => {
    const runs = [{ start: 0, len: 2, drawing: 3 }];
    expect(runEnd(runs, 0)).toBe(2);
    expect(runEnd(runs, 1)).toBe(2);
    expect(runEnd([], 5)).toBe(6);
  });

  it("steps to the next drawing's first frame", () => {
    const runs = [
      { start: 0, len: 2, drawing: 1 },
      { start: 2, len: 3, drawing: 2 },
      { start: 5, len: 1, drawing: 3 },
    ];
    expect(stepDrawing(runs, 1, 1)).toBe(2);
    expect(stepDrawing(runs, 3, -1)).toBe(0);
    expect(stepDrawing(runs, 5, 1)).toBe(5);
    expect(stepDrawing(runs, 0, -1)).toBe(0);
    expect(stepDrawing([], 4, 1)).toBe(4);
  });
});

describe("the sheet's cells", () => {
  const reference = plane([
    exposure(0, 2, 7),
    exposure(2, 2, null),
    exposure(4, 3, 8),
  ]);
  const cells = planeCells(reference, 7, (id) => (id === 7 ? "A1" : id === 8 ? "A2" : ""));

  it("writes the number once and holds it", () => {
    expect(cells[0]).toMatchObject({ drawing: 7, name: "A1", held: false, runStart: 0, runLen: 2 });
    expect(cells[1]).toMatchObject({ drawing: 7, name: "A1", held: true });
  });

  it("leaves a gap where the plane shows nothing", () => {
    expect(cells[2]).toMatchObject({ drawing: null, name: "", held: false });
    expect(cells[3]).toMatchObject({ drawing: null, name: "", held: false });
  });

  it("shows the held drawing to the end of its run", () => {
    expect(cells[4]).toMatchObject({ drawing: 8, name: "A2", held: false });
    expect(cells[6]).toMatchObject({ drawing: 8, name: "A2", held: true, runLen: 3 });
  });

  it("marks the current plane empty past the end of a shorter plane", () => {
    const shorter = planeCells(plane([exposure(0, 1, 3)]), 4, () => "A1");
    expect(shorter[1]).toMatchObject({ drawing: null, held: false });
  });
});

describe("rows and cues", () => {
  it("puts a cue on its frame and nowhere else", () => {
    const sheet = scene([plane([exposure(0, 2, 1)])], [
      cue(1, 0, "dialogue", "Hello"),
      cue(2, 1, "sfx", "Door"),
    ]);
    const rows = sheetRows(sheet, film([drawing(1, "A1")], [sheet]), 2);
    expect(rows[0]?.cues.map((item) => item.text)).toEqual(["Hello"]);
    expect(rows[1]?.cues.map((item) => item.text)).toEqual(["Door"]);
    expect(rows[0]?.cells[0]?.name).toBe("A1");
  });

  it("numbers the next cue after the highest id", () => {
    const sheet = scene([plane([])], [cue(4, 0, "note", "a"), cue(9, 2, "note", "b")]);
    expect(nextCueId(sheet)).toBe(10);
    expect(nextCueId(scene([plane([])]))).toBe(1);
  });

  it("gives every cue kind a letter that is not a colour", () => {
    expect(cueLetter("dialogue")).toBe("D");
    expect(cueLetter("sfx")).toBe("S");
    expect(cueLetter("music")).toBe("M");
    expect(cueLetter("viseme")).toBe("V");
    expect(cueLetter("note")).toBe("N");
    expect(cueGroup("sfx")).toBe("sound");
    expect(cueGroup("viseme")).toBe("mouth");
  });
});

describe("hold counts", () => {
  it("keeps a typed count at one frame or more", () => {
    expect(holdCount("2")).toBe(2);
    expect(holdCount("479")).toBe(479);
    expect(holdCount("0")).toBe(1);
    expect(holdCount("99999")).toBe(10_000);
    expect(holdCount("-4")).toBe(1);
    expect(holdCount("abc")).toBe(1);
    expect(holdCount("3.9")).toBe(3);
  });
});

describe("planning a hold", () => {
  it("fills the scene's existing blank frames before adding any", () => {
    const runs = [
      { start: 0, len: 1, drawing: 5 },
      { start: 1, len: 479, drawing: null },
    ];
    expect(planHold(runs, 0, 479, 480)).toEqual({
      drawing: 5,
      runEnd: 1,
      fill: 479,
      insert: 0,
      insertAt: 480,
    });
  });

  it("adds frames at the end when there are no frames to fill", () => {
    expect(planHold([{ start: 0, len: 1, drawing: 5 }], 0, 1, 1)).toEqual({
      drawing: 5,
      runEnd: 1,
      fill: 0,
      insert: 1,
      insertAt: 1,
    });
  });

  it("stops at the next drawing instead of overwriting it", () => {
    const runs = [
      { start: 0, len: 2, drawing: 5 },
      { start: 2, len: 2, drawing: 6 },
    ];
    expect(planHold(runs, 0, 3, 4)).toEqual({
      drawing: 5,
      runEnd: 2,
      fill: 0,
      insert: 3,
      insertAt: 2,
    });
  });

  it("fills blanks up to the next drawing, then inserts the rest", () => {
    const runs = [
      { start: 0, len: 1, drawing: 5 },
      { start: 1, len: 3, drawing: null },
      { start: 4, len: 1, drawing: 6 },
    ];
    expect(planHold(runs, 0, 5, 5)).toEqual({
      drawing: 5,
      runEnd: 1,
      fill: 3,
      insert: 2,
      insertAt: 4,
    });
  });

  it("does nothing on a blank frame or a zero hold", () => {
    expect(planHold([{ start: 0, len: 2, drawing: null }], 0, 4, 2)).toBeNull();
    expect(planHold([{ start: 0, len: 1, drawing: 5 }], 0, 0, 1)).toBeNull();
    expect(planHold([], 0, 4, 1)).toBeNull();
  });
});
