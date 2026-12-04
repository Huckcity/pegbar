import { describe, expect, it } from "vitest";
import { SHORTCUTS, shortcutFor, type ShortcutAction } from "./shortcuts";

function key(
  value: string,
  modifiers: Partial<{ ctrl: boolean; meta: boolean; shift: boolean; alt: boolean }> = {},
) {
  return {
    key: value,
    ctrlKey: modifiers.ctrl ?? false,
    metaKey: modifiers.meta ?? false,
    shiftKey: modifiers.shift ?? false,
    altKey: modifiers.alt ?? false,
  };
}

describe("shortcuts", () => {
  it("plays and steps frames with the transport keys", () => {
    expect(shortcutFor(key(" "))).toBe("play");
    expect(shortcutFor(key("ArrowLeft"))).toBe("prevFrame");
    expect(shortcutFor(key("ArrowRight"))).toBe("nextFrame");
    expect(shortcutFor(key(","))).toBe("prevDrawing");
    expect(shortcutFor(key("."))).toBe("nextDrawing");
  });

  it("undoes with command or control, and redoes with shift", () => {
    expect(shortcutFor(key("z", { ctrl: true }))).toBe("undo");
    expect(shortcutFor(key("z", { meta: true }))).toBe("undo");
    expect(shortcutFor(key("z", { ctrl: true, shift: true }))).toBe("redo");
    expect(shortcutFor(key("z", { meta: true, shift: true }))).toBe("redo");
    expect(shortcutFor(key("y", { ctrl: true }))).toBe("redo");
  });

  it("maps every sheet and tool key", () => {
    expect(shortcutFor(key("n"))).toBe("newSheet");
    expect(shortcutFor(key("N"))).toBe("newSheet");
    expect(shortcutFor(key("d"))).toBe("duplicateSheet");
    expect(shortcutFor(key("h"))).toBe("hold");
    expect(shortcutFor(key("f"))).toBe("fill");
    expect(shortcutFor(key("e"))).toBe("eraser");
    expect(shortcutFor(key("p"))).toBe("pencil");
    expect(shortcutFor(key("1"))).toBe("channelPencil");
    expect(shortcutFor(key("2"))).toBe("channelInk");
    expect(shortcutFor(key("3"))).toBe("channelPaint");
    expect(shortcutFor(key("l"))).toBe("lightTable");
    expect(shortcutFor(key("?"))).toBe("shortcuts");
  });

  it("leaves modified letters and unrelated keys to the browser", () => {
    expect(shortcutFor(key("n", { ctrl: true }))).toBeNull();
    expect(shortcutFor(key("n", { shift: true }))).toBeNull();
    expect(shortcutFor(key("n", { alt: true }))).toBeNull();
    expect(shortcutFor(key("x"))).toBeNull();
    expect(shortcutFor(key("Enter"))).toBeNull();
  });

  it("writes down every action, with a cap and a description", () => {
    const required: ShortcutAction[] = [
      "play",
      "prevFrame",
      "nextFrame",
      "prevDrawing",
      "nextDrawing",
      "undo",
      "redo",
      "newSheet",
      "duplicateSheet",
      "hold",
      "fill",
      "eraser",
      "pencil",
      "channelPencil",
      "channelInk",
      "channelPaint",
      "lightTable",
      "shortcuts",
    ];
    const written = new Set(SHORTCUTS.map((shortcut) => shortcut.action));
    for (const action of required) expect(written.has(action), action).toBe(true);
    for (const shortcut of SHORTCUTS) {
      expect(shortcut.cap.length, shortcut.action).toBeGreaterThan(0);
      expect(shortcut.what.length, shortcut.action).toBeGreaterThan(0);
    }
  });
});
