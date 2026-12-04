/**
 * The studio's keyboard: one table that both the event handler and the shortcuts panel read, so
 * a shortcut cannot exist without being written down somewhere a person can find it.
 *
 * The matcher takes a plain event shape rather than a DOM event, so it can be tested without a
 * browser and the handler stays a switch over named actions.
 */

export type ShortcutAction =
  | "play"
  | "prevFrame"
  | "nextFrame"
  | "prevDrawing"
  | "nextDrawing"
  | "undo"
  | "redo"
  | "newSheet"
  | "duplicateSheet"
  | "hold"
  | "fill"
  | "eraser"
  | "pencil"
  | "channelPencil"
  | "channelInk"
  | "channelPaint"
  | "lightTable"
  | "shortcuts";

export interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export interface Shortcut {
  action: ShortcutAction;
  /** The key as it is written on the cap, e.g. `Space`, `⌘Z` or `⇧⌘Z`. */
  cap: string;
  /** What it does, in the words the studio uses. */
  what: string;
  group: "playback" | "sheets" | "tools" | "view";
}

/** Every shortcut in the studio. The panel renders this list; the handler dispatches from it. */
export const SHORTCUTS: readonly Shortcut[] = [
  { action: "play", cap: "Space", what: "Play or stop the scene", group: "playback" },
  { action: "prevFrame", cap: "←", what: "Step back one frame", group: "playback" },
  { action: "nextFrame", cap: "→", what: "Step forward one frame", group: "playback" },
  { action: "prevDrawing", cap: ",", what: "Step back one drawing", group: "playback" },
  { action: "nextDrawing", cap: ".", what: "Step forward one drawing", group: "playback" },
  { action: "undo", cap: "Ctrl/⌘ Z", what: "Undo the last change", group: "sheets" },
  { action: "redo", cap: "Ctrl/⌘ ⇧ Z", what: "Redo the last undone change", group: "sheets" },
  { action: "newSheet", cap: "N", what: "New sheet after this drawing", group: "sheets" },
  { action: "duplicateSheet", cap: "D", what: "Duplicate this drawing as a new sheet", group: "sheets" },
  { action: "hold", cap: "H", what: "Hold this drawing one more frame", group: "sheets" },
  { action: "pencil", cap: "P", what: "Pencil", group: "tools" },
  { action: "eraser", cap: "E", what: "Eraser", group: "tools" },
  { action: "fill", cap: "F", what: "Fill", group: "tools" },
  { action: "channelPencil", cap: "1", what: "Draw on the pencil channel", group: "tools" },
  { action: "channelInk", cap: "2", what: "Draw on the ink channel", group: "tools" },
  { action: "channelPaint", cap: "3", what: "Draw on the paint channel", group: "tools" },
  { action: "lightTable", cap: "L", what: "Light table on or off", group: "view" },
  { action: "shortcuts", cap: "?", what: "This list", group: "view" },
];

/** The caps for one action, for a button that shows how to reach it. */
export function capFor(action: ShortcutAction): string {
  return SHORTCUTS.find((shortcut) => shortcut.action === action)?.cap ?? "";
}

const PLAIN_KEYS: Record<string, ShortcutAction> = {
  " ": "play",
  ArrowLeft: "prevFrame",
  ArrowRight: "nextFrame",
  ",": "prevDrawing",
  ".": "nextDrawing",
  n: "newSheet",
  d: "duplicateSheet",
  h: "hold",
  p: "pencil",
  e: "eraser",
  f: "fill",
  "1": "channelPencil",
  "2": "channelInk",
  "3": "channelPaint",
  l: "lightTable",
  "?": "shortcuts",
};

/**
 * The action a key press asks for, or null.
 *
 * Command (macOS) and Control (elsewhere) are the same modifier here, and the letter shortcuts
 * are case-insensitive so Caps Lock does not break the studio. Alt is never a studio modifier:
 * a press with Alt is left to the browser.
 */
export function shortcutFor(event: KeyEventLike): ShortcutAction | null {
  if (event.altKey) return null;
  const key = event.key;
  const lower = key.length === 1 ? key.toLowerCase() : key;
  const command = event.ctrlKey || event.metaKey;

  if (command) {
    if (lower === "z") return event.shiftKey ? "redo" : "undo";
    if (lower === "y") return "redo";
    return null;
  }

  if (event.shiftKey && lower !== "?") return null;
  return PLAIN_KEYS[lower] ?? null;
}

/** True when the event came from a field a person is typing into. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !["button", "checkbox", "radio", "range", "color", "file"].includes(target.type);
  }
  return false;
}
