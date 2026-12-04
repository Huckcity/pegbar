/**
 * A section that folds away under its heading. A folded section stays mounted and hidden, so
 * what was typed in it survives; `data-reveal-by` names the heading button that opens it, which
 * is how the journeys reach a control inside one.
 */

import { useEffect, useState, type ReactNode } from "react";

export function Fold({
  id,
  title,
  note,
  startOpen = false,
  openWhen = false,
  children,
}: {
  id: string;
  title: string;
  /** A few words beside the title, shown while the section is folded. */
  note?: string;
  startOpen?: boolean;
  /** Open the section when this becomes true, for example when it gains something to show. */
  openWhen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(startOpen || openWhen);
  useEffect(() => {
    if (openWhen) setOpen(true);
  }, [openWhen]);
  return (
    <div className="fold">
      <button
        type="button"
        className="fold__toggle"
        data-testid={`fold-${id}`}
        aria-expanded={open}
        aria-controls={`fold-body-${id}`}
        onClick={() => setOpen((was) => !was)}
      >
        <span className="fold__mark" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
        <span className="fold__title">{title}</span>
        {note && !open ? <span className="fold__note">{note}</span> : null}
      </button>
      <div id={`fold-body-${id}`} className="fold__body" hidden={!open} data-reveal-by={`fold-${id}`}>
        {children}
      </div>
    </div>
  );
}
