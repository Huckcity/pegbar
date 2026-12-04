/**
 * A GIF reader for the journey rig: the block structure only, so it needs no decoder and no
 * external tool. When a journey needs pixels it decodes the file in the page, where the browser
 * already has a GIF decoder.
 */

/**
 * Read a GIF's size, frame count and per-frame delays.
 *
 * @param {Uint8Array | Buffer} input the file's bytes
 * @returns {{ width: number, height: number, frameCount: number, frames: { delayCs: number }[], durationMs: number }}
 */
export function readGif(input) {
  const data = input instanceof Uint8Array ? input : new Uint8Array(input);
  const signature = String.fromCharCode(...data.subarray(0, 6));
  if (signature !== "GIF89a" && signature !== "GIF87a") {
    throw new Error(`not a GIF: ${JSON.stringify(signature)}`);
  }
  const width = data[6] | (data[7] << 8);
  const height = data[8] | (data[9] << 8);
  const packed = data[10];
  let offset = 13;
  if (packed & 0x80) offset += 3 * (1 << ((packed & 0x07) + 1));

  const frames = [];
  let delayCs = 0;
  while (offset < data.length) {
    const marker = data[offset];
    if (marker === 0x3b) break;
    if (marker === 0x21) {
      const label = data[offset + 1];
      let cursor = offset + 2;
      if (label === 0xf9) {
        // Graphic control extension: size, packed, delay (two bytes), transparent index.
        delayCs = data[cursor + 2] | (data[cursor + 3] << 8);
      }
      while (data[cursor] !== 0) cursor += data[cursor] + 1;
      offset = cursor + 1;
      continue;
    }
    if (marker === 0x2c) {
      const localPacked = data[offset + 9];
      let cursor = offset + 10;
      if (localPacked & 0x80) cursor += 3 * (1 << ((localPacked & 0x07) + 1));
      cursor += 1; // the LZW minimum code size
      while (data[cursor] !== 0) cursor += data[cursor] + 1;
      offset = cursor + 1;
      frames.push({ delayCs });
      delayCs = 0;
      continue;
    }
    throw new Error(`unknown GIF block 0x${marker.toString(16)} at offset ${offset}`);
  }
  if (frames.length === 0) throw new Error("the GIF has no frames");
  return {
    width,
    height,
    frameCount: frames.length,
    frames,
    durationMs: frames.reduce((total, frame) => total + frame.delayCs * 10, 0),
  };
}
