/**
 * Brush packs: a zip in the format `docs/WAVE3.md` §3 fixes.
 *
 * A pack is `pack.json` plus files it names. The studio exports the person's own brushes with
 * `pack.json` and one brush JSON each, and imports any pack by reading the zip. The zip reader
 * accepts stored and deflated entries, because the library's packs are written by another tool,
 * and the writer stores entries uncompressed: a handful of small JSON files gains nothing from
 * deflate and a stored zip is easier to inspect.
 *
 * Nothing here touches the DOM or the engine: bytes in, bytes out, so the tests cover the format
 * without a browser.
 */

import {
  normaliseBrush,
  normalisePalette,
  type SavedBrush,
} from "./library";
import type { Brush, Palette } from "./model";

export interface PackManifest {
  format: number;
  id: string;
  name: string;
  version: string;
  licence: string;
  blurb: string;
  price: number | null;
  brushes: string[];
  palettes: string[];
  papers: string[];
  templates: string[];
}

export interface PackBrushFile {
  path: string;
  brush: Brush;
}

export interface PackPaletteFile {
  path: string;
  palette: Palette;
}

/** A paper's metadata is all the studio needs to lay it under the light table. */
export interface PackPaperFile {
  path: string;
  name: string;
  baseColor: string | null;
  bytes: Uint8Array;
}

export interface PackTemplateFile {
  path: string;
  name: string;
  bytes: Uint8Array;
}

export interface PackContents {
  manifest: PackManifest;
  brushes: PackBrushFile[];
  palettes: PackPaletteFile[];
  papers: PackPaperFile[];
  templates: PackTemplateFile[];
}

export interface PackExportOptions {
  id?: string;
  name?: string;
  version?: string;
  licence?: string;
  blurb?: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function bufferOf(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function record(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function listOf(raw: unknown): unknown[] {
  return Array.isArray(raw) ? raw : [];
}

function slugOf(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "pack";
}

// ------------------------------------------------------------------ zip writing

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 0xff]! ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

interface ZipInput {
  name: string;
  data: Uint8Array;
}

interface CentralEntry {
  name: Uint8Array;
  crc: number;
  size: number;
  offset: number;
}

const UTF8_FLAG = 0x0800;
const DOS_DATE = 0x0021; // 1 January 1980, the earliest a zip can express.

/**
 * Write a zip with every entry stored uncompressed. Names are UTF-8 and there is no comment, so
 * reading it back is a matter of walking the central directory.
 */
export function writeZip(entries: ZipInput[]): Uint8Array {
  const local: Uint8Array[] = [];
  const central: CentralEntry[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const crc = crc32(entry.data);
    const header = new Uint8Array(30 + name.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, UTF8_FLAG, true);
    view.setUint16(8, 0, true);
    view.setUint16(10, 0, true);
    view.setUint16(12, DOS_DATE, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, entry.data.length, true);
    view.setUint32(22, entry.data.length, true);
    view.setUint16(26, name.length, true);
    view.setUint16(28, 0, true);
    header.set(name, 30);
    local.push(header, entry.data);
    central.push({ name, crc, size: entry.data.length, offset });
    offset += header.length + entry.data.length;
  }

  const directory: Uint8Array[] = [];
  let directorySize = 0;
  for (const entry of central) {
    const header = new Uint8Array(46 + entry.name.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 20, true);
    view.setUint16(8, UTF8_FLAG, true);
    view.setUint16(10, 0, true);
    view.setUint16(12, 0, true);
    view.setUint16(14, DOS_DATE, true);
    view.setUint32(16, entry.crc, true);
    view.setUint32(20, entry.size, true);
    view.setUint32(24, entry.size, true);
    view.setUint16(28, entry.name.length, true);
    view.setUint16(30, 0, true);
    view.setUint16(32, 0, true);
    view.setUint16(34, 0, true);
    view.setUint16(36, 0, true);
    view.setUint32(38, 0, true);
    view.setUint32(42, entry.offset, true);
    header.set(entry.name, 46);
    directory.push(header);
    directorySize += header.length;
  }

  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(4, 0, true);
  endView.setUint16(6, 0, true);
  endView.setUint16(8, central.length, true);
  endView.setUint16(10, central.length, true);
  endView.setUint32(12, directorySize, true);
  endView.setUint32(16, offset, true);
  endView.setUint16(20, 0, true);

  const total = offset + directorySize + end.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...local, ...directory, end]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

// ------------------------------------------------------------------ zip reading

function checkedName(name: string): string {
  const normal = name.replace(/\\/g, "/");
  const parts = normal.split("/");
  if (normal.startsWith("/") || parts.some((part) => part === "..")) {
    throw new Error(`the pack names a file outside it: ${name}`);
  }
  return normal;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("this browser cannot open a compressed pack");
  }
  const stream = new Blob([bufferOf(data)])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Read every file in a zip, by name. Stored and deflated entries are both accepted. */
export async function readZip(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let cursor = bytes.length - 22; cursor >= 0 && cursor >= bytes.length - 22 - 0xffff; cursor -= 1) {
    if (view.getUint32(cursor, true) === 0x06054b50) {
      end = cursor;
      break;
    }
  }
  if (end < 0) throw new Error("the file is not a zip this studio can read");
  const count = view.getUint16(end + 10, true);
  const directoryOffset = view.getUint32(end + 16, true);
  if (count === 0 || directoryOffset === 0) throw new Error("the zip has no files");

  const files = new Map<string, Uint8Array>();
  let cursor = directoryOffset;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error("the zip's directory is damaged");
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const size = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    if ((flags & 0x0001) !== 0) throw new Error("the pack is encrypted");
    const name = checkedName(
      decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength)),
    );
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`the zip entry ${name} has no header`);
    }
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    if (start + compressedSize > bytes.length) {
      throw new Error(`the zip entry ${name} is cut short`);
    }
    const stored = bytes.subarray(start, start + compressedSize);
    let data: Uint8Array;
    if (method === 0) data = stored.slice();
    else if (method === 8) data = await inflateRaw(stored);
    else throw new Error(`the zip entry ${name} uses an unsupported compression (${method})`);
    if (size !== data.length) {
      throw new Error(`the zip entry ${name} unpacks to the wrong length`);
    }
    files.set(name, data);
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

