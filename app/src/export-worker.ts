/**
 * Exports a film on a worker thread.
 *
 * The engine's export is one synchronous call that walks every frame; on the main thread a long
 * film freezes the studio. The worker opens the project bytes the studio just saved and exports
 * there, so the light table stays live and the export can be cancelled by terminating the worker.
 * The project is a complete snapshot: drawing after the click does not change the file being made.
 */

import init, { WasmSession } from "../static/wasm/pegbar_wasm.js";
import { LICENCE_PUBLIC_KEY_BYTES } from "./licence-key";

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
