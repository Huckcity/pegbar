/**
 * Start a new film from one of the library's templates.
 *
 * A template is a `.pegbar` project, so opening one is exactly opening a file: it replaces the
 * film in the studio. That is why this is a dialog with a named confirmation rather than a
 * button that acts straight away — the film on the light table may have unsaved work on it.
 */

import { useEffect, useRef, useState } from "react";
import {
  libraryTemplates,
  readLibraryBytes,
  type LibraryTemplateEntry,
} from "./library";
import { openProject, saveProject } from "./store";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function TemplatesDialog({
  open,
  wanted = null,
  onClose,
}: {
  open: boolean;
  /** A template to have chosen when the dialog opens, from a link on the product site. */
  wanted?: string | null;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [templates, setTemplates] = useState<LibraryTemplateEntry[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    libraryTemplates()
      .then((list) => {
        if (cancelled) return;
        setTemplates(list);
        setSelected((current) => {
          if (wanted && list.some((entry) => entry.id === wanted)) return wanted;
          return current && list.some((entry) => entry.id === current)
            ? current
            : (list[0]?.id ?? null);
        });
      })
      .catch((failure: unknown) => {
        if (!cancelled) setError(`The templates could not be loaded: ${messageOf(failure)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [open, wanted]);

  const chosen = templates?.find((entry) => entry.id === selected) ?? null;

  return (
    <dialog
      ref={dialog}
      className="templates-dialog"
      aria-labelledby="templates-title"
      data-testid="templates-dialog"
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="templates-dialog__head">
        <h2 id="templates-title">New film from a template</h2>
        <button type="button" className="button button--small" onClick={onClose}>
          Close
        </button>
      </header>

      <p className="templates-dialog__note">
        A template opens as a new film on the light table. It replaces the film that is open now,
        so save that one first if you want to keep it. The template&apos;s guides — a peg bar,
        registration holes, arrows, a wordmark — sit on a reference plane: they show over the
        paper while you draw but never export, so draw on the other planes.
      </p>

      {error ? (
        <p className="field__error" role="alert">
          {error}
        </p>
      ) : null}

      {templates === null && !error ? (
        <p className="panel__empty">Reading the library…</p>
      ) : (
        <div className="templates-dialog__list">
          {(templates ?? []).map((template) => {
            const active = template.id === selected;
            return (
              <button
                key={template.id}
                type="button"
                className={active ? "template-card template-card--active" : "template-card"}
                aria-pressed={active}
                data-testid={`template-${template.id}`}
                onClick={() => setSelected(template.id)}
              >
                <span className="template-card__name">{template.name}</span>
                <span className="template-card__meta">
                  {template.frames} frames · {template.fps} fps · {template.width}×
                  {template.height}
                </span>
                {template.blurb ? (
                  <span className="template-card__blurb">{template.blurb}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}

      <footer className="templates-dialog__foot">
        <p className="templates-dialog__chosen">
          {chosen ? `Open “${chosen.name}” and replace the current film.` : "Choose a template."}
        </p>
        <button
          type="button"
          className="button"
          data-testid="template-save-first"
          onClick={() => void saveProject()}
        >
          Save the open film first
        </button>
        <button
          type="button"
          className="button button--on"
          data-testid="template-open"
          disabled={!chosen || busy}
          onClick={() => {
            if (!chosen) return;
            setBusy(true);
            setError(null);
            readLibraryBytes(chosen)
              .then((bytes) => {
                openProject(bytes);
                setBusy(false);
                onClose();
              })
              .catch((failure: unknown) => {
                setBusy(false);
                setError(`That template could not be opened: ${messageOf(failure)}`);
              });
          }}
        >
          {busy ? "Opening…" : "Replace the film with this template"}
        </button>
      </footer>
    </dialog>
  );
}
