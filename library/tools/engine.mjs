/**
 * Load the built WebAssembly engine for the library tools.
 *
 * The application builds it with `./scripts/build-wasm.sh`; these tools read the same files.
 * `PEGBAR_WASM_DIR` points the tools at another build, which is useful when checking a branch
 * that has not been rebuilt in place.
 */

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const toolsDir = dirname(fileURLToPath(import.meta.url));
export const libraryDir = join(toolsDir, "..");
export const rootDir = join(libraryDir, "..");

export function wasmDir() {
  return process.env.PEGBAR_WASM_DIR ?? join(rootDir, "app", "static", "wasm");
}

/** Load the generated bindings and instantiate the module. */
export async function loadEngine() {
  const dir = wasmDir();
  const js = join(dir, "pegbar_wasm.js");
  const wasm = join(dir, "pegbar_wasm_bg.wasm");
  let module;
  try {
    module = await import(pathToFileURL(js).href);
  } catch (error) {
    throw new Error(
      `could not load ${js}; run ./scripts/build-wasm.sh first (${error.message})`,
    );
  }
  const bytes = await readFile(wasm);
  await module.default({ module_or_path: bytes });
  return module;
}

/** Read a JSON file under the library. */
export async function readLibraryJson(path) {
  const text = await readFile(join(libraryDir, path), "utf8");
  return JSON.parse(text);
}

/** Read and parse the manifest. */
export async function readManifest() {
  return readLibraryJson("manifest.json");
}
