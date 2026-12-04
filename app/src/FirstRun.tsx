/**
 * The first-run note. It is not a tour: three sentences and the keys that make the first minute
 * work. It goes away the moment a person draws, makes a sheet, or says they are ready.
 */

import { capFor } from "./shortcuts";
import { dismissFirstRun } from "./store";

export function FirstRun({ onShowKeys }: { onShowKeys: () => void }) {
  return (
    <section className="first-run" data-testid="first-run" aria-labelledby="first-run-title">
      <h2 id="first-run-title">One sheet is on the table.</h2>
      <ol className="first-run__steps">
        <li>
          Pick up the pencil with <kbd>{capFor("pencil")}</kbd> and draw a line on the paper. A
          mouse draws; a pen uses its pressure.
        </li>
        <li>
          Press <kbd>{capFor("newSheet")}</kbd> for the next sheet and draw the next pose. The
          light table shows the sheet before and after through the paper.
        </li>
        <li>
          Press <kbd>{capFor("hold")}</kbd> to hold a drawing for another frame, or{" "}
          <kbd>{capFor("play")}</kbd> to play the scene.
        </li>
      </ol>
      <div className="first-run__actions">
        <button type="button" className="button button--on" onClick={dismissFirstRun}>
          Start drawing
        </button>
        <button type="button" className="button" onClick={onShowKeys}>
          All the keys
        </button>
      </div>
    </section>
  );
}
