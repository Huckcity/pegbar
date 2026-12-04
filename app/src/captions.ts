/**
 * Captions: the film's dialogue as WebVTT.
 *
 * The engine's cue carries the frame it starts on and the text as written; it carries no length.
 * A caption therefore runs from its frame to the next dialogue cue in the same scene, or to the
 * end of the scene when it is the last one, and never for more than six seconds, so a lone line
 * cannot sit on a whole film. Cues of any other kind — the viseme cues lip-sync leaves on the
 * sheet — are mouth shapes, not speech on screen, and are skipped.
 *
 * Times are milliseconds from the film's first frame. `HH:MM:SS.mmm` is the form the WebVTT
 * timing line asks for. Nothing is burned into the picture.
 */

import type { Cue, Film } from "./model";

/** The longest one caption stays on screen. */
export const CAPTION_CAP_MS = 6_000;

/** One line of dialogue, timed from the first frame of the film. */
export interface CaptionCue {
  startMs: number;
  endMs: number;
  text: string;
}

/** The rate the film runs at, never zero. */
function rateOf(fps: number): number {
  return Math.max(1, Math.round(Number.isFinite(fps) ? fps : 24));
}

/** The scene's dialogue, in frame order. Anything else on the sheet is not a caption. */
function dialogueCues(cues: readonly Cue[]): Cue[] {
  return cues
    .filter((cue) => cue.kind === "dialogue" && cue.text.trim().length > 0)
    .sort((a, b) => a.frame - b.frame);
}

/** The film's captions, in frame order, timed from the first frame. */
export function captionCues(film: Film, fps: number): CaptionCue[] {
  const rate = rateOf(fps);
  const captions: CaptionCue[] = [];
  let firstFrame = 0;
  for (const scene of film.scenes) {
    const lines = dialogueCues(scene.cues);
    const sceneEndMs = ((firstFrame + scene.length) * 1000) / rate;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      const startMs = ((firstFrame + line.frame) * 1000) / rate;
      const next = lines[index + 1];
      const naturalEnd = next ? ((firstFrame + next.frame) * 1000) / rate : sceneEndMs;
      // A frame's time usually falls between milliseconds. Round the start down so the caption is
      // on screen from the very frame it is written on (rounding up hid it on that frame); round
      // the end down too, so a line ends exactly where the next one starts rather than overlapping
      // it by a fraction of a millisecond.
      const start = Math.floor(startMs);
      const end = Math.floor(Math.min(naturalEnd, startMs + CAPTION_CAP_MS));
      // Two lines on one frame: the later one is the one that speaks.
      if (end > start) captions.push({ startMs: start, endMs: end, text: line.text });
    }
    firstFrame += scene.length;
  }
  return captions;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

/** `HH:MM:SS.mmm`, the form a WebVTT timing line asks for. */
export function formatCaptionTime(ms: number): string {
  const whole = Math.max(0, Math.round(ms));
  const hours = Math.floor(whole / 3_600_000);
  const minutes = Math.floor((whole % 3_600_000) / 60_000);
  const seconds = Math.floor((whole % 60_000) / 1_000);
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)}.${pad(whole % 1_000, 3)}`;
}

/**
 * The text as written, minus the line breaks a WebVTT cue cannot hold: a blank line ends a cue,
 * so a run of blank lines becomes one line break rather than a second, empty cue.
 */
function cueText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** The film's dialogue as a WebVTT file. A film with no dialogue is an empty caption file. */
export function buildCaptions(film: Film, fps: number): string {
  const cues = captionCues(film, fps);
  if (cues.length === 0) return "WEBVTT\n";
  const blocks = cues.map(
    (cue) =>
      `${formatCaptionTime(cue.startMs)} --> ${formatCaptionTime(cue.endMs)}\n${cueText(cue.text)}`,
  );
  return `WEBVTT\n\n${blocks.join("\n\n")}\n`;
}

const TIMING = /^(\d+):(\d{2}):(\d{2})\.(\d{3})\s*-->\s*(\d+):(\d{2}):(\d{2})\.(\d{3})/;

function msOf(hours: string, minutes: string, seconds: string, millis: string): number {
  return (
    Number(hours) * 3_600_000 + Number(minutes) * 60_000 + Number(seconds) * 1_000 + Number(millis)
  );
}

/** Read WebVTT back: what the download wrote, and what another tool would send. */
export function parseCaptions(vtt: string): CaptionCue[] {
  const cues: CaptionCue[] = [];
  for (const block of vtt.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((line) => TIMING.test(line));
    if (at < 0) continue;
    const match = TIMING.exec(lines[at]!);
    if (!match) continue;
    const text = lines.slice(at + 1).join("\n").trim();
    if (text.length === 0) continue;
    cues.push({
      startMs: msOf(match[1]!, match[2]!, match[3]!, match[4]!),
      endMs: msOf(match[5]!, match[6]!, match[7]!, match[8]!),
      text,
    });
  }
  return cues;
}

/** The caption showing at a moment of the film, or the empty string. */
export function captionAt(cues: readonly CaptionCue[], ms: number): string {
  for (const cue of cues) {
    if (ms >= cue.startMs && ms < cue.endMs) return cue.text;
  }
  return "";
}

/** Where a scene's frame lands on the film's clock, in milliseconds. */
export function frameTimeMs(film: Film, scene: number, frame: number, fps: number): number {
  const rate = rateOf(fps);
  let firstFrame = 0;
  for (const candidate of film.scenes) {
    if (candidate.id === scene) return ((firstFrame + frame) * 1000) / rate;
    firstFrame += candidate.length;
  }
  return (frame * 1000) / rate;
}
