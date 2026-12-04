/**
 * The Publish panel: choose a format, say whether the film belongs in the gallery, and put it on
 * a link that plays on a phone.
 *
 * The studio does the work through `publish.ts`: an export on the same path the Export button
 * takes, a poster of the frame on the light table, the dialogue as WebVTT, and one multipart
 * upload. The Worker answers with a share link and a manage link; the manage link's key is the
 * only proof of ownership, so the studio keeps the record in the browser and offers it again when
 * the film is reopened. Unpublish posts that key.
 */

import { useEffect, useRef, useState } from "react";
import {
  filmIdentity,
  forgetPublish,
  publishFilm,
  recallPublish,
  rememberPublish,
  unpublishFilm,
  type PublishFormat,
  type PublishRecord,
} from "./publish";
import { exportFilmBytes, posterPng, reportStatus, useStoreSelector } from "./store";

/** The sentence a thrown value becomes: the panel never shows a status code. */
function sentenceOf(error: unknown): string {
  return error instanceof Error && error.message.length > 0
    ? error.message
    : "The film could not be published. Try again in a moment.";
}

/**
 * One published link, shown whole. A long URL is clipped inside a one-line text field, so the
 * field is a read-only textarea that wraps it and grows to fit; the test ids the journeys read
 * still sit on an element whose `value` is the link.
 */
function LinkField({
  label,
  note,
  testId,
  value,
}: {
  label: string;
  note?: string;
  testId: string;
  value: string;
}) {
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const element = area.current;
    if (!element) return;
    let fittedWidth = -1;
    const fit = () => {
      element.style.height = "auto";
      element.style.height = `${element.scrollHeight + 1}px`;
    };
    // A dialog that is closed has no width, so the first fit measures nothing. Watch the field's
    // width: opening the dialog and resizing the window both change it, and each needs a new fit;
    // the height change this causes is ignored so the observer cannot loop.
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width === fittedWidth) return;
      fittedWidth = width;
      fit();
    });
    observer.observe(element);
    fit();
    return () => observer.disconnect();
  }, [value]);

  return (
    <label className="field">
      <span className="field__label">
        {label}
        {note ? <span className="field__label-note">{note}</span> : null}
      </span>
      <textarea
        ref={area}
        readOnly
        rows={1}
        data-testid={testId}
        aria-label={label}
        placeholder="Publishing makes one"
        value={value}
        onFocus={(event) => event.currentTarget.select()}
      />
    </label>
  );
}

