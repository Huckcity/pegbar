/**
 * The size a playing film is rendered at: the size the light table shows it, in device pixels,
 * and never more than the film's own. A 1080p film on an 800 pixel light table is a fifth of the
 * pixels, which is the difference between holding the frame rate and dropping frames. The width
 * moves in steps so a window being resized does not ask for a new size on every pixel.
 */
export function playbackSize(
  field: { w: number; h: number },
  shownWidth: number,
  pixelRatio: number,
): { width: number; height: number } {
  const STEP = 32;
  const wanted = Math.ceil((shownWidth * Math.max(1, pixelRatio)) / STEP) * STEP;
  if (!(wanted > 0) || wanted >= field.w) return { width: field.w, height: field.h };
  return { width: wanted, height: Math.max(1, Math.round((wanted * field.h) / field.w)) };
}
