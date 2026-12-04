import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The engine is a WebAssembly module built by `scripts/build-wasm.sh` into `static/wasm`, which
// is served as-is: no bundling of the module, and no import analysis of the generated bindings.
export default defineConfig({
  // The studio is mounted at `/app/` on the product site as well as at a domain root, so every
  // emitted path is relative.
  base: "./",
  plugins: [react()],
  // Relative asset paths, so the built studio works at a domain root and under a prefix such as
  // /app/, where the product site mounts it.
  base: "./",
  build: {
    target: "es2022",
    outDir: "dist",
    assetsInlineLimit: 0,
  },
  server: {
    fs: { strict: false },
  },
  optimizeDeps: {
    exclude: ["pegbar-wasm"],
  },
});
