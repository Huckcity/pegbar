/**
 * Start from something: the library's brushes, palettes and papers, the brush editor, the
 * template picker and packs.
 *
 * The library is the starter shelf the build copies beside the studio. The person's own brushes
 * are saved in this browser and listed in the same picker, after the library's, so choosing a
 * brush is one gesture whether it came with the studio or was made in it.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BrushEditor } from "./BrushEditor";
import { hexToColor } from "./colour";
import {
  addOwnBrush,
  brushSlug,
  loadManifest,
  ownBrushesSnapshot,
  readLibraryBrush,
  readLibraryBytes,
  readLibraryPalette,
  subscribeOwnBrushes,
  type LibraryBrushEntry,
  type LibraryManifest,
  type LibraryPackEntry,
  type LibraryPaletteEntry,
  type LibraryPaperEntry,
} from "./library";
import { exportBrushPack, packFileName, readPack, type PackTemplateFile } from "./packs";
import {
  applyPalette,
  openProject,
  setBrush,
  setPaperStock,
  useStoreSelector,
} from "./store";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function bufferOf(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function download(bytes: Uint8Array, name: string, type: string): void {
  const blob = new Blob([bufferOf(bytes)], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function LibraryPanel({ onOpenTemplates }: { onOpenTemplates: () => void }) {
  const own = useSyncExternalStore(
    subscribeOwnBrushes,
    ownBrushesSnapshot,
    ownBrushesSnapshot,
  );
  const paperInUse = useStoreSelector((state) => state.paper);
  const filmTitle = useStoreSelector((state) => state.title);
  const [manifest, setManifest] = useState<LibraryManifest | null>(null);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>("Reading the library…");
  const [selectedBrush, setSelectedBrush] = useState<string | null>(null);
  const [selectedPalette, setSelectedPalette] = useState<string | null>(null);
  const [selectedPaper, setSelectedPaper] = useState<string | null>(null);
  const [packBusy, setPackBusy] = useState(false);
  const [packTemplates, setPackTemplates] = useState<PackTemplateFile[]>([]);
  const [pendingTemplate, setPendingTemplate] = useState<PackTemplateFile | null>(null);
  const packFile = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    loadManifest()
      .then((loaded) => {
        if (cancelled) return;
        setManifest(loaded);
        setNotice(
          `${loaded.name}: ${loaded.brushes.length} brushes, ${loaded.palettes.length} palettes, ${loaded.papers.length} papers`,
        );
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        setLibraryError(`The starter library could not be loaded: ${messageOf(failure)}`);
        setNotice("The library is not available. Your own brushes still work.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function chooseLibraryBrush(entry: LibraryBrushEntry): Promise<void> {
    setSelectedBrush(`library:${entry.id}`);
    try {
      const brush = await readLibraryBrush(entry);
      setBrush(brush);
      setNotice(`Brush: ${brush.name}`);
    } catch (failure: unknown) {
      setNotice(`That brush could not be loaded: ${messageOf(failure)}`);
    }
  }

  async function choosePalette(entry: LibraryPaletteEntry): Promise<void> {
    setSelectedPalette(entry.id);
    try {
      const palette = await readLibraryPalette(entry);
      applyPalette(palette);
      setNotice(`Palette: ${palette.name} (${palette.swatches.length} colours)`);
    } catch (failure: unknown) {
      setNotice(`That palette could not be loaded: ${messageOf(failure)}`);
    }
  }

  function choosePaper(entry: LibraryPaperEntry): void {
    setSelectedPaper(entry.id);
    setPaperStock(entry.id, entry.name, hexToColor(entry.baseColor));
    setNotice(`Paper: ${entry.name}`);
  }

  async function applyPackBytes(bytes: Uint8Array, label: string): Promise<void> {
    setPackBusy(true);
    try {
      const contents = await readPack(bytes);
      for (const file of contents.brushes) addOwnBrush(file.brush);
      const firstBrush = contents.brushes[0];
      if (firstBrush) {
        setBrush(firstBrush.brush);
        setSelectedBrush(`own:${brushSlug(firstBrush.brush.name)}`);
      }
      const palette = contents.palettes[0];
      if (palette) applyPalette(palette.palette);
      const paper = contents.papers[0];
      if (paper) setPaperStock(paper.path, paper.name, paper.baseColor ? hexToColor(paper.baseColor) : null);
      setPackTemplates(contents.templates);
      setPendingTemplate(null);
      const parts = [
        `${contents.brushes.length} ${contents.brushes.length === 1 ? "brush" : "brushes"}`,
        `${contents.palettes.length} ${contents.palettes.length === 1 ? "palette" : "palettes"}`,
        `${contents.papers.length} ${contents.papers.length === 1 ? "paper" : "papers"}`,
        `${contents.templates.length} ${contents.templates.length === 1 ? "template" : "templates"}`,
      ];
      setNotice(`Imported “${contents.manifest.name}” from ${label}: ${parts.join(", ")}.`);
    } catch (failure: unknown) {
      setNotice(`That pack could not be imported: ${messageOf(failure)}`);
    } finally {
      setPackBusy(false);
    }
  }

  async function importLibraryPack(entry: LibraryPackEntry): Promise<void> {
    if (packBusy) return;
    setPackBusy(true);
    try {
      const bytes = await readLibraryBytes(entry);
      setPackBusy(false);
      await applyPackBytes(bytes, entry.name);
    } catch (failure: unknown) {
      setPackBusy(false);
      setNotice(`“${entry.name}” could not be fetched: ${messageOf(failure)}`);
    }
  }

  async function importChosenPack(): Promise<void> {
    const file = packFile.current?.files?.[0];
    if (!file) {
      setNotice("Choose a pack file first, then import it.");
      return;
    }
    await applyPackBytes(new Uint8Array(await file.arrayBuffer()), file.name);
    if (packFile.current) packFile.current.value = "";
  }

  const brushes = manifest?.brushes ?? [];

  return (
    <>
      <section className="panel library" aria-labelledby="library-title" data-testid="library">
        <header className="panel__head">
          <h2 id="library-title">Library</h2>
          <span className="panel__hint">
            {manifest ? `${brushes.length + own.length} brushes` : "starter"}
          </span>
        </header>

        <div role="group" aria-label="Brushes from the library and your own" data-testid="brush-library">
          <p className="library__label">Brushes</p>
          <div className="library__grid">
            {brushes.map((entry) => {
              const active = selectedBrush === `library:${entry.id}`;
              return (
                <button
                  key={`library-${entry.id}`}
                  type="button"
                  className={active ? "library__item library__item--active" : "library__item"}
                  aria-pressed={active}
                  data-testid={`brush-${entry.id}`}
                  title={entry.blurb || entry.name}
                  onClick={() => void chooseLibraryBrush(entry)}
                >
                  <span
                    className="library__dot"
                    style={{ background: entry.defaultColor }}
                    aria-hidden="true"
                  />
                  <span className="library__item-name">{entry.name}</span>
                </button>
              );
            })}
            {own.map((brush) => {
              const active = selectedBrush === `own:${brush.id}`;
              return (
                <button
                  key={`own-${brush.id}`}
                  type="button"
                  className={
                    active
                      ? "library__item library__item--own library__item--active"
                      : "library__item library__item--own"
                  }
                  aria-pressed={active}
                  data-testid={`brush-${brush.id}`}
                  title={`${brush.name}, saved in this browser`}
                  onClick={() => {
                    setBrush(brush.params);
                    setSelectedBrush(`own:${brush.id}`);
                    setNotice(`Brush: ${brush.name} (yours)`);
                  }}
                >
                  <span className="library__dot library__dot--own" aria-hidden="true" />
                  <span className="library__item-name">{brush.name}</span>
                </button>
              );
            })}
          </div>
          {own.length === 0 ? (
            <p className="panel__note">
              Brushes you save in the editor appear here, beside the library&apos;s.
            </p>
          ) : null}
        </div>

        <div role="group" aria-label="Palettes" data-testid="palette-library">
          <p className="library__label">Palettes</p>
          <div className="library__chips">
            {(manifest?.palettes ?? []).map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={
                  selectedPalette === entry.id
                    ? "button button--small button--on"
                    : "button button--small"
                }
                aria-pressed={selectedPalette === entry.id}
                data-testid={`palette-${entry.id}`}
                title={entry.blurb || entry.name}
                onClick={() => void choosePalette(entry)}
              >
                {entry.name}
              </button>
            ))}
          </div>
        </div>

        <div role="group" aria-label="Paper stocks" data-testid="paper-library">
          <p className="library__label">Paper</p>
          <div className="library__chips">
            {(manifest?.papers ?? []).map((entry) => {
              const active = (selectedPaper ?? paperInUse) === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  className={
                    active ? "button button--small button--on" : "button button--small"
                  }
                  aria-pressed={active}
                  data-testid={`paper-${entry.id}`}
                  title={entry.blurb || entry.name}
                  onClick={() => choosePaper(entry)}
                >
                  {entry.name}
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          className="button button--wide"
          data-testid="templates"
          onClick={onOpenTemplates}
        >
          New film from a template
        </button>

        <BrushEditor
          onSaved={(saved) => {
            setSelectedBrush(`own:${saved.id}`);
            setNotice(`Saved “${saved.name}” to your brushes`);
          }}
        />

        <div className="library__packs">
          <p className="library__label">Packs</p>
          <div className="tools__row">
            <button
              type="button"
              className="button"
              data-testid="pack-export"
              disabled={packBusy}
              onClick={() => {
                const saved = ownBrushesSnapshot();
                if (saved.length === 0) {
                  setNotice("Save a brush in the editor first; a pack carries your own brushes.");
                  return;
                }
                const name = `${filmTitle || "Pegbar"} brushes`;
                const bytes = exportBrushPack(saved, { name });
                download(bytes, packFileName(name), "application/zip");
                setNotice(`Exported ${saved.length} ${saved.length === 1 ? "brush" : "brushes"} as a pack.`);
              }}
            >
              Export my brushes
            </button>
            <label className="button">
              Choose pack
              <input
                ref={packFile}
                type="file"
                accept=".zip,application/zip,application/x-zip-compressed"
                data-testid="pack-file"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  setNotice(file ? `Pack chosen: ${file.name}` : "No pack chosen.");
                }}
              />
            </label>
            <button
              type="button"
              className="button"
              data-testid="pack-import"
              disabled={packBusy}
              onClick={() => void importChosenPack()}
            >
              Import pack
            </button>
          </div>
          {manifest && manifest.packs.length > 0 ? (
            <div className="library__chips">
              {manifest.packs.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="button button--small"
                  data-testid={`pack-library-${entry.id}`}
                  disabled={packBusy}
                  title={entry.blurb || entry.name}
                  onClick={() => void importLibraryPack(entry)}
                >
                  {entry.name}
                  {entry.price === null || entry.price === 0 ? " · free" : ""}
                </button>
              ))}
            </div>
          ) : null}

          {packTemplates.length > 0 ? (
            <div className="library__pack-templates">
              <p className="library__label">Templates in the imported pack</p>
              <div className="library__chips">
                {packTemplates.map((template, index) => (
                  <button
                    key={`${template.path}-${index}`}
                    type="button"
                    className={
                      pendingTemplate === template
                        ? "button button--small button--on"
                        : "button button--small"
                    }
                    data-testid={`pack-template-${index}`}
                    onClick={() => setPendingTemplate(template)}
                  >
                    {template.name}
                  </button>
                ))}
              </div>
              {pendingTemplate ? (
                <div className="library__confirm" role="group" aria-label="Open the pack's template">
                  <p>Opening it replaces the film that is in the studio now.</p>
                  <div className="tools__row">
                    <button
                      type="button"
                      className="button button--small button--on"
                      data-testid="pack-template-open"
                      onClick={() => {
                        openProject(pendingTemplate.bytes);
                        setNotice(`Opened “${pendingTemplate.name}” from the pack`);
                        setPendingTemplate(null);
                      }}
                    >
                      Replace the film
                    </button>
                    <button
                      type="button"
                      className="button button--small"
                      onClick={() => setPendingTemplate(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <p className="panel__note" data-testid="library-status" aria-live="polite">
          {libraryError ?? notice}
        </p>
      </section>

    </>
  );
}
