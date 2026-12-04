/**
 * Writing the film as a video file, on the export worker.
 *
 * The engine renders the frames and mixes the sound; the page has no video muxer of its own, so
 * the encoded chunks go into the engine's `WasmMp4Muxer` or `WasmWebmMuxer`. MP4 is H.264 with
 * AAC when the browser has an AAC encoder and Opus when it does not; WebM is VP9, with the
 * opacity in a second VP9 stream and Opus for the mix. Everything is asynchronous and lives on
 * the worker, so the light table stays live and Cancel can terminate the worker mid-frame.
 *
 * The free tier's height limit is checked here because this path does not call the engine's own
 * export. A reference plane is never rendered: `reference` is false in every frame's options.
 */

import { WasmMp4Muxer, WasmWebmMuxer } from "../static/wasm/pegbar_wasm.js";
import type {
  AudioChunk,
  Color,
  Entitlements,
  ExportReport,
  Film,
  RenderOpts,
} from "./model";
import { probeVideoSupport } from "./video-support";
import { unpremultiply } from "./video";

/** The MP4 muxer once the boundary carries Opus as well as AAC. */
type Mp4Muxer = WasmMp4Muxer & {
  setOpusAudio?: (
    sampleRate: number,
    channels: number,
    head: Uint8Array | number[],
    packets: Uint8Array | number[],
    packetLengths: Uint32Array | number[],
    packetMs: number,
  ) => void;
};

export interface VideoExportOptions {
  format: "mp4" | "webm";
  width: number;
  height: number;
  fps: { num: number; den: number };
  transparent: boolean;
  /** The colour behind the film where a scene sets none; null is white. */
  background: Color | null;
  sound: boolean;
  scenes: number[] | null;
  range: [number, number] | null;
  bitrateKbps: number;
}

export interface VideoProgress {
  done: number;
  total: number;
  phase: "frames" | "sound";
}

/** The part of the wasm session this module drives. */
export interface VideoSession {
  film(): Film;
  entitlements(): Entitlements;
  /**
   * A frame as an export writes it, so a free-tier film carries the same mark in a video as it
   * does in every other format.
   */
  renderFrameForExport(scene: number, frame: number, opts: RenderOpts): Uint8Array;
  mixScene(scene: number, sampleRate: number): AudioChunk;
}

interface FrameRef {
  scene: number;
  frame: number;
  index: number;
}

const WHITE: Color = { r: 255, g: 255, b: 255, a: 255 };
const AUDIO_RATE = 48_000;
/** How many encoded frames may wait in an encoder before the loop lets it drain. */
const ENCODE_QUEUE = 6;

function typedError(kind: string, message: string): Error & { kind: string } {
  return Object.assign(new Error(message), { kind });
}

function frameList(film: Film, opts: VideoExportOptions): FrameRef[] {
  const frames: FrameRef[] = [];
  let global = 0;
  for (const scene of film.scenes) {
    const wanted = opts.scenes === null || opts.scenes.includes(scene.id);
    for (let frame = 0; frame < scene.length; frame += 1, global += 1) {
      if (!wanted) continue;
      if (opts.range !== null && (global < opts.range[0] || global > opts.range[1])) continue;
      frames.push({ scene: scene.id, frame, index: frames.length });
    }
  }
  return frames;
}

function renderOptions(film: Film, ref: FrameRef, opts: VideoExportOptions): RenderOpts {
  const scene = film.scenes.find((candidate) => candidate.id === ref.scene);
  const transparent = opts.format === "webm" && opts.transparent;
  return {
    width: opts.width,
    height: opts.height,
    background: transparent ? null : (scene?.background ?? opts.background ?? WHITE),
    paper: false,
    onion: null,
    channels: { pencil: true, ink: true, paint: true },
    reference: false,
    guides: false,
    pegbar: false,
    onlyPlane: null,
  };
}

function hasSound(film: Film): boolean {
  return film.sound.tracks.some((track) => track.clips.length > 0);
}

