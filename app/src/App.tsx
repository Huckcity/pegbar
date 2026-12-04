/**
 * The studio: the light table, the tools beside it and the film strip under it.
 */

import { useEffect } from "react";
import { LightTable } from "./LightTable";
import { SheetStrip } from "./SheetStrip";
import { Tools } from "./Tools";
import { getState, gotoFrame, init, redo, togglePlay, undo, useStore } from "./store";

declare global {
  interface Window {
    /** A read-only view of the application state, for automated journeys to assert on. */
    __pegbar?: { state: () => ReturnType<typeof getState> };
  }
}

export function App() {
  const state = useStore();

  useEffect(() => {
    window.__pegbar = { state: getState };
    void init();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
      if (event.key === " ") {
        event.preventDefault();
        togglePlay();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        gotoFrame(getState().frame + 1);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        gotoFrame(getState().frame - 1);
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="studio">
      <header className="studio__head">
        <h1>Pegbar</h1>
        <p className="studio__status" data-testid="status" role="status">
          {state.status}
        </p>
      </header>
      {state.error ? (
        <p className="studio__error" data-testid="error" role="alert">
          {state.error}
        </p>
      ) : null}
      <main className="studio__body">
        <Tools />
        <LightTable />
      </main>
      <SheetStrip />
    </div>
  );
}
