/**
 * The browser's audio side of the studio.
 *
 * The engine mixes the scene; this module hands the chunks to Web Audio on a schedule, keeps the
 * picture on the audio clock, and captures a microphone take. The engine owns every sample and
 * every document change; nothing here invents a mix.
 *
 * No microphone opens unless `startTake` is called from a Record press: the browser's permission
 * prompt and the engine's user-gesture token are both inside that call.
 */

import type { Engine } from "./engine";
import type { RecordingResult } from "./model";

let context: AudioContext | null = null;
let sources: AudioBufferSourceNode[] = [];
let timer: number | null = null;
let nextStart = 0;
let audioOrigin = 0;
let audioActive = false;
let playbackScene = 0;
let playbackLoop = false;

function ensureContext(): AudioContext | null {
  if (!context) {
    try {
      context = new AudioContext();
    } catch {
      return null;
    }
  }
  return context;
}

/** Rebuild the scene's chunked playback and start feeding Web Audio. */
export function startSound(
  engine: Engine,
  scene: number,
  sampleRate: number,
  loop: boolean,
): void {
  stopSound();
  const audio = ensureContext();
  if (!audio) return;
  void audio.resume().catch(() => undefined);
  try {
    engine.startPlayback(scene, Math.round(audio.sampleRate || sampleRate));
  } catch {
    return;
  }
  playbackScene = scene;
  playbackLoop = loop;
  audioOrigin = audio.currentTime + 0.08;
  nextStart = audioOrigin;
  audioActive = true;
  schedule(engine);
}

function schedule(engine: Engine): void {
  const audio = context;
  if (!audio || !audioActive) return;
  try {
    let restarted = 0;
    while (nextStart < audio.currentTime + 0.4) {
      const chunk = engine.playbackChunk(4096);
      if (!chunk) {
        if (playbackLoop && restarted < 1) {
          engine.startPlayback(playbackScene, Math.round(audio.sampleRate));
          restarted += 1;
          continue;
        }
        break;
      }
      const channels = Math.max(1, chunk.channels);
      const frames = Math.floor(chunk.data.length / channels);
      if (frames <= 0) break;
      const buffer = audio.createBuffer(channels, frames, chunk.sampleRate);
      for (let channel = 0; channel < channels; channel += 1) {
        const target = buffer.getChannelData(channel);
        for (let index = 0; index < frames; index += 1) {
          target[index] = chunk.data[index * channels + channel] ?? 0;
        }
      }
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.connect(audio.destination);
      source.start(nextStart);
      sources.push(source);
      source.onended = () => {
        sources = sources.filter((item) => item !== source);
      };
      nextStart += frames / chunk.sampleRate;
    }
  } catch {
    audioActive = false;
    return;
  }
  if (audioActive) timer = window.setTimeout(() => schedule(engine), 80);
}

/** Stop every scheduled chunk; the picture can keep its own clock if the sound failed. */
export function stopSound(): void {
  if (timer !== null) {
    window.clearTimeout(timer);
    timer = null;
  }
  for (const source of sources) {
    try {
      source.stop();
    } catch {
      // already ended
    }
    try {
      source.disconnect();
    } catch {
      // already disconnected
    }
  }
  sources = [];
  audioActive = false;
}

/** Seconds of audio played since the sound started, or null when the sound is not running. */
export function playbackSeconds(): number | null {
  if (!audioActive || !context) return null;
  return Math.max(0, context.currentTime - audioOrigin);
}

let take: {
  audio: AudioContext;
  stream: MediaStream;
  processor: ScriptProcessorNode;
  source: MediaStreamAudioSourceNode;
  sink: GainNode;
} | null = null;

/** Open the microphone and start a take. Call only from the Record press handler. */
export async function startTake(
  engine: Engine,
  scene: number,
  startFrame: number,
  sampleRate: number,
  maxSeconds: number,
): Promise<boolean> {
  if (take) return false;
  const audio = new AudioContext({ sampleRate });
  await audio.resume();
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    void audio.close();
    throw error;
  }
  try {
    engine.startRecording(scene, startFrame, Math.round(audio.sampleRate), 1, maxSeconds);
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    void audio.close();
    throw error;
  }
  const source = audio.createMediaStreamSource(stream);
  const processor = audio.createScriptProcessor(4096, 1, 1);
  const sink = audio.createGain();
  sink.gain.value = 0;
  processor.onaudioprocess = (event) => {
    if (!take) return;
    try {
      engine.pushRecording(new Float32Array(event.inputBuffer.getChannelData(0)));
    } catch {
      // the engine's take cap was reached
    }
  };
  source.connect(processor);
  processor.connect(sink);
  sink.connect(audio.destination);
  take = { audio, stream, processor, source, sink };
  return true;
}

export function takeActive(): boolean {
  return take !== null;
}

/** Stop the capture and let the engine place the take as one undo step. */
export function stopTake(engine: Engine): RecordingResult | null {
  if (!take) return null;
  const current = take;
  take = null;
  try {
    current.processor.disconnect();
    current.source.disconnect();
    current.sink.disconnect();
  } catch {
    // already disconnected
  }
  current.stream.getTracks().forEach((track) => track.stop());
  void current.audio.close();
  try {
    return engine.finishRecording();
  } catch {
    return null;
  }
}
