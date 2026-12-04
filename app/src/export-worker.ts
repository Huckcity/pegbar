/**
 * Exports a film on a worker thread.
 *
 * The engine's export is one synchronous call that walks every frame; on the main thread a long
 * film freezes the studio. The worker opens the project bytes the studio just saved and exports
 * there, so the light table stays live and the export can be cancelled by terminating the worker.
 * The project is a complete snapshot: drawing after the click does not change the file being made.
 */

import init, { WasmSession } from "../static/wasm/pegbar_wasm.js";

interface ExportRequest {
  project: Uint8Array;
  opts: Record<string, unknown>;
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
