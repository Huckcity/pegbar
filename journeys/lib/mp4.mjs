/**
 * An MP4 reader for the journey rig: the box structure only, so it needs no decoder and no
 * external tool. It answers what a journey asserts on an export: the brand, the tracks with
 * their codecs and sizes, and how many frames the picture has.
 */

const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl"]);

function readU16(data, offset) {
  return (data[offset] << 8) | data[offset + 1];
}

function readU32(data, offset) {
  return (
    ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0
  );
}

function readU64(data, offset) {
  return readU32(data, offset) * 2 ** 32 + readU32(data, offset + 4);
}

function fourcc(data, offset) {
  return String.fromCharCode(data[offset], data[offset + 1], data[offset + 2], data[offset + 3]);
}

/**
 * Read an MP4's brand, duration and tracks.
 *
 * @param {Uint8Array | Buffer} input the file's bytes
 * @returns {{
 *   brand: string,
 *   durationSeconds: number,
 *   tracks: {
 *     handler: string, codec: string, width: number, height: number,
 *     channels: number, sampleRate: number, sampleCount: number, durationSeconds: number
 *   }[],
 *   videoFrames: number,
 *   hasVideo: boolean,
 *   hasAudio: boolean
 * }}
 */
export function readMp4(input) {
  const data = input instanceof Uint8Array ? input : new Uint8Array(input);
  const file = { brand: "", durationSeconds: 0, tracks: [], videoFrames: 0, hasVideo: false, hasAudio: false };
  const tracks = [];
  let current = null;

  const walk = (start, end) => {
    let offset = start;
    while (offset + 8 <= end) {
      let size = readU32(data, offset);
      const name = fourcc(data, offset + 4);
      let header = 8;
      if (size === 1) {
        size = readU64(data, offset + 8);
        header = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < header || offset + size > end) break;
      const body = offset + header;
      const bodyEnd = offset + size;

      if (name === "ftyp") {
        file.brand = fourcc(data, body);
      } else if (name === "trak") {
        current = {
          handler: "",
          codec: "",
          width: 0,
          height: 0,
          channels: 0,
          sampleRate: 0,
          sampleCount: 0,
          durationSeconds: 0,
        };
        tracks.push(current);
        walk(body, bodyEnd);
      } else if (CONTAINERS.has(name)) {
        walk(body, bodyEnd);
      } else if (name === "mvhd") {
        const version = data[body];
        const timescale = version === 1 ? readU32(data, body + 20) : readU32(data, body + 12);
        const duration = version === 1 ? readU64(data, body + 24) : readU32(data, body + 16);
        file.durationSeconds = timescale > 0 ? duration / timescale : 0;
      } else if (name === "mdhd" && current) {
        const version = data[body];
        const timescale = version === 1 ? readU32(data, body + 20) : readU32(data, body + 12);
        const duration = version === 1 ? readU64(data, body + 24) : readU32(data, body + 16);
        current.durationSeconds = timescale > 0 ? duration / timescale : 0;
      } else if (name === "hdlr" && current) {
        // version and flags, pre_defined, then the handler type.
        current.handler = fourcc(data, body + 8);
      } else if (name === "stsd" && current) {
        // version and flags, entry count, then the first sample entry: size, format, six
        // reserved bytes and a data reference index.
        const entry = body + 8;
        current.codec = fourcc(data, entry + 4);
        if (current.handler === "vide") {
          current.width = readU16(data, entry + 32);
          current.height = readU16(data, entry + 34);
        } else if (current.handler === "soun") {
          current.channels = readU16(data, entry + 24);
          // A 16.16 fixed-point rate: the whole part is the first two bytes.
          current.sampleRate = readU16(data, entry + 32);
        }
      } else if (name === "stts" && current) {
        const entries = readU32(data, body + 4);
        let samples = 0;
        for (let index = 0; index < entries; index += 1) {
          samples += readU32(data, body + 8 + index * 8);
        }
        current.sampleCount = samples;
      }
      offset += size;
    }
  };

  walk(0, data.length);
  file.tracks = tracks;
  const video = tracks.find((track) => track.handler === "vide");
  file.hasVideo = Boolean(video);
  file.videoFrames = video ? video.sampleCount : 0;
  file.hasAudio = tracks.some((track) => track.handler === "soun");
  return file;
}