// ------------------------------------------------------------------ pack files

function stringList(raw: unknown, where: string): string[] {
  const list = listOf(raw);
  return list.map((item, index) => {
    if (typeof item !== "string" || item.length === 0) {
      throw new Error(`pack.json ${where}[${index}] is not a file path`);
    }
    return checkedName(item);
  });
}

/** Read `pack.json`, which every pack starts with. */
export function parsePackManifest(raw: unknown): PackManifest {
  const source = record(raw);
  const format = typeof source.format === "number" ? source.format : 0;
  if (format !== 1) {
    throw new Error(`this pack is format ${format || "unknown"}; this studio reads 1`);
  }
  const id = text(source.id);
  const name = text(source.name);
  if (id.length === 0 || name.length === 0) {
    throw new Error("pack.json has no id or name");
  }
  return {
    format,
    id,
    name,
    version: text(source.version, "1.0.0"),
    licence: text(source.licence, "CC0-1.0"),
    blurb: text(source.blurb),
    price: typeof source.price === "number" ? source.price : null,
    brushes: stringList(source.brushes, "brushes"),
    palettes: stringList(source.palettes, "palettes"),
    papers: stringList(source.papers, "papers"),
    templates: stringList(source.templates, "templates"),
  };
}

function fileOf(files: Map<string, Uint8Array>, path: string): Uint8Array {
  const bytes = files.get(path);
  if (!bytes) throw new Error(`the pack names ${path}, but the zip does not contain it`);
  return bytes;
}

function jsonOf(files: Map<string, Uint8Array>, path: string): unknown {
  try {
    return JSON.parse(decoder.decode(fileOf(files, path))) as unknown;
  } catch (error) {
    throw new Error(`the pack's ${path} is not valid JSON (${messageOf(error)})`);
  }
}

function stemOf(path: string): string {
  const name = path.split("/").at(-1) ?? path;
  return name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
}

/** Read a pack and everything it names. */
export async function readPack(bytes: Uint8Array): Promise<PackContents> {
  const files = await readZip(bytes);
  const manifest = parsePackManifest(jsonOf(files, "pack.json"));
  const brushes: PackBrushFile[] = [];
  for (const path of manifest.brushes) {
    brushes.push({ path, brush: normaliseBrush(jsonOf(files, path), stemOf(path)) });
  }
  const palettes: PackPaletteFile[] = [];
  for (const path of manifest.palettes) {
    palettes.push({ path, palette: normalisePalette(jsonOf(files, path), stemOf(path)) });
  }
  const papers: PackPaperFile[] = [];
  for (const path of manifest.papers) {
    const paperBytes = fileOf(files, path);
    let name = stemOf(path);
    let baseColor: string | null = null;
    try {
      const meta = record(JSON.parse(decoder.decode(paperBytes)) as unknown);
      name = text(meta.name, name);
      baseColor = typeof meta.baseColor === "string" ? meta.baseColor : null;
    } catch {
      // A paper that carries its texture as bytes has no metadata to read; keep the file stem.
    }
    papers.push({ path, name, baseColor, bytes: paperBytes });
  }
  const templates: PackTemplateFile[] = [];
  for (const path of manifest.templates) {
    templates.push({ path, name: stemOf(path), bytes: fileOf(files, path) });
  }
  return { manifest, brushes, palettes, papers, templates };
}

// ------------------------------------------------------------------ export

/**
 * Export the person's brushes as a pack. Each brush becomes `brushes/<slug>.json`, the same
 * shape the library uses, and `pack.json` names them.
 */
export function exportBrushPack(
  brushes: SavedBrush[],
  options: PackExportOptions = {},
): Uint8Array {
  const name = options.name?.trim() || "My brushes";
  const id = options.id?.trim() || slugOf(name);
  const files: ZipInput[] = [];
  const used = new Set<string>();
  const paths: string[] = [];
  for (const [index, saved] of brushes.entries()) {
    const base = slugOf(saved.name);
    let slug = base;
    for (let suffix = 2; used.has(slug); suffix += 1) slug = `${base}-${suffix}`;
    used.add(slug);
    const path = `brushes/${slug}.json`;
    paths.push(path);
    const brush: Brush = { ...saved.params, id: index + 1, name: saved.name };
    files.push({ name: path, data: encoder.encode(`${JSON.stringify(brush, null, 2)}\n`) });
  }
  const manifest: PackManifest = {
    format: 1,
    id,
    name,
    version: options.version ?? "1.0.0",
    licence: options.licence ?? "CC0-1.0",
    blurb: options.blurb ?? "Brushes saved in Pegbar.",
    price: null,
    brushes: paths,
    palettes: [],
    papers: [],
    templates: [],
  };
  files.unshift({
    name: "pack.json",
    data: encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`),
  });
  return writeZip(files);
}

/** A file name for a downloaded pack. */
export function packFileName(name: string): string {
  return `${slugOf(name)}.zip`;
}
