/**
 * A WebM reader for the journey rig: the EBML structure only, so it needs no decoder and no
 * external tool. It answers what a journey asserts on an export: the tracks with their codecs
 * and sizes, how many frames the picture has, and whether the picture carries alpha.
 */

const ID = {
  EBML: 0x1a45dfa3,
  DocType: 0x4282,
  Segment: 0x18538067,
  Info: 0x1549a966,
  TimestampScale: 0x2ad7b1,
  Duration: 0x4489,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  CodecID: 0x86,
  Video: 0xe0,
  PixelWidth: 0xb0,
  PixelHeight: 0xba,
  AlphaMode: 0x53c0,
  Audio: 0xe1,
  Channels: 0x9f,
  SamplingFrequency: 0xb5,
  Cluster: 0x1f43b675,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  BlockAdditions: 0x75a1,
};

const CONTAINERS = new Set([
  ID.EBML,
  ID.Segment,
  ID.Info,
  ID.Tracks,
  ID.TrackEntry,
  ID.Video,
  ID.Audio,
  ID.Cluster,
  ID.BlockGroup,
  ID.BlockAdditions,
]);

function readId(data, offset) {
  const first = data[offset];
  let length = 1;
  if (first & 0x80) length = 1;
  else if (first & 0x40) length = 2;
  else if (first & 0x20) length = 3;
  else if (first & 0x10) length = 4;
  else throw new Error(`not an EBML id at byte ${offset}`);
  let id = 0;
  for (let index = 0; index < length; index += 1) id = id * 256 + data[offset + index];
  return { id, length };
}

/** A size of -1 is the unknown size a streaming writer leaves on a segment or a cluster. */
function readSize(data, offset) {
  const first = data[offset];
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && !(first & mask)) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8) throw new Error(`not an EBML size at byte ${offset}`);
  let value = first & (mask - 1);
  let unknown = value === mask - 1;
  for (let index = 1; index < length; index += 1) {
    const byte = data[offset + index];
    if (byte !== 0xff) unknown = false;
    value = value * 256 + byte;
  }
  return { size: unknown ? -1 : value, length };
}

/**
 * Read a WebM's document type, duration and tracks, and count its blocks.
 *
 * @param {Uint8Array | Buffer} input the file's bytes
 * @returns {{
 *   docType: string,
 *   durationMs: number,
 *   tracks: {
 *     number: number, type: string, codecId: string, width: number, height: number,
 *     channels: number, sampleRate: number, alphaMode: number
 *   }[],
 *   videoFrames: number,
 *   alphaFrames: number,
 *   audioPackets: number,
 *   hasVideo: boolean,
 *   hasAudio: boolean,
 *   hasAlpha: boolean
 * }}
 */
export function readWebm(input) {
  const data = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const file = {
    docType: "",
    durationMs: 0,
    tracks: [],
    videoFrames: 0,
    alphaFrames: 0,
    audioPackets: 0,
    hasVideo: false,
    hasAudio: false,
    hasAlpha: false,
  };
  const tracks = [];
  /** Every block, with its track number and whether a BlockAdditions followed it. */
  const blocks = [];
  let timestampScale = 1_000_000;
  let duration = 0;
  let current = null;
  let pendingBlock = null;

  const uint = (start, end) => {
    let value = 0;
    for (let index = start; index < end; index += 1) value = value * 256 + data[index];
    return value;
  };
  const text = (start, end) => String.fromCharCode(...data.subarray(start, end));

  const walk = (start, end) => {
    let offset = start;
    while (offset < end) {
      const id = readId(data, offset);
      const size = readSize(data, offset + id.length);
      const body = offset + id.length + size.length;
      const bodyEnd = size.size < 0 ? end : Math.min(body + size.size, end);
      if (body > end) break;

      if (id.id === ID.DocType) {
        file.docType = text(body, bodyEnd);
      } else if (id.id === ID.TimestampScale) {
        timestampScale = uint(body, bodyEnd);
      } else if (id.id === ID.Duration) {
        duration = bodyEnd - body === 4 ? view.getFloat32(body) : view.getFloat64(body);
      } else if (id.id === ID.TrackEntry) {
        current = {
          number: 0,
          type: "",
          codecId: "",
          width: 0,
          height: 0,
          channels: 0,
          sampleRate: 0,
          alphaMode: 0,
        };
        tracks.push(current);
        walk(body, bodyEnd);
      } else if (id.id === ID.TrackNumber && current) {
        current.number = uint(body, bodyEnd);
      } else if (id.id === ID.TrackType && current) {
        current.type = uint(body, bodyEnd) === 1 ? "video" : uint(body, bodyEnd) === 2 ? "audio" : "";
      } else if (id.id === ID.CodecID && current) {
        current.codecId = text(body, bodyEnd);
      } else if (id.id === ID.PixelWidth && current) {
        current.width = uint(body, bodyEnd);
      } else if (id.id === ID.PixelHeight && current) {
        current.height = uint(body, bodyEnd);
      } else if (id.id === ID.AlphaMode && current) {
        current.alphaMode = uint(body, bodyEnd);
      } else if (id.id === ID.Channels && current) {
        current.channels = uint(body, bodyEnd);
      } else if (id.id === ID.SamplingFrequency && current) {
        current.sampleRate = bodyEnd - body === 4 ? view.getFloat32(body) : view.getFloat64(body);
      } else if (id.id === ID.SimpleBlock) {
        // The block's first byte is its track number as a one-byte variable integer.
        blocks.push({ track: data[body] & 0x7f, alpha: false });
      } else if (id.id === ID.Block) {
        pendingBlock = { track: data[body] & 0x7f, alpha: false };
        blocks.push(pendingBlock);
      } else if (id.id === ID.BlockAdditions && pendingBlock) {
        pendingBlock.alpha = true;
      } else if (CONTAINERS.has(id.id)) {
        walk(body, bodyEnd);
      }
      offset = bodyEnd;
      if (size.size < 0) break;
    }
  };

  walk(0, data.length);

  file.tracks = tracks;
  file.durationMs = (duration * timestampScale) / 1_000_000;
  const video = tracks.find((track) => track.type === "video");
  const audio = tracks.find((track) => track.type === "audio");
  file.hasVideo = Boolean(video);
  file.hasAudio = Boolean(audio);
  file.hasAlpha = Boolean(video && video.alphaMode === 1);
  for (const block of blocks) {
    if (video && block.track === video.number) {
      file.videoFrames += 1;
      if (block.alpha) file.alphaFrames += 1;
    } else if (audio && block.track === audio.number) {
      file.audioPackets += 1;
    }
  }
  return file;
}