function mixFilm(
  session: VideoSession,
  film: Film,
  opts: VideoExportOptions,
): { sampleRate: number; channels: number; data: Float32Array } | null {
  if (!opts.sound || !hasSound(film)) return null;
  const wanted = opts.scenes;
  const chunks: Float32Array[] = [];
  let channels = 2;
  let sampleRate = AUDIO_RATE;
  let total = 0;
  for (const scene of film.scenes) {
    if (wanted !== null && !wanted.includes(scene.id)) continue;
    const mixed = session.mixScene(scene.id, AUDIO_RATE);
    if (!mixed || !mixed.data || mixed.data.length === 0) continue;
    channels = mixed.channels || channels;
    sampleRate = mixed.sampleRate || sampleRate;
    // The wasm returns a view on its own memory; copy before the next mix call can move it.
    const copy = new Float32Array(mixed.data.length);
    copy.set(mixed.data);
    chunks.push(copy);
    total += copy.length;
  }
  if (total === 0) return null;
  const data = new Float32Array(total);
  let at = 0;
  for (const chunk of chunks) {
    data.set(chunk, at);
    at += chunk.length;
  }
  return { sampleRate, channels, data };
}

function copyChunk(chunk: EncodedVideoChunk | EncodedAudioChunk): Uint8Array {
  const data = new Uint8Array(chunk.byteLength);
  chunk.copyTo(data);
  return data;
}

/** The muxers take the audio packets end to end with a length for each one. */
function flattenPackets(packets: Uint8Array[]): Uint8Array {
  const total = packets.reduce((sum, packet) => sum + packet.length, 0);
  const flat = new Uint8Array(total);
  let at = 0;
  for (const packet of packets) {
    flat.set(packet, at);
    at += packet.length;
  }
  return flat;
}

function bytesOf(source: AllowSharedBufferSource): Uint8Array {
  if (ArrayBuffer.isView(source)) {
    return new Uint8Array(source.buffer, source.byteOffset, source.byteLength).slice();
  }
  return new Uint8Array(source).slice();
}

/** The AAC AudioSpecificConfig, for the rare encoder that does not report one. */
function aacDescription(sampleRate: number, channels: number): Uint8Array {
  const rates = [
    96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
  ];
  const index = Math.max(0, rates.indexOf(sampleRate));
  const value = (2 << 11) | (index << 7) | (Math.min(7, channels) << 3);
  return Uint8Array.of((value >> 8) & 0xff, value & 0xff);
}

/** The OpusHead identification header, for an Opus stream with no reported description. */
function opusHead(channels: number, sampleRate: number): Uint8Array {
  const out = new Uint8Array(19);
  out.set(new TextEncoder().encode("OpusHead"), 0);
  out[8] = 1;
  out[9] = channels;
  out[10] = 0x00; // 3840 samples of pre-skip, little-endian.
  out[11] = 0x0f;
  const view = new DataView(out.buffer);
  view.setUint32(12, sampleRate, true);
  return out;
}

interface AudioPacket {
  data: Uint8Array;
  duration: number;
}

interface EncodedAudio {
  packets: Uint8Array[];
  description: Uint8Array | null;
  sampleRate: number;
  channels: number;
  /** AAC samples per packet, or Opus milliseconds per packet. */
  delta: number;
}

