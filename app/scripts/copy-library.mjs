#!/usr/bin/env node
/**
 * Copy the starter library into the studio's build.
 *
 * The studio is mounted at `/app/` on the product site and at the domain root under `vite
 * preview`; fetching `./library/...` from the page works in both places when the library sits
 * beside `index.html`. The site's build copies `app/dist` wholesale, so `/app/library/...` is
 * served with no site change.
 *
 * Run after `vite build`: the build empties `dist`, so a copy made before it would be lost.
 *   node scripts/copy-library.mjs
 */
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(root, "..", "library");
const out = process.env.PEGBAR_LIBRARY_OUT
  ? resolve(process.env.PEGBAR_LIBRARY_OUT)
  : join(root, "dist", "library");

const PARTS = ["manifest.json", "brushes", "palettes", "papers", "templates", "packs", "films"];

const manifest = join(source, "manifest.json");
if (!existsSync(manifest)) {
  console.error(`copy-library: no manifest at ${manifest}`);
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

let copied = 0;
const missing = [];
for (const part of PARTS) {
  const from = join(source, part);
  if (!existsSync(from)) {
    missing.push(part);
    continue;
  }
  cpSync(from, join(out, part), { recursive: true });
  copied += 1;
}

if (existsSync(join(out, "manifest.json"))) {
  console.log(
    `copy-library: ${copied} of ${PARTS.length} parts copied to ${out}` +
      (missing.length > 0 ? ` (not in the library yet: ${missing.join(", ")})` : ""),
  );
} else {
  console.error(`copy-library: the manifest did not land in ${out}`);
  process.exit(1);
}
