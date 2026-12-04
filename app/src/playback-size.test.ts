import { describe, expect, it } from "vitest";
import { playbackSize } from "./playback-size";

const HD = { w: 1920, h: 1080 };

describe("the size a playing film is rendered at", () => {
  it("is the size the light table shows it, in steps", () => {
    expect(playbackSize(HD, 796, 1)).toEqual({ width: 800, height: 450 });
    expect(playbackSize(HD, 801, 1)).toEqual({ width: 832, height: 468 });
  });

  it("counts device pixels on a dense screen", () => {
    expect(playbackSize(HD, 600, 2)).toEqual({ width: 1216, height: 684 });
  });

  it("is never more than the film's own size", () => {
    expect(playbackSize(HD, 1900, 1)).toEqual({ width: 1920, height: 1080 });
    expect(playbackSize(HD, 860, 3)).toEqual({ width: 1920, height: 1080 });
    expect(playbackSize({ w: 480, h: 270 }, 860, 1)).toEqual({ width: 480, height: 270 });
  });

  it("falls back to the film's size when the table has no width yet", () => {
    expect(playbackSize(HD, 0, 1)).toEqual({ width: 1920, height: 1080 });
    expect(playbackSize(HD, Number.NaN, 1)).toEqual({ width: 1920, height: 1080 });
  });
});
