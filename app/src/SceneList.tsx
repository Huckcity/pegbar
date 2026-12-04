/**
 * The scene list: the cuts in the film, which one is on the light table, and how long each runs.
 *
 * A scene is a cut, so the list reads like a shot list: name, length, planes. Renaming happens
 * in place; adding and removing are one button each, and undo covers both.
 */

import { memo, useEffect, useState } from "react";
import { addScene, removeScene, renameScene, selectScene, useStoreSelector } from "./store";

function SceneName({ name, onRename }: { name: string; onRename: (name: string) => void }) {
  const [draft, setDraft] = useState(name);

  useEffect(() => {
    setDraft(name);
  }, [name]);

  const commit = () => {
    if (draft.trim().length > 0 && draft.trim() !== name) onRename(draft);
    else setDraft(name);
  };

  return (
    <input
      className="scene__name-input"
      type="text"
      value={draft}
      aria-label="Scene name"
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        }
        if (event.key === "Escape") {
          setDraft(name);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

export const SceneList = memo(function SceneList() {
  const film = useStoreSelector((s) => s.film);
  const sceneId = useStoreSelector((s) => s.scene);
  if (!film) return <div className="scenes" aria-label="Scenes" aria-busy="true" />;

  const current = film.scenes.find((scene) => scene.id === sceneId) ?? film.scenes[0]!;

  return (
    <div className="scenes" aria-label="Scenes">
      <div className="scenes__tabs" role="group" aria-label="Scenes in this film">
        {film.scenes.map((scene, index) => {
          const active = scene.id === current.id;
          return (
            <button
              key={scene.id}
              type="button"
              className={active ? "scene scene--active" : "scene"}
              aria-pressed={active}
              data-testid={`scene-${index}`}
              onClick={() => selectScene(scene.id)}
            >
              <span className="scene__name">{scene.name}</span>
              <span className="scene__detail">
                {scene.length} {scene.length === 1 ? "frame" : "frames"} · {scene.planes.length}{" "}
                {scene.planes.length === 1 ? "plane" : "planes"}
              </span>
            </button>
          );
        })}
        <button
          type="button"
          className="button scenes__add"
          data-testid="add-scene"
          aria-label="Add a scene after this one"
          onClick={addScene}
        >
          + Scene
        </button>
        <button
          type="button"
          className="button scenes__remove"
          disabled={film.scenes.length <= 1}
          aria-label={`Remove scene ${current.name}`}
          onClick={removeScene}
        >
          Remove scene
        </button>
      </div>
      <label className="scenes__rename">
        <span>Active scene</span>
        <select
          data-testid="active-scene"
          aria-label="Active scene"
          value={current.id}
          onChange={(event) => selectScene(Number(event.target.value))}
        >
          {film.scenes.map((scene, index) => (
            <option key={scene.id} value={scene.id}>
              Scene {index + 1}: {scene.name}
            </option>
          ))}
        </select>
      </label>
      <label className="scenes__rename">
        <span>This scene</span>
        <SceneName name={current.name} onRename={renameScene} />
      </label>
    </div>
  );
});
