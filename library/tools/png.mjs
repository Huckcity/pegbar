/**
 * A tiny PNG writer, so the library builds its paper stocks with no dependencies.
 *
 * The output is 8-bit RGBA, non-interlaced, filter 0 on every row. `node:zlib` supplies the
 * deflate stream. The engine's importer reads exactly this colour type, which is how the
 * validator proves each paper texture loads.
 */

import { deflateSync } from "node:zlib";
import { writeFile } from "node:fs/promises";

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

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type, "ascii");
  const body = Buffer.alloc(8 + data.length);
  body.writeUInt32BE(data.length, 0);
  name.copy(body, 4);
  data.copy(body, 8);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body.subarray(4)), 0);
  return Buffer.concat([body, crc]);
}

/** Encode `rgba` (row-major, tight, 4 bytes per pixel) as a PNG. */
export function encodePng(width, height, rgba) {
  if (rgba.length !== width * height * 4) {
    throw new Error(`expected ${width * height * 4} bytes, got ${rgba.length}`);
  }
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  header[10] = 0; // deflate
  header[11] = 0; // filter method
  header[12] = 0; // no interlace
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(
      raw,
      y * (stride + 1) + 1,
    );
  }
  return Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Write a PNG to disk. */
export async function writePng(path, width, height, rgba) {
  await writeFile(path, encodePng(width, height, rgba));
}