async function encodeAudio(
  mix: { sampleRate: number; channels: number; data: Float32Array },
  codec: "aac" | "opus",
  progress: (state: VideoProgress) => void,
  totalFrames: number,
): Promise<EncodedAudio> {
  const codecString = codec === "aac" ? "mp4a.40.2" : "opus";
  let fatal: Error | null = null;
  const encoded: AudioPacket[] = [];
  let description: Uint8Array | null = null;
  const encoder = new AudioEncoder({
    output(chunk, meta) {
      encoded.push({ data: copyChunk(chunk), duration: chunk.duration ?? 0 });
      const reported = meta?.decoderConfig?.description;
      if (!description && reported) description = bytesOf(reported);
    },
    error(thrown) {
      fatal = thrown instanceof Error ? thrown : new Error(String(thrown));
    },
  });
  const config: AudioEncoderConfig = {
    codec: codecString,
    sampleRate: mix.sampleRate,
    numberOfChannels: mix.channels,
    bitrate: codec === "aac" ? 192_000 : 128_000,
  };
  if (codec === "aac") {
    // Raw AAC frames for the MP4 muxer, not an ADTS stream.
    (config as AudioEncoderConfig & { aac?: { format: "aac" } }).aac = { format: "aac" };
  }
  encoder.configure(config);
  const framesPerSecond = mix.sampleRate;
  const totalFramesInMix = mix.data.length / mix.channels;
  progress({ done: totalFrames, total: totalFrames, phase: "sound" });
  for (let start = 0; start < totalFramesInMix; start += framesPerSecond) {
    const frames = Math.min(framesPerSecond, totalFramesInMix - start);
    // Copy out of the wasm view before handing the samples to the encoder.
    const slice = new Float32Array(frames * mix.channels);
    slice.set(
      mix.data.subarray(start * mix.channels, (start + frames) * mix.channels),
    );
    const audio = new AudioData({
      format: "f32",
      sampleRate: mix.sampleRate,
      numberOfChannels: mix.channels,
      numberOfFrames: frames,
      timestamp: Math.round((start / mix.sampleRate) * 1_000_000),
      data: slice,
    });
    encoder.encode(audio);
    audio.close();
    while (encoder.encodeQueueSize > ENCODE_QUEUE) {
      await new Promise<void>((resolve) => setTimeout(resolve, 1));
      if (fatal) break;
    }
    if (fatal) break;
  }
  await encoder.flush();
  encoder.close();
  if (fatal) throw fatal;
  if (encoded.length === 0) throw new Error("The browser's audio encoder wrote no packets.");
  const first = encoded[0]!;
  const sampleRate = mix.sampleRate;
  const delta =
    codec === "aac"
      ? Math.max(1, Math.round((first.duration * sampleRate) / 1_000_000) || 1024)
      : Math.max(1, Math.round(first.duration / 1_000) || 20);
  const packets = encoded.map((packet) => packet.data);
  return {
    packets,
    description:
      description ??
      (codec === "aac"
        ? aacDescription(sampleRate, mix.channels)
        : opusHead(mix.channels, sampleRate)),
    sampleRate,
    channels: mix.channels,
    delta,
  };
}

function drain(encoders: VideoEncoder[]): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (encoders.every((encoder) => encoder.encodeQueueSize <= ENCODE_QUEUE)) resolve();
      else setTimeout(check, 1);
    };
    check();
  });
}

/**
 * Export the film as an MP4 or WebM.
 *
 * The worker's session has the doc, rasters and mix; this function never touches the page.
 */
