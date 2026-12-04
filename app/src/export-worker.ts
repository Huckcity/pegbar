/**
 * Exports a film on a worker thread.
 *
 * The engine's export is one synchronous call that walks every frame; on the main thread a long
 * film freezes the studio. The worker opens the project bytes the studio just saved and exports
 * there, so the light table stays live and the export can be cancelled by terminating the worker.
 * The project is a complete snapshot: drawing after the click does not change the file being made.
 *
 * Video is different from every other format: the engine has the muxers but the browser has the
 * encoders. This worker renders each frame with the engine, encodes it with WebCodecs and hands
 * the chunks to `WasmMp4Muxer` or `WasmWebmMuxer`; the main thread gets progress after each frame
 * group and can still terminate the worker mid-export.
 */

import init, { WasmSession } from "../static/wasm/pegbar_wasm.js";
import { LICENCE_PUBLIC_KEY_BYTES } from "./licence-key";
import {
  exportVideo,
  type VideoExportOptions,
  type VideoSession,
} from "./video-export";

interface ExportRequest {
  project: Uint8Array;
  opts: Record<string, unknown>;
  /** The key the studio is working under, so a Pro export is not refused by a free worker. */
  licence: string | null;
}

interface WorkerScope {
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<ExportRequest>) => void,
  ): void;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

/** A colour from the request, or null when it carries none. */
function colourOf(value: unknown): { r: number; g: number; b: number; a: number } | null {
  if (typeof value !== "object" || value === null) return null;
  const { r, g, b, a } = value as Record<string, unknown>;
  const channel = (n: unknown) => Math.min(255, Math.max(0, Math.round(Number(n) || 0)));
  return { r: channel(r), g: channel(g), b: channel(b), a: a === undefined ? 255 : channel(a) };
}

function videoOptions(opts: Record<string, unknown>, format: "mp4" | "webm"): VideoExportOptions {
  const fps = opts.fps as { num?: unknown; den?: unknown } | null | undefined;
  const video = opts.video as { bitrateKbps?: unknown } | null | undefined;
  const range = opts.range;
  const scenes = opts.scenes;
  return {
    format,
    width: Math.max(1, Math.round(Number(opts.width) || 1920)),
    height: Math.max(1, Math.round(Number(opts.height) || 1080)),
    fps: {
      num: Math.max(1, Math.round(Number(fps?.num) || 24)),
      den: Math.max(1, Math.round(Number(fps?.den) || 1)),
    },
    transparent: opts.transparent === true,
    background: colourOf(opts.background),
    sound: opts.sound !== false,
    scenes: Array.isArray(scenes) ? scenes.map((scene) => Number(scene)) : null,
    range:
      Array.isArray(range) && range.length === 2
        ? [Number(range[0]), Number(range[1])]
        : null,
    bitrateKbps: Math.max(100, Math.round(Number(video?.bitrateKbps) || 6000)),
  };
}

scope.addEventListener("message", (event) => {
  void (async () => {
    try {
      await init();
      const session = WasmSession.fromProject(event.data.project);
      // The worker's session starts on the free tier. Without the key, a Pro export of more than
      // 720 pixels high is refused here and the person who paid sees an export that never arrives.
      if (event.data.licence) {
        session.setLicence(
          event.data.licence,
          LICENCE_PUBLIC_KEY_BYTES,
          Math.floor(Date.now() / 1000),
        );
      }
      const format = String(event.data.opts.format ?? "");
      if (format === "mp4" || format === "webm") {
        const result = await exportVideo(
          session as unknown as VideoSession,
          videoOptions(event.data.opts, format),
          (state) => scope.postMessage({ progress: state }),
        );
        const bytes = result.bytes;
        scope.postMessage(
          { ok: true, bytes, report: result.report },
          [bytes.buffer as ArrayBuffer],
        );
        return;
      }
      const result = session.export(event.data.opts) as {
        bytes: Uint8Array;
        report: unknown;
      };
      const bytes = result.bytes;
      scope.postMessage({ ok: true, bytes, report: result.report }, [bytes.buffer as ArrayBuffer]);
    } catch (thrown) {
      const error = thrown as { message?: string; kind?: string };
      scope.postMessage({
        ok: false,
        kind: error.kind ?? "io",
        message: error.message ?? String(thrown),
      });
    }
  })();
});
