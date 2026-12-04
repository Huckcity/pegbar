/**
 * How much drawing a film may hold and still reopen whole, and what the studio says about it.
 *
 * The limit is the engine's: `MAX_RASTER_BYTES` in `crates/files/src/container.rs` stops reading
 * drawings once a film being opened holds that much, and names each one it left out. The studio
 * speaks up at three quarters of it, while there is still room to save and split the film.
 */

export const REOPEN_LIMIT_BYTES = 2 * 1024 * 1024 * 1024;
export const REOPEN_WARN_BYTES = REOPEN_LIMIT_BYTES * 0.75;

const GIGABYTE = 1024 * 1024 * 1024;

/** The notice for a film holding `heldBytes` of drawings, or `null` while there is room. */
export function roomNotice(heldBytes: number): string | null {
  if (!(heldBytes >= REOPEN_WARN_BYTES)) return null;
  const gigabytes = (heldBytes / GIGABYTE).toFixed(1);
  return `This film now holds ${gigabytes} GB of drawings. A saved film reopens whole up to 2 GB; past that, drawings are left out when it is opened. Save now, and carry on in a second film or at a smaller field size.`;
}

/** The notice for a film the engine opened with `warnings`, or `null` when it opened whole. */
export function openedShortNotice(warnings: readonly string[]): string | null {
  if (warnings.length === 0) return null;
  const count = warnings.length === 1 ? "one part" : `${warnings.length} parts`;
  const more = warnings.length > 1 ? ", and more" : "";
  return `This film opened with ${count} left out (${warnings[0]}${more}). The file you opened is unchanged, so keep it: a film saved from here will not have them.`;
}
