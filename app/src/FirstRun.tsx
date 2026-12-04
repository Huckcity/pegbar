/**
 * The first-run note. It is not a tour: one line above the paper with the four keys that make the
 * first minute work, and a way to start from a template instead of a blank sheet. It goes away
 * the moment a person draws, makes a sheet, or says they are ready.
 */

import { capFor } from "./shortcuts";
import { dismissFirstRun } from "./store";

export function FirstRun({
  onShowKeys,
  onOpenTemplates,
}: {
  onShowKeys: () => void;
  onOpenTemplates: () => void;
}) {
  return (
    <section className="first-run" data-testid="first-run" aria-labelledby="first-run-title">
      <h2 id="first-run-title">One sheet is on the table.</h2>
      <ol className="first-run__steps">
        <li>Draw on the paper with a mouse or a pen.</li>
        <li>
          <kbd>{capFor("newSheet")}</kbd> next sheet
        </li>
        <li>
          <kbd>{capFor("hold")}</kbd> hold a frame longer
        </li>
        <li>
          <kbd>{capFor("play")}</kbd> play
        </li>
      </ol>
      <div className="first-run__actions">
        <button type="button" className="button button--on" onClick={dismissFirstRun}>
          Start drawing
        </button>
        <button type="button" className="button" onClick={onOpenTemplates}>
          Start from a template
        </button>
        <button type="button" className="button" onClick={onShowKeys}>
          All the keys
        </button>
      </div>
    </section>
  );
}
