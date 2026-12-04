/**
 * Reading a video into drawings, in the page.
 *
 * The browser has no demuxer: WebCodecs decodes, but nothing splits an MP4 or WebM into packets,
 * and the engine's own video import needs ffmpeg, which the browser build does not carry. So the
 * file is loaded into an HTMLVideoElement, stepped through at 1/60 s, and each newly presented
 * frame is drawn to a canvas and written as a PNG. Identical neighbours are dropped, which turns
 * the 12 fps fixture into its 24 real frames without knowing the file's frame rate up front.
 *
 * The PNGs go into a stored zip (the engine's PNG-sequence import reads it) onto a reference
 * plane. A reference is a guide under the working plane and never appears in an export.
 */

/** The most drawings one video import may make. The person can import the rest in another go. */
export const MAX_VIDEO_FRAMES = 600;

/** How finely the decoder is stepped. 60 Hz catches every frame rate the studio advertises. */
const SEEK_STEP = 1 / 60;

/** How long one seek may take before the import gives up with a readable error. */
const SEEK_TIMEOUT_MS = 8_000;

export interface VideoFrames {
  /** A stored zip of `frame_0001.png`, `frame_0002.png`, … in playback order. */
  bytes: Uint8Array;
  frames: number;
  width: number;
  height: number;
  durationSeconds: number;
  /** True when the cap stopped the import before the end of the video. */
  truncated: boolean;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** The CRC-32 the zip format asks for. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc = CRC_TABLE[(crc ^ bytes[index]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** A zip of stored (uncompressed) files. The engine's importer accepts stored entries. */
export function zipStored(entries: { name: string; data: Uint8Array }[]): Uint8Array {
  const encoder = new TextEncoder();
  const prepared = entries.map((entry) => ({
    name: encoder.encode(entry.name),
    data: entry.data,
    crc: crc32(entry.data),
    offset: 0,
  }));
  let size = 22;
  for (const entry of prepared) size += 30 + entry.name.length + entry.data.length;
  size += prepared.reduce((sum, entry) => sum + 46 + entry.name.length, 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  const u16 = (at: number, value: number) => view.setUint16(at, value, true);
  const u32 = (at: number, value: number) => view.setUint32(at, value >>> 0, true);
  const date = ((1980 - 1980) << 9) | (1 << 5) | 1;

  let at = 0;
  for (const entry of prepared) {
    entry.offset = at;
    u32(at, 0x04034b50);
    u16(at + 4, 20);
    u16(at + 6, 0);
    u16(at + 8, 0);
    u16(at + 10, 0);
    u16(at + 12, date);
    u32(at + 14, entry.crc);
    u32(at + 18, entry.data.length);
    u32(at + 22, entry.data.length);
    u16(at + 26, entry.name.length);
    u16(at + 28, 0);
    out.set(entry.name, at + 30);
    out.set(entry.data, at + 30 + entry.name.length);
    at += 30 + entry.name.length + entry.data.length;
  }

  const central = at;
  for (const entry of prepared) {
    u32(at, 0x02014b50);
    u16(at + 4, 20);
    u16(at + 6, 20);
    u16(at + 8, 0);
    u16(at + 10, 0);
    u16(at + 12, 0);
    u16(at + 14, date);
    u32(at + 16, entry.crc);
    u32(at + 20, entry.data.length);
    u32(at + 24, entry.data.length);
    u16(at + 28, entry.name.length);
    u16(at + 30, 0);
    u16(at + 32, 0);
    u16(at + 34, 0);
    u16(at + 36, 0);
    u32(at + 38, 0);
    u32(at + 42, entry.offset);
    out.set(entry.name, at + 46);
    at += 46 + entry.name.length;
  }

  u32(at, 0x06054b50);
  u16(at + 4, 0);
  u16(at + 6, 0);
  u16(at + 8, prepared.length);
  u16(at + 10, prepared.length);
  u32(at + 12, at - central);
  u32(at + 16, central);
  u16(at + 20, 0);
  return out;
}

/** Turn the engine's premultiplied pixels back into straight alpha for an encoder. */
export function unpremultiply(pixels: Uint8Array): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(new ArrayBuffer(pixels.length));
  for (let index = 0; index < pixels.length; index += 4) {
    const alpha = pixels[index + 3]!;
    if (alpha === 0) continue;
    out[index] = Math.min(255, Math.round((pixels[index]! * 255) / alpha));
    out[index + 1] = Math.min(255, Math.round((pixels[index + 1]! * 255) / alpha));
    out[index + 2] = Math.min(255, Math.round((pixels[index + 2]! * 255) / alpha));
    out[index + 3] = alpha;
  }
  return out;
}

function hashPixels(pixels: Uint8ClampedArray): number {
  let hash = 2166136261;
  for (let index = 0; index < pixels.length; index += 1) {
    hash ^= pixels[index]!;
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function pngOf(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("The browser could not write a frame of the video."));
        return;
      }
      void blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject);
    }, "image/png");
  });
}

