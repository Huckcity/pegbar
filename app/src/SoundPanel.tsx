/**
 * The Sound panel: the film's tracks, their clips against the frames, the waveform the engine
 * measured, the microphone take, and the mix's levels.
 *
 * The waveform is drawn from `engine.peaks`; the clips are placed at whole frames, so the sound
 * and the exposure sheet agree. Recording is a press of Record: the take is placed on the scratch
 * track by the engine when it stops.
 */

import { memo, useEffect, useRef, useState } from "react";
import {
  addSoundClip,
  addSoundTrack,
  checkSoundLevels,
  getState,
  importFile,
  removeSoundClip,
  removeSoundTrack,
  setSoundTrack,
  soundPeaks,
  toggleRecording,
  useStoreSelector,
} from "./store";
import type { MixLevels, SoundClip, SoundTrack } from "./model";

function bytesOf(file: File): Promise<Uint8Array> {
  return file.arrayBuffer().then((buffer) => new Uint8Array(buffer));
}

function drawWaveform(canvas: HTMLCanvasElement, peaks: Float32Array | null): void {
  const context = canvas.getContext("2d");
  if (!context) return;
  const width = canvas.width;
  const height = canvas.height;
  context.clearRect(0, 0, width, height);
  context.fillStyle = "#211d17";
  context.fillRect(0, 0, width, height);
  context.strokeStyle = "#3b3429";
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(0, height / 2 + 0.5);
  context.lineTo(width, height / 2 + 0.5);
  context.stroke();
  if (!peaks || peaks.length === 0) return;
  const bars = Math.min(peaks.length, width);
  const step = width / bars;
  context.fillStyle = "#e2643f";
  for (let index = 0; index < bars; index += 1) {
    const value = Math.max(-1, Math.min(1, peaks[index] ?? 0));
    const magnitude = Math.abs(value);
    const barHeight = Math.max(1, magnitude * (height - 4));
    context.fillRect(
      Math.round(index * step),
      value >= 0 ? (height - barHeight) / 2 : height / 2,
      Math.max(1, Math.floor(step)),
      barHeight / 2,
    );
    if (value < 0) {
      context.fillRect(
        Math.round(index * step),
        height / 2,
        Math.max(1, Math.floor(step)),
        barHeight / 2,
      );
    }
  }
}