export async function exportVideo(
  session: VideoSession,
  opts: VideoExportOptions,
  progress: (state: VideoProgress) => void,
): Promise<{ bytes: Uint8Array; report: ExportReport }> {
  const entitlements = session.entitlements();
  if (opts.height > entitlements.maxExportHeight) {
    throw typedError(
      "licence",
      `Free exports are limited to ${entitlements.maxExportHeight} lines; this one is ${opts.height}`,
    );
  }
  const film = session.film();
  const frames = frameList(film, opts);
  if (frames.length === 0) throw new Error("This film has no frames to export.");
  const sound = mixFilm(session, film, opts);
  const support = await probeVideoSupport(
    opts.width,
    opts.height,
    opts.fps.num / Math.max(1, opts.fps.den),
    sound !== null,
  );
  const codec = opts.format === "mp4" ? support.mp4Codec : support.vp9Codec;
  if (!codec || (opts.format === "mp4" && !support.mp4) || (opts.format === "webm" && !support.webm)) {
    throw typedError("unsupported", support.reason);
  }
  const transparent = opts.format === "webm" && opts.transparent;
  const frameDuration = (1_000_000 * opts.fps.den) / Math.max(1, opts.fps.num);
  const fps = opts.fps.num / Math.max(1, opts.fps.den);
  const keyEvery = Math.max(1, Math.round(fps * 2));
  const bitrate = Math.max(100_000, Math.round((opts.bitrateKbps || 6000) * 1000));
  const progressEvery = Math.max(1, Math.floor(frames.length / 100));

  let fatal: Error | null = null;
  const remember = (thrown: unknown) => {
    if (!fatal) fatal = thrown instanceof Error ? thrown : new Error(String(thrown));
  };

  let muxed = 0;
  const step = () => {
    muxed += 1;
    if (muxed % progressEvery === 0 || muxed === frames.length) {
      progress({ done: muxed, total: frames.length, phase: "frames" });
    }
  };

  const colourCanvas = new OffscreenCanvas(opts.width, opts.height);
  const colourContext = colourCanvas.getContext("2d");
  const alphaCanvas = transparent ? new OffscreenCanvas(opts.width, opts.height) : null;
  const alphaContext = alphaCanvas?.getContext("2d") ?? null;
  if (!colourContext || (transparent && !alphaContext)) {
    throw new Error("The browser could not make a canvas at the export size.");
  }

  let bytes: Uint8Array;
  let audioLabel: string | null = null;
  if (opts.format === "mp4") {
    let muxer: Mp4Muxer | null = null;
    const encoder = new VideoEncoder({
      output(chunk, meta) {
        try {
          const data = copyChunk(chunk);
          if (!muxer) {
            const reported = meta?.decoderConfig?.description;
            if (!reported) {
              throw new Error("The browser's H.264 encoder gave no decoder configuration.");
            }
            muxer = WasmMp4Muxer.h264(
              opts.width,
              opts.height,
              opts.fps.num,
              Math.max(1, opts.fps.den),
              bytesOf(reported),
            );
          }
          muxer.addFrame(data, chunk.type === "key");
          step();
        } catch (thrown) {
          remember(thrown);
        }
      },
      error: remember,
    });
    encoder.configure({
      codec,
      width: opts.width,
      height: opts.height,
      bitrate,
      framerate: fps,
      latencyMode: "realtime",
      avc: { format: "avc" },
    });
    try {
      for (const ref of frames) {
        if (fatal) break;
        const rendered = session.renderFrameForExport(
          ref.scene,
          ref.frame,
          renderOptions(film, ref, opts),
        );
        if (rendered.length !== opts.width * opts.height * 4) {
          throw new Error(`Frame ${ref.index} rendered ${rendered.length} bytes, not a picture.`);
        }
        colourContext.putImageData(
          new ImageData(new Uint8ClampedArray(rendered), opts.width, opts.height),
          0,
          0,
        );
        const frame = new VideoFrame(colourCanvas, {
          timestamp: Math.round(ref.index * frameDuration),
          duration: Math.round(frameDuration),
        });
        encoder.encode(frame, { keyFrame: ref.index % keyEvery === 0 });
        frame.close();
        await drain([encoder]);
      }
      await encoder.flush();
    } finally {
      encoder.close();
    }
    if (fatal) throw fatal;
    if (!muxer) throw new Error("The browser's H.264 encoder wrote no frames.");
    if (muxed !== frames.length) {
      throw new Error(`The encoder wrote ${muxed} of ${frames.length} frames.`);
    }
    const current = muxer as Mp4Muxer;
    if (sound) {
      const audioCodec = support.mp4Audio ?? "opus";
      const audio = await encodeAudio(sound, audioCodec, progress, frames.length);
      const packets = flattenPackets(audio.packets);
      const lengths = Uint32Array.from(audio.packets.map((packet) => packet.length));
      if (audioCodec === "aac") {
        current.setAudio(
          audio.sampleRate,
          audio.channels,
          audio.description ?? aacDescription(audio.sampleRate, audio.channels),
          packets,
          lengths,
          audio.delta,
        );
        audioLabel = "AAC";
      } else {
        if (typeof current.setOpusAudio !== "function") {
          throw new Error(
            "This build's MP4 muxer cannot carry Opus audio; rebuild the WebAssembly engine.",
          );
        }
        current.setOpusAudio(
          audio.sampleRate,
          audio.channels,
          audio.description ?? opusHead(audio.channels, audio.sampleRate),
          packets,
          lengths,
          audio.delta,
        );
        audioLabel = "Opus";
      }
    }
    bytes = current.finish();
  } else {
    const muxer = new WasmWebmMuxer(opts.width, opts.height, opts.fps.num, Math.max(1, opts.fps.den));
    const colours = new Map<number, { data: Uint8Array; key: boolean }>();
    const alphas = new Map<number, Uint8Array>();
    const addPair = (index: number) => {
      const colour = colours.get(index);
      const alpha = alphas.get(index);
      if (!colour || !alpha) return;
      try {
        muxer.addFrameWithAlpha(colour.data, alpha, colour.key);
        colours.delete(index);
        alphas.delete(index);
        step();
      } catch (thrown) {
        remember(thrown);
      }
    };
    const colourEncoder = new VideoEncoder({
      output(chunk) {
        try {
          const data = copyChunk(chunk);
          if (!transparent) {
            muxer.addFrame(data, chunk.type === "key");
            step();
            return;
          }
          const index = Math.round(chunk.timestamp / frameDuration);
          colours.set(index, { data, key: chunk.type === "key" });
          addPair(index);
        } catch (thrown) {
          remember(thrown);
        }
      },
      error: remember,
    });
    const alphaEncoder = transparent
      ? new VideoEncoder({
          output(chunk) {
            try {
              const index = Math.round(chunk.timestamp / frameDuration);
              alphas.set(index, copyChunk(chunk));
              addPair(index);
            } catch (thrown) {
              remember(thrown);
            }
          },
          error: remember,
        })
      : null;
    const colourConfig: VideoEncoderConfig = {
      codec,
      width: opts.width,
      height: opts.height,
      bitrate,
      framerate: fps,
      latencyMode: "realtime",
      alpha: "discard",
    };
    colourEncoder.configure(colourConfig);
    alphaEncoder?.configure({
      ...colourConfig,
      bitrate: Math.max(50_000, Math.round(bitrate / 4)),
    });
    try {
      for (const ref of frames) {
        if (fatal) break;
        const rendered = session.renderFrameForExport(
          ref.scene,
          ref.frame,
          renderOptions(film, ref, opts),
        );
        if (rendered.length !== opts.width * opts.height * 4) {
          throw new Error(`Frame ${ref.index} rendered ${rendered.length} bytes, not a picture.`);
        }
        const timestamp = Math.round(ref.index * frameDuration);
        const duration = Math.round(frameDuration);
        if (transparent) {
          const straight = unpremultiply(rendered);
          for (let at = 3; at < straight.length; at += 4) straight[at] = 255;
          colourContext.putImageData(new ImageData(straight, opts.width, opts.height), 0, 0);
        } else {
          colourContext.putImageData(
            new ImageData(new Uint8ClampedArray(rendered), opts.width, opts.height),
            0,
            0,
          );
        }
        const colour = new VideoFrame(colourCanvas, { timestamp, duration });
        colourEncoder.encode(colour, { keyFrame: ref.index % keyEvery === 0 });
        colour.close();
        if (alphaEncoder && alphaContext) {
          const alpha = new Uint8ClampedArray(new ArrayBuffer(rendered.length));
          for (let at = 0; at < rendered.length; at += 4) {
            const value = rendered[at + 3]!;
            alpha[at] = value;
            alpha[at + 1] = value;
            alpha[at + 2] = value;
            alpha[at + 3] = 255;
          }
          alphaContext.putImageData(new ImageData(alpha, opts.width, opts.height), 0, 0);
          const plane = new VideoFrame(alphaCanvas!, { timestamp, duration });
          alphaEncoder.encode(plane, { keyFrame: ref.index % keyEvery === 0 });
          plane.close();
        }
        await drain(alphaEncoder ? [colourEncoder, alphaEncoder] : [colourEncoder]);
      }
      await colourEncoder.flush();
      await alphaEncoder?.flush();
    } finally {
      colourEncoder.close();
      alphaEncoder?.close();
    }
    if (fatal) throw fatal;
    if (muxed !== frames.length) {
      throw new Error(`The encoder wrote ${muxed} of ${frames.length} frames.`);
    }
    if (sound) {
      const audio = await encodeAudio(sound, "opus", progress, frames.length);
      muxer.setAudio(
        audio.sampleRate,
        audio.channels,
        audio.description ?? opusHead(audio.channels, audio.sampleRate),
        flattenPackets(audio.packets),
        Uint32Array.from(audio.packets.map((packet) => packet.length)),
        audio.delta,
      );
      audioLabel = "Opus";
    }
    bytes = muxer.finish();
  }

  const notes = [
    `${opts.format === "mp4" ? "H.264" : "VP9"} at ${opts.width}×${opts.height}, ${frames.length} frames`,
    sound
      ? `${audioLabel ?? "Opus"} ${sound.channels === 1 ? "mono" : "stereo"} at ${sound.sampleRate} Hz`
      : "no sound",
  ];
  if (transparent) notes.push("an alpha plane in the VP9 stream");
  return {
    bytes,
    report: {
      format: opts.format,
      frames: frames.length,
      bytes: bytes.length,
      atlasJson: null,
      notes,
    },
  };
}