function loadVideo(video: HTMLVideoElement, src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      finish();
      reject(new Error("The browser took too long to read that video."));
    }, 30_000);
    const finish = () => {
      window.clearTimeout(timer);
      video.removeEventListener("loadeddata", onLoaded);
      video.removeEventListener("error", onError);
    };
    const onLoaded = () => {
      finish();
      resolve();
    };
    const onError = () => {
      finish();
      reject(new Error("That file is not a video this browser can read."));
    };
    video.addEventListener("loadeddata", onLoaded, { once: true });
    video.addEventListener("error", onError, { once: true });
    video.src = src;
    if (video.readyState >= 2) onLoaded();
  });
}

function seekTo(video: HTMLVideoElement, time: number): Promise<void> {
  if (Math.abs(video.currentTime - time) < 1e-6) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      finish();
      reject(new Error("The browser stopped responding while reading that video."));
    }, SEEK_TIMEOUT_MS);
    const finish = () => {
      window.clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
    };
    const onSeeked = () => {
      finish();
      resolve();
    };
    const onError = () => {
      finish();
      reject(new Error("The browser could not decode a frame of that video."));
    };
    video.addEventListener("seeked", onSeeked, { once: true });
    video.addEventListener("error", onError, { once: true });
    video.currentTime = time;
  });
}

/**
 * Read `file` into a zip of PNG frames.
 *
 * `onProgress` is called with seeks completed and seeks expected, so the studio can say it is
 * reading and how far along it is. The loop yields on every seek, so the light table keeps
 * responding while the video is read.
 */
export async function readVideoFrames(
  file: Blob,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<VideoFrames> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.style.cssText =
    "position:fixed;left:-10000px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;";
  document.body.append(video);
  let canvas: HTMLCanvasElement | null = null;
  try {
    await loadVideo(video, url);
    const width = video.videoWidth;
    const height = video.videoHeight;
    const duration = video.duration;
    if (width === 0 || height === 0 || !Number.isFinite(duration) || duration <= 0) {
      throw new Error("That file has no picture this browser can read as a video.");
    }
    canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("The browser could not make a canvas for the video.");
    const total = Math.max(1, Math.ceil(duration / SEEK_STEP));
    const images: { name: string; data: Uint8Array }[] = [];
    let previous: number | null = null;
    let truncated = false;
    let step = 0;
    for (let time = 0; time < duration; time += SEEK_STEP) {
      // The first draw follows a seek too: loadeddata promises the dimensions, not that the
      // first frame has been painted where a canvas can read it.
      const target =
        step === 0
          ? Math.min(0.0001, duration / 2)
          : Math.min(time, Math.max(0, duration - 0.0001));
      await seekTo(video, target);
      context.drawImage(video, 0, 0, width, height);
      const pixels = context.getImageData(0, 0, width, height).data;
      const hash = hashPixels(pixels);
      if (hash !== previous) {
        previous = hash;
        images.push({
          name: `frame_${String(images.length + 1).padStart(4, "0")}.png`,
          data: await pngOf(canvas),
        });
        if (images.length >= MAX_VIDEO_FRAMES) {
          truncated = time + SEEK_STEP < duration;
          break;
        }
      }
      step += 1;
      onProgress(Math.min(step, total), total);
    }
    if (images.length === 0) throw new Error("That video held no frames this browser could read.");
    return {
      bytes: zipStored(images),
      frames: images.length,
      width,
      height,
      durationSeconds: duration,
      truncated,
    };
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.remove();
    canvas?.remove();
    URL.revokeObjectURL(url);
  }
}