function TrackName({ track }: { track: SoundTrack }) {
  const [draft, setDraft] = useState(track.name);
  useEffect(() => setDraft(track.name), [track.name]);
  return (
    <input
      className="sound__name"
      type="text"
      value={draft}
      aria-label="Track name"
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        const name = draft.trim();
        if (name.length > 0 && name !== track.name) setSoundTrack(track.id, { name });
        else setDraft(track.name);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          setDraft(track.name);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

export const SoundPanel = memo(function SoundPanel() {
  const film = useStoreSelector((s) => s.film);
  const recording = useStoreSelector((s) => s.recording);
  const [selected, setSelected] = useState<number | null>(null);
  const [levels, setLevels] = useState<MixLevels | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const wasRecording = useRef(false);

  const tracks = film?.sound.tracks ?? [];
  const current = tracks.find((track) => track.id === selected) ?? tracks[0] ?? null;
  const clip: SoundClip | null = current?.clips[0] ?? null;

  useEffect(() => {
    if (wasRecording.current && !recording && tracks.length > 0) {
      setSelected(tracks[tracks.length - 1]!.id);
    }
    wasRecording.current = recording;
  }, [recording, tracks]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    drawWaveform(element, clip ? soundPeaks(clip.sound, 240) : null);
  }, [film, current?.id, clip?.sound, clip?.startFrame, clip?.lenS]);

  if (!film) {
    return <section className="panel sound-panel" data-testid="sound-panel" aria-busy="true" />;
  }

  const importSound = async (file: File) => {
    // A sound bed belongs at the start of the scene, not at the playhead.
    importFile(await bytesOf(file), "auto", file.name, 0);
    const after = getState().film?.sound.tracks ?? [];
    const newest = after[after.length - 1];
    if (newest) setSelected(newest.id);
  };

  return (
    <section className="panel sound-panel" data-testid="sound-panel" aria-labelledby="sound-title">
      <header className="panel__head">
        <h2 id="sound-title">Sound</h2>
        <span className="panel__hint">{tracks.length} {tracks.length === 1 ? "track" : "tracks"}</span>
      </header>

      <div className="tools__row sound__actions">
        <button
          type="button"
          className="button"
          data-testid="track-add"
          onClick={() => {
            const id = addSoundTrack(`Track ${tracks.length + 1}`);
            if (id !== null) setSelected(id);
          }}
        >
          Add track
        </button>
        <button
          type="button"
          className="button"
          data-testid="track-remove"
          disabled={!current}
          aria-label="Remove the selected sound track"
          onClick={() => {
            if (!current) return;
            removeSoundTrack(current.id);
            setSelected(null);
          }}
        >
          Remove
        </button>
        <button
          type="button"
          className="button"
          data-testid="clip-add"
          disabled={!current || !clip}
          aria-label="Add a clip of this sound at the current frame"
          onClick={() => {
            if (current && clip) addSoundClip(current.id, clip.sound, clip.lenS);
          }}
        >
          Add clip
        </button>
      </div>

      <div className="tools__row">
        <button
          type="button"
          className="button"
          onClick={() => files.current?.click()}
        >
          Import sound
        </button>
        <input
          ref={files}
          type="file"
          data-testid="sound-import"
          accept=".wav,.mp3,.ogg,audio/wav,audio/mpeg,audio/ogg"
          hidden
          onChange={async (event) => {
            const file = event.target.files?.[0];
            if (file) await importSound(file);
            event.target.value = "";
          }}
        />
        <button
          type="button"
          className={recording ? "button button--on" : "button"}
          data-testid="record"
          aria-pressed={recording}
          onClick={toggleRecording}
        >
          {recording ? "Stop recording" : "Record"}
        </button>
      </div>

      <div className="sound__tracks" role="group" aria-label="Sound tracks">
        {tracks.length === 0 ? (
          <p className="panel__empty">No sound tracks yet. Import a sound or add a track.</p>
        ) : (
          tracks.map((track) => (
            <button
              key={track.id}
              type="button"
              className={
                track.id === current?.id ? "sound__track sound__track--active" : "sound__track"
              }
              aria-pressed={track.id === current?.id}
              onClick={() => setSelected(track.id)}
            >
              <span className="sound__track-name">{track.name}</span>
              <span className="sound__track-meta">
                {track.clips.length} {track.clips.length === 1 ? "clip" : "clips"}
                {track.muted ? " · muted" : ""}
              </span>
            </button>
          ))
        )}
      </div>

      {current ? (
        <>
          <TrackName track={current} />
          <div className="sound__field">
            <label className="inline-field">
              <span>Gain</span>
              <input
                type="range"
                min={0}
                max={2}
                step={0.05}
                value={current.gain}
                aria-label="Track gain"
                onChange={(event) =>
                  setSoundTrack(current.id, { gain: Number(event.target.value) })
                }
              />
              <output>{Math.round(current.gain * 100)}%</output>
            </label>
            <label className="inline-field">
              <span>Pan</span>
              <input
                type="range"
                min={-1}
                max={1}
                step={0.05}
                value={current.pan}
                aria-label="Track pan"
                onChange={(event) =>
                  setSoundTrack(current.id, { pan: Number(event.target.value) })
                }
              />
              <output>
                {current.pan < -0.05 ? "L" : current.pan > 0.05 ? "R" : "centre"}
              </output>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={current.muted}
                aria-label="Mute this track"
                onChange={(event) =>
                  setSoundTrack(current.id, { muted: event.target.checked })
                }
              />
              <span>Mute</span>
            </label>
          </div>

          <canvas
            ref={canvas}
            className="sound__waveform"
            data-testid="waveform"
            width={240}
            height={36}
            aria-label={
              clip
                ? `Waveform of ${current.name}, clip at frame ${clip.startFrame + 1}`
                : `Waveform of ${current.name}, no clips`
            }
          />

          <div className="sound__clips" role="group" aria-label="Clips on this track">
            {current.clips.length === 0 ? (
              <p className="panel__empty">No clips on this track.</p>
            ) : (
              current.clips.map((item) => (
                <div className="sound__clip" key={item.id}>
                  <span className="sound__clip-frame">Frame {item.startFrame + 1}</span>
                  <span className="sound__clip-length">{item.lenS.toFixed(2)} s</span>
                  <button
                    type="button"
                    className="sound__remove"
                    aria-label={`Remove the clip at frame ${item.startFrame + 1}`}
                    onClick={() => removeSoundClip(current.id, item.id)}
                  >
                    ×
                  </button>
                </div>
              ))
            )}
          </div>
        </>
      ) : null}

      <div className="tools__row sound__levels">
        <button type="button" className="button" onClick={() => setLevels(checkSoundLevels())}>
          Check levels
        </button>
        <span className="sound__levels-value" data-testid="sound-levels" aria-live="polite">
          {levels
            ? `Peak ${levels.peak.toFixed(2)} · RMS ${levels.rms.toFixed(2)}`
            : "No levels measured"}
        </span>
      </div>
    </section>
  );
});
