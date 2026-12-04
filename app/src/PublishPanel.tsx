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

  // The film may have been published from this browser before: offer its links again.
  useEffect(() => {
    if (!open || !film) return;
    const remembered = recallPublish(film);
    setRecord(remembered);
    setStatus(remembered ? "Published earlier from this browser." : "");
    setFailed(false);
  }, [open]);

  // Renaming the film moves the remembered record to its new name.
  useEffect(() => {
    if (!film || !record) return;
    rememberPublish(film, record);
  }, [identity]);

  const publish = async () => {
    if (!film || busy) return;
    setBusy(true);
    setFailed(false);
    setStatus("Exporting the film…");
    try {
      const published = await publishFilm({
        // The byline travels as the film's author, which is what the upload's meta carries.
        film: author.trim() ? { ...film, meta: { ...film.meta, author: author.trim() } } : film,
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
          <label className="field">
            <span className="field__label">Share link</span>
            <input
              type="text"
              readOnly
              data-testid="publish-url"
              aria-label="Share link"
              placeholder="Publishing makes one"
              value={record?.url ?? ""}
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
          <label className="field">
            <span className="field__label">
              Manage link
              <span className="field__label-note">keep this: it is the only key</span>
            </span>
            <input
              type="text"
              readOnly
              data-testid="publish-manage-url"
              aria-label="Manage link"
              placeholder="Publishing makes one"
              value={record?.manageUrl ?? ""}
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
          {record ? (
            <div className="publish-dialog__row">
              <a className="button" href={record.url} target="_blank" rel="noreferrer">
                Open the player
              </a>
              <button
                type="button"
                className="button"
                data-testid="publish-unpublish"
                disabled={busy}
                onClick={() => void unpublish()}
              >
                Unpublish
              </button>
            </div>
          ) : null}
        </div>
      </dialog>
    </>
  );
}
