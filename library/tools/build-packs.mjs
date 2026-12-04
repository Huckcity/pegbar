#!/usr/bin/env node
/**
 * Build the library's packs from the source files.
 *
 *   node library/tools/build-packs.mjs
 *
 * A pack is a zip in the format docs/WAVE3.md freezes: `pack.json` at the root, then one file
 * per brush, palette, paper and template, at the same relative paths the library uses. The zip
 * writer stores entries with a fixed timestamp, so two runs produce identical bytes.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { libraryDir, readManifest } from "./engine.mjs";
import { buildZip } from "./zip.mjs";

/**
 * The packs the library ships. Ids are looked up in the manifest, so a missing asset is a build
 * error rather than a pack with a dangling reference.
 */
export const PACKS = [
  {
    id: "starter",
    name: "Pegbar starter pack",
    version: "1.0.0",
    licence: "CC0-1.0",
    price: null,
    blurb:
      "The sixteen starter brushes, four paper stocks, six palettes and the three M2 practice templates, in one free pack.",
    brushes: [
      "hard-pencil",
      "soft-pencil",
      "non-photo-blue",
      "technical-pen",
      "brush-pen",
      "charcoal",
      "chalk",
      "marker",
      "airbrush",
      "watercolour",
      "smudge",
      "kneaded-eraser",
      "vinyl-eraser",
      "pencil-eraser",
      "fine-liner",
      "dry-brush",
    ],
    palettes: ["pencil-test", "cel-paint", "storyboard", "blueprint", "pastel-wash", "ink-and-wash"],
    papers: ["plain", "toothy", "laid", "blueprint"],
    templates: ["bouncing-ball", "walk-cycle", "title-card"],
  },
  {
    id: "ink-and-paper",
    name: "Ink and paper",
    version: "1.0.0",
    licence: "CC0-1.0",
    price: null,
    blurb:
      "Dip pens, a dry brush and a loaded mop, with laid and toothy stock, the ink and wash palette and a title card to try them on.",
    brushes: [
      "hard-pencil",
      "soft-pencil",
      "technical-pen",
      "brush-pen",
      "charcoal",
      "watercolour",
      "smudge",
      "dry-brush",
      "fine-liner",
      "kneaded-eraser",
    ],
    palettes: ["ink-and-wash", "storyboard"],
    papers: ["laid", "toothy"],
    templates: ["title-card"],
  },
];

const KINDS = ["brushes", "palettes", "papers", "templates"];

function findEntry(manifest, kind, id, packId) {
  const entry = (manifest[kind] ?? []).find((item) => item.id === id);
  if (!entry) throw new Error(`pack ${packId}: no ${kind} entry with id ${id}`);
  if (!entry.path.startsWith(`${kind}/`)) {
    throw new Error(`pack ${packId}: ${kind}/${id} has path ${entry.path}, outside ${kind}/`);
  }
  return entry;
}

/** Build one pack's zip and its `pack.json`, without writing anything. */
export async function buildPack(definition, manifest) {
  const lists = {};
  for (const kind of KINDS) {
    lists[kind] = definition[kind].map((id) => findEntry(manifest, kind, id, definition.id).path);
  }
  const packJson = {
    format: 1,
    id: definition.id,
    name: definition.name,
    version: definition.version,
    licence: definition.licence,
    blurb: definition.blurb,
    price: definition.price,
    brushes: lists.brushes,
    palettes: lists.palettes,
    papers: lists.papers,
    templates: lists.templates,
  };
  const entries = [
    {
      path: "pack.json",
      data: Buffer.from(`${JSON.stringify(packJson, null, 2)}\n`, "utf8"),
    },
  ];
  const seen = new Set();
  for (const kind of KINDS) {
    for (const path of lists[kind]) {
      if (seen.has(path)) throw new Error(`pack ${definition.id}: ${path} is listed twice`);
      seen.add(path);
      entries.push({ path, data: await readFile(join(libraryDir, path)) });
    }
  }
  return { id: definition.id, pack: packJson, bytes: buildZip(entries) };
}

/** Build every pack; returns `[{ id, pack, bytes }]` in declaration order. */
export async function buildPacks(manifest) {
  const source = manifest ?? (await readManifest());
  const packs = [];
  for (const definition of PACKS) {
    packs.push(await buildPack(definition, source));
  }
  return packs;
}

async function main() {
  const manifest = await readManifest();
  const outDir = join(libraryDir, "packs");
  await mkdir(outDir, { recursive: true });
  for (const built of await buildPacks(manifest)) {
    const path = join(outDir, `${built.id}.zip`);
    await writeFile(path, built.bytes);
    const counts = KINDS.map((kind) => `${built.pack[kind].length} ${kind}`).join(", ");
    console.log(`wrote packs/${built.id}.zip (${counts}, ${built.bytes.length} bytes)`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
