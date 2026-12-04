/**
 * A tiny deterministic ZIP writer and reader, so the library builds its packs with no
 * dependencies.
 *
 * The writer stores every entry uncompressed with a fixed DOS timestamp. The same file list
 * produces the same bytes on every run, which is what the pack check relies on. The reader
 * understands stored and deflated entries, verifies every CRC and size, and rejects paths that
 * try to leave the archive.
 */

import { inflateRawSync } from "node:zlib";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/** The CRC-32 of a buffer, as ZIP stores it. */
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const SIGNATURE_LOCAL = 0x04034b50;
const SIGNATURE_CENTRAL = 0x02014b50;
const SIGNATURE_END = 0x06054b50;
/** 2026-01-01 00:00, so a rebuild is byte-identical. */
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
const DOS_TIME = 0;
const UTF8_FLAG = 0x0800;

function localHeader(name, data, crc) {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(SIGNATURE_LOCAL, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(UTF8_FLAG, 6);
  header.writeUInt16LE(0, 8); // stored
  header.writeUInt16LE(DOS_TIME, 10);
  header.writeUInt16LE(DOS_DATE, 12);
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(data.length, 18);
  header.writeUInt32LE(data.length, 22);
  header.writeUInt16LE(name.length, 26);
  header.writeUInt16LE(0, 28);
  return header;
}

function centralHeader(name, data, crc, offset) {
  const header = Buffer.alloc(46);
  header.writeUInt32LE(SIGNATURE_CENTRAL, 0);
  header.writeUInt16LE(20, 4); // version made by
  header.writeUInt16LE(20, 6); // version needed
  header.writeUInt16LE(UTF8_FLAG, 8);
  header.writeUInt16LE(0, 10); // stored
  header.writeUInt16LE(DOS_TIME, 12);
  header.writeUInt16LE(DOS_DATE, 14);
  header.writeUInt32LE(crc, 16);
  header.writeUInt32LE(data.length, 20);
  header.writeUInt32LE(data.length, 24);
  header.writeUInt16LE(name.length, 28);
  header.writeUInt16LE(0, 30); // extra
  header.writeUInt16LE(0, 32); // comment
  header.writeUInt16LE(0, 34); // disk
  header.writeUInt16LE(0, 36); // internal attributes
  header.writeUInt32LE(0, 38); // external attributes
  header.writeUInt32LE(offset, 42);
  return header;
}

/** Build a zip from `{ path, data }` entries, in the order given. */
export function buildZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.path, "utf8");
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const crc = crc32(data);
    const header = localHeader(name, data, crc);
    parts.push(header, name, data);
    central.push({ name, data, crc, offset });
    offset += header.length + name.length + data.length;
  }
  const centralOffset = offset;
  for (const entry of central) {
    const header = centralHeader(entry.name, entry.data, entry.crc, entry.offset);
    parts.push(header, entry.name);
    offset += header.length + entry.name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(SIGNATURE_END, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(offset - centralOffset, 12);
  end.writeUInt32LE(centralOffset, 16);
  end.writeUInt16LE(0, 20);
  parts.push(end);
  return Buffer.concat(parts);
}

/** True when a path is relative and stays inside the archive. */
export function safeZipPath(path) {
  if (typeof path !== "string" || path.length === 0) return false;
  if (path.startsWith("/") || path.includes("\\") || path.includes("\0")) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/**
 * Read a zip into a Map of path to bytes. Throws a descriptive error on a malformed archive,
 * an encrypted entry, a duplicate path, a bad CRC or an unsafe path.
 */
export function readZip(bytes) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const minimum = Math.max(0, buffer.length - 65557);
  let endOffset = -1;
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) === SIGNATURE_END) {
      endOffset = offset;
      break;
    }
  }
  if (endOffset < 0) throw new Error("not a zip: no end-of-central-directory record");
  const count = buffer.readUInt16LE(endOffset + 10);
  const centralSize = buffer.readUInt32LE(endOffset + 12);
  const centralOffset = buffer.readUInt32LE(endOffset + 16);
  if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new Error("zip64 archives are not supported");
  }
  if (centralOffset + centralSize > buffer.length) {
    throw new Error("the central directory runs past the end of the file");
  }
  const entries = new Map();
  let pointer = centralOffset;
  for (let index = 0; index < count; index += 1) {
    if (pointer + 46 > buffer.length || buffer.readUInt32LE(pointer) !== SIGNATURE_CENTRAL) {
      throw new Error(`central directory entry ${index} is missing`);
    }
    const flags = buffer.readUInt16LE(pointer + 8);
    const method = buffer.readUInt16LE(pointer + 10);
    const crc = buffer.readUInt32LE(pointer + 16);
    const compressedSize = buffer.readUInt32LE(pointer + 20);
    const size = buffer.readUInt32LE(pointer + 24);
    const nameLength = buffer.readUInt16LE(pointer + 28);
    const extraLength = buffer.readUInt16LE(pointer + 30);
    const commentLength = buffer.readUInt16LE(pointer + 32);
    const offset = buffer.readUInt32LE(pointer + 42);
    const nameStart = pointer + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > buffer.length) throw new Error("a central directory name is truncated");
    const name = buffer.toString("utf8", nameStart, nameEnd);
    if (!safeZipPath(name)) throw new Error(`unsafe zip path: ${JSON.stringify(name)}`);
    if (entries.has(name)) throw new Error(`duplicate zip entry: ${name}`);
    if (flags & 0x0001) throw new Error(`${name} is encrypted`);
    pointer = nameEnd + extraLength + commentLength;

    if (offset + 30 > buffer.length || buffer.readUInt32LE(offset) !== SIGNATURE_LOCAL) {
      throw new Error(`${name} has no local header`);
    }
    const localNameLength = buffer.readUInt16LE(offset + 26);
    const localExtraLength = buffer.readUInt16LE(offset + 28);
    const localName = buffer.toString("utf8", offset + 30, offset + 30 + localNameLength);
    if (localName !== name) throw new Error(`${name} does not match its local header`);
    const dataStart = offset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) throw new Error(`${name} is truncated`);
    const stored = buffer.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      data = Buffer.from(stored);
    } else if (method === 8) {
      try {
        data = inflateRawSync(stored);
      } catch (error) {
        throw new Error(`${name} does not inflate: ${error.message}`);
      }
    } else {
      throw new Error(`${name} uses unsupported compression method ${method}`);
    }
    if (data.length !== size) {
      throw new Error(`${name} is ${data.length} bytes, the directory says ${size}`);
    }
    if (crc32(data) !== crc) throw new Error(`${name} has a bad CRC`);
    entries.set(name, data);
  }
  return entries;
}
