import { describe, expect, it } from "vitest";
import { colorToCss, colorToHex, contrast, hexToColor, inkOn, readable } from "./colour";

describe("hex colours", () => {
  it("reads the short and long forms", () => {
    expect(hexToColor("#abc")).toEqual({ r: 170, g: 187, b: 204, a: 255 });
    expect(hexToColor("abc")).toEqual({ r: 170, g: 187, b: 204, a: 255 });
    expect(hexToColor("#3f9d77")).toEqual({ r: 63, g: 157, b: 119, a: 255 });
  });

  it("refuses text that is not a colour", () => {
    expect(hexToColor("")).toBeNull();
    expect(hexToColor("#12")).toBeNull();
    expect(hexToColor("#gggggg")).toBeNull();
    expect(hexToColor("chartreuse")).toBeNull();
  });

  it("round-trips through the picker's format", () => {
    const colour = { r: 226, g: 100, b: 63, a: 255 };
    expect(colorToHex(colour)).toBe("#e2643f");
    expect(hexToColor(colorToHex(colour))).toEqual(colour);
    expect(colorToCss({ r: 1, g: 2, b: 3, a: 4 })).toBe("#01020304");
  });
});

describe("the studio's contrast", () => {
  const ink = hexToColor("#171410")!;
  const paper = hexToColor("#f2ecdd")!;

  it("keeps body text above 4.5:1 on the desk", () => {
    expect(readable(hexToColor("#b7ae9d")!, ink)).toBe(true);
    expect(readable(hexToColor("#efe9dc")!, ink)).toBe(true);
    expect(readable(hexToColor("#e2643f")!, ink)).toBe(true);
    expect(contrast(ink, hexToColor("#e2643f")!)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the sheet's writing legible on paper", () => {
    expect(readable(hexToColor("#241f18")!, paper)).toBe(true);
    expect(readable(hexToColor("#b23a22")!, paper)).toBe(true);
    expect(readable(hexToColor("#665a45")!, hexToColor("#ead9ad")!)).toBe(true);
  });

  it("has ink that reads on any swatch", () => {
    for (const value of ["#f2ecdd", "#b23a22", "#3f9d77", "#1b1712", "#8aa6c6"]) {
      const colour = hexToColor(value)!;
      expect(readable(inkOn(colour), colour), value).toBe(true);
    }
  });
});
