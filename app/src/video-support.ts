/**
 * What this browser can encode as video.
 *
 * WebCodecs is the only encoder the page has, and the two muxers take specific codecs: MP4 is
 * H.264 with AAC or Opus, WebM is VP9 with Opus and an optional alpha plane. Playwright's
 * bundled Chromium has no AAC encoder, and neither does Chrome on Linux, so an MP4 with sound
 * carries Opus there; MP4 is left out only when the browser has no H.264 encoder, or no audio
 * encoder at all for a film that has sound.
 *
 * `probeVideoSupport` runs on the main thread for the format list. The worker probes again with
 * the same rules before it starts, because a worker and the page can differ in what they expose.
 */

/** H.264 codecs to try, from the baseline profile up. The first the browser supports wins. */
const H264_CODECS = [
  "avc1.42001f",
  "avc1.420028",
  "avc1.4d0028",
  "avc1.640028",
  "avc1.640033",
] as const;

/** VP9 codecs by level, so a 1080p film is not offered a level made for thumbnails. */
const VP9_CODECS = [
  "vp09.00.10.08",
  "vp09.00.11.08",
  "vp09.00.20.08",
  "vp09.00.21.08",
  "vp09.00.30.08",
  "vp09.00.31.08",
  "vp09.00.40.08",
  "vp09.00.41.08",
  "vp09.00.50.08",
] as const;

const VIDEO_BITRATE = 6_000_000;

export interface VideoSupport {
  /** Whether an MP4 with this film's sound can be written here. */
  mp4: boolean;
  /** Whether a WebM with this film's sound can be written here. */
  webm: boolean;
  /** The H.264 codec string to configure, when there is one. */
  mp4Codec: string | null;
  /** The VP9 codec string to configure, when there is one. */
  vp9Codec: string | null;
  /** Which audio the MP4 muxer takes here: AAC when the browser has it, Opus otherwise. */
  mp4Audio: "aac" | "opus" | null;
  /** One sentence the panel shows next to the format list. */
  reason: string;
}

function videoConfig(codec: string, width: number, height: number, fps: number): VideoEncoderConfig {
  const config: VideoEncoderConfig = {
    codec,
    width,
    height,
    bitrate: VIDEO_BITRATE,
    framerate: fps,
    latencyMode: "realtime",
  };
  if (codec.startsWith("avc1")) config.avc = { format: "avc" };
  return config;
}

async function firstSupportedVideo(
  codecs: readonly string[],
  width: number,
  height: number,
  fps: number,
): Promise<string | null> {
  if (typeof VideoEncoder === "undefined") return null;
  for (const codec of codecs) {
    try {
      const support = await VideoEncoder.isConfigSupported(videoConfig(codec, width, height, fps));
      if (support.supported) return codec;
    } catch {
      // A codec string this build does not know is simply not offered.
    }
  }
  return null;
}

async function audioSupported(codec: string): Promise<boolean> {
  if (typeof AudioEncoder === "undefined") return false;
  try {
    const support = await AudioEncoder.isConfigSupported({
      codec,
      sampleRate: 48_000,
      numberOfChannels: 2,
      bitrate: 128_000,
    });
    return support.supported === true;
  } catch {
    return false;
  }
}

/** The sentence the panel shows, separated from the probe so it can be tested. */
export function videoSupportReason(
  hasSound: boolean,
  h264: string | null,
  aac: boolean,
  vp9: string | null,
  opus: boolean,
): string {
  const mp4 = h264 !== null && (!hasSound || aac || opus);
  const webm = vp9 !== null && (!hasSound || opus);
  const mp4Sound = hasSound ? (aac ? "AAC" : opus ? "Opus" : null) : null;
  const webmSound = hasSound ? (opus ? "Opus" : null) : null;
  const parts: string[] = [];
  if (mp4) {
    parts.push(`MP4: H.264${mp4Sound ? ` with ${mp4Sound} sound` : ""}.`);
  } else if (h264 === null) {
    parts.push("MP4 needs an H.264 encoder, and this browser has none.");
  } else {
    parts.push("MP4 needs an AAC or Opus encoder for the film's sound, and this browser has neither.");
  }
  if (webm) {
    parts.push(`WebM: VP9 with an alpha plane${webmSound ? ` and ${webmSound} sound` : ""}.`);
  } else if (vp9 === null) {
    parts.push("WebM needs a VP9 encoder, and this browser has none.");
  } else {
    parts.push("WebM needs an Opus encoder for the film's sound, and this browser has none.");
  }
  if (!hasSound && h264 !== null && vp9 !== null) {
    parts.push("This film has no sound yet.");
  }
  if (hasSound && !aac && opus && h264 !== null) {
    parts.push("This browser has no AAC encoder, so the MP4 carries Opus.");
  }
  return parts.join(" ");
}

/**
 * Ask the browser what it can encode for a film of this size and sound.
 *
 * `hasSound` matters because a silent MP4 needs only H.264; a film with sound also needs AAC or
 * Opus. The size matters because a codec level that cannot hold 1080p must not be offered there.
 */
export async function probeVideoSupport(
  width: number,
  height: number,
  fps: number,
  hasSound: boolean,
): Promise<VideoSupport> {
  if (typeof VideoEncoder === "undefined" || typeof AudioEncoder === "undefined") {
    return {
      mp4: false,
      webm: false,
      mp4Codec: null,
      vp9Codec: null,
      mp4Audio: null,
      reason:
        "This browser has no WebCodecs encoders, so the film cannot be written as video here.",
    };
  }
  const [h264, vp9] = await Promise.all([
    firstSupportedVideo(H264_CODECS, width, height, fps),
    firstSupportedVideo(VP9_CODECS, width, height, fps),
  ]);
  const [aac, opus] = await Promise.all([
    hasSound ? audioSupported("mp4a.40.2") : Promise.resolve(false),
    hasSound ? audioSupported("opus") : Promise.resolve(false),
  ]);
  return {
    mp4: h264 !== null && (!hasSound || aac || opus),
    webm: vp9 !== null && (!hasSound || opus),
    mp4Codec: h264,
    vp9Codec: vp9,
    mp4Audio: !hasSound ? null : aac ? "aac" : opus ? "opus" : null,
    reason: videoSupportReason(hasSound, h264, aac, vp9, opus),
  };
}