export function PublishPanel() {
  const film = useStoreSelector((s) => s.film);
  const fps = useStoreSelector((s) => s.fps);
  const title = useStoreSelector((s) => s.title);
  const scale = useStoreSelector((s) => s.exportScale);
  const entitlements = useStoreSelector((s) => s.entitlements);
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<PublishFormat>("mp4");
  const [listed, setListed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState("");
  const [record, setRecord] = useState<PublishRecord | null>(null);
  // Unpublishing is two steps: the first press arms it and says what goes; the second does it.
  const [confirmingUnpublish, setConfirmingUnpublish] = useState(false);
  // The byline the gallery shows. Remembered in this browser, like the manage links.
  const [author, setAuthor] = useState(() => {
    try {
      return window.localStorage.getItem("pegbar.publish.author") ?? "";
    } catch {
      return "";
    }
  });
  const dialog = useRef<HTMLDialogElement>(null);

  const identity = film ? filmIdentity(film) : "";

  // The link should always work, so a free-tier film is published inside the tier's line limit
  // rather than refused by the export the way a download would be.
  const field = film?.field ?? { w: 1920, h: 1080 };
  const allowed = entitlements && entitlements.maxExportHeight > 0
    ? entitlements.maxExportHeight / field.h
    : 1;
  const publishScale = Math.max(0.05, Math.min(scale, allowed));
  const publishWidth = Math.max(1, Math.round(field.w * publishScale));
  const publishHeight = Math.max(1, Math.round(field.h * publishScale));
  const reduced = publishScale < scale - 1e-6;

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  // The film may have been published from this browser before: offer its links again. The
  // identity is part of the dependency list so that opening a different film while this one is
  // still in hand reads that film's record instead of keeping this one's.
  useEffect(() => {
    if (!open || !film) return;
    const remembered = recallPublish(film);
    setRecord(remembered);
    setConfirmingUnpublish(false);
    setStatus(remembered ? "Published earlier from this browser." : "");
    setFailed(false);
  }, [open, identity]);

  // The byline follows the film until a person names themselves in this browser. What the field
  // shows is what the gallery credits, so an untouched field must not read "Anonymous" while the
  // film carries an author of its own.
  useEffect(() => {
    if (!open || !film) return;
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem("pegbar.publish.author");
    } catch {
      /* a browser that refuses storage still publishes */
    }
    if (stored === null) setAuthor(film.meta.author);
  }, [open]);

  // A record is filed under the identity it was published with and never moved. Moving it when
  // the identity changed re-filed one film's links under another film's name: opening a second
  // film in the same session showed the first film's links, and Unpublish there would have
  // deleted the first film. A film renamed after publishing keeps its links under the old name,
  // and this dialog offers none until it is published again.

  const publish = async () => {
    if (!film || busy) return;
    setBusy(true);
    setFailed(false);
    setStatus("Exporting the film…");
    try {
      const published = await publishFilm({
        // The byline travels as the film's author, which is what the upload's meta carries. What
        // the field shows is what the gallery credits; an empty field reads as Anonymous.
        film: { ...film, meta: { ...film.meta, author: author.trim() } },
        fps,
        title,
        scale: publishScale,
        format,
        listed,
        exportBytes: (chosen) => exportFilmBytes(chosen, publishScale),
        poster: () => posterPng(640),
        report: (stage) => setStatus(stage),
      });
      setRecord(published);
      // File it now, under this film's identity: nothing moves it afterwards.
      rememberPublish(film, published);
      setStatus(
        published.listed
          ? "Published and listed in the gallery."
          : "Published with a private link. Only people you send it to can watch it.",
      );
      reportStatus(
        published.listed ? "Published and listed in the gallery" : "Published with a private link",
      );
    } catch (error) {
      setStatus(sentenceOf(error));
      setFailed(true);
      reportStatus("The film could not be published");
    } finally {
      setBusy(false);
    }
  };

  const unpublish = async () => {
    if (!film || !record || busy) return;
    setBusy(true);
    setFailed(false);
    setStatus("Unpublishing…");
    try {
      await unpublishFilm(record);
      forgetPublish(film);
      setRecord(null);
      setStatus("The film is no longer published, and its links no longer play.");
      reportStatus("The film is no longer published");
    } catch (error) {
      setStatus(sentenceOf(error));
      setFailed(true);
      reportStatus("The film could not be unpublished");
    } finally {
      setBusy(false);
      setConfirmingUnpublish(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="button button--on"
        data-testid="publish"
        disabled={!film}
        onClick={() => setOpen(true)}
      >
        Publish
      </button>
      <dialog
        ref={dialog}
        className="publish-dialog"
        aria-labelledby="publish-title"
        onClose={() => setOpen(false)}
        onCancel={(event) => {
          event.preventDefault();
          setOpen(false);
        }}
      >
        <header className="publish-dialog__head">
          <h2 id="publish-title">Publish the film</h2>
          <button type="button" className="button button--small" onClick={() => setOpen(false)}>
            Close
          </button>
        </header>
        <p className="publish-dialog__note">
          Publishing puts the film on a link that plays on a phone. The manage link is the only key
          to it: this browser keeps it, but a keeper is a second copy you can rely on.
        </p>
        <p className="publish-dialog__size" data-testid="publish-size">
          The link plays at {publishWidth} × {publishHeight}.
          {reduced && entitlements
            ? ` The free tier stops at ${entitlements.maxExportHeight} lines; a licence publishes the size you chose.`
            : ""}
        </p>

        <div className="publish-dialog__row">
          <label className="inline-field">
            <span>Format</span>
            <select
              data-testid="publish-format"
              aria-label="Publish format"
              value={format}
              disabled={busy}
              onChange={(event) => setFormat(event.target.value as PublishFormat)}
            >
              <option value="mp4">MP4 · H.264 with sound</option>
              <option value="webm">WebM · VP9 with sound</option>
              <option value="gif">GIF · no sound</option>
            </select>
          </label>
          <label className="check">
            <input
              type="checkbox"
              data-testid="publish-listed"
              checked={listed}
              disabled={busy}
              onChange={(event) => setListed(event.target.checked)}
            />
            <span>List in the gallery</span>
          </label>
          <label className="inline-field">
            <span>By</span>
            <input
              type="text"
              data-testid="publish-author"
              aria-label="The name the gallery shows"
              placeholder="Anonymous"
              maxLength={60}
              value={author}
              disabled={busy}
              onChange={(event) => {
                setAuthor(event.target.value);
                try {
                  window.localStorage.setItem("pegbar.publish.author", event.target.value);
                } catch {
                  /* a browser that refuses storage still publishes */
                }
              }}
            />
          </label>
          <button
            type="button"
            className="button button--on"
            data-testid="publish-submit"
            disabled={busy || !film}
            onClick={() => void publish()}
          >
            {busy ? "Working…" : "Publish"}
          </button>
        </div>

        <p
          className="publish-dialog__status"
          data-testid="publish-status"
          data-failed={failed ? "true" : undefined}
          role="status"
          aria-live="polite"
        >
          {status}
        </p>

        <div className="publish-dialog__links">
          <LinkField label="Share link" testId="publish-url" value={record?.url ?? ""} />
          <LinkField
            label="Manage link"
            note="keep this: it is the only key"
            testId="publish-manage-url"
            value={record?.manageUrl ?? ""}
          />
          {record ? (
            <>
              <div className="publish-dialog__row">
                <a className="button" href={record.url} target="_blank" rel="noreferrer">
                  Open the player
                </a>
                {confirmingUnpublish ? null : (
                  <button
                    type="button"
                    className="button"
                    data-testid="publish-unpublish"
                    disabled={busy}
                    onClick={() => setConfirmingUnpublish(true)}
                  >
                    Unpublish
                  </button>
                )}
              </div>
              {confirmingUnpublish ? (
                <div
                  className="publish-dialog__confirm"
                  role="group"
                  aria-label="Confirm unpublishing"
                >
                  <p role="alert">
                    Unpublishing takes the film off its link for good: the share link stops playing,
                    and the poster and captions are deleted. This cannot be undone.
                  </p>
                  <div className="publish-dialog__row">
                    <button
                      type="button"
                      className="button button--danger"
                      data-testid="publish-unpublish-confirm"
                      disabled={busy}
                      onClick={() => void unpublish()}
                    >
                      Unpublish and delete the links
                    </button>
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => setConfirmingUnpublish(false)}
                    >
                      Keep it published
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </dialog>
    </>
  );
}
