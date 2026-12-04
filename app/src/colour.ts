/**
 * Colour maths for the panels: the palette, the picker and the contrast checks the interface's
 * own colours have to pass.
 *
 * The engine takes `{ r, g, b, a }` with 0–255 channels. Every value that comes from a person
 * goes through `hexToColor` first, so a half-typed hex field never reaches the engine.
 */

import type { Color } from "./model";

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Parse `#rgb` or `#rrggbb` into an opaque colour, or null when the text is not a colour. */
export function hexToColor(text: string, alpha = 255): Color | null {
  const match = HEX.exec(text.trim());
  if (!match) return null;
  let hex = match[1]!;
  if (hex.length === 3) {
    hex = `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  }
  const value = Number.parseInt(hex, 16);
  return {
    r: (value >> 16) & 0xff,
    g: (value >> 8) & 0xff,
    b: value & 0xff,
    a: Math.min(255, Math.max(0, Math.round(alpha))),
  };
}

/** Format a colour as `#rrggbb`, dropping alpha the way a colour input does. */
export function colorToHex(color: Color): string {
  const part = (value: number) =>
    Math.min(255, Math.max(0, Math.round(value)))
      .toString(16)
      .padStart(2, "0");
  return `#${part(color.r)}${part(color.g)}${part(color.b)}`;
}

/** Format a colour as `#rrggbbaa` for CSS and for text that keeps its alpha. */
export function colorToCss(color: Color): string {
  const alpha = Math.min(255, Math.max(0, Math.round(color.a)))
    .toString(16)
    .padStart(2, "0");
  return `${colorToHex(color)}${alpha}`;
}

/** WCAG relative luminance of an opaque colour. */
export function luminance(color: Color): number {
  const channel = (value: number) => {
    const c = Math.min(255, Math.max(0, value)) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

/** WCAG contrast ratio between two opaque colours, from 1 to 21. */
export function contrast(a: Color, b: Color): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** True when text in `text` on `background` reaches the 4.5:1 body-text minimum. */
export function readable(text: Color, background: Color): boolean {
  return contrast(text, background) >= 4.5;
}

/** The colour whose ink reads best on `background`, for swatch labels and stamps. */
export function inkOn(background: Color): Color {
  const dark: Color = { r: 29, g: 27, b: 24, a: 255 };
  const light: Color = { r: 243, g: 239, b: 230, a: 255 };
  return contrast(dark, background) >= contrast(light, background) ? dark : light;
}
