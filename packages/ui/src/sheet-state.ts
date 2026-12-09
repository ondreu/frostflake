// The phone Markdown toolbar's three states as a pure state machine, so the
// gesture rules are tested without a browser: compact (one row), half (a
// second row), full (every tool in a grid).

export type SheetState = "compact" | "half" | "full";

const ORDER: readonly SheetState[] = ["compact", "half", "full"];

/** The smallest vertical drag, in pixels, that counts as a swipe. */
export const SWIPE_THRESHOLD = 24;

/** One state up (more tools); full stays full. */
export function nextSheet(state: SheetState): SheetState {
  return ORDER[Math.min(ORDER.length - 1, ORDER.indexOf(state) + 1)];
}

/** One state down (fewer tools); compact stays compact. */
export function prevSheet(state: SheetState): SheetState {
  return ORDER[Math.max(0, ORDER.indexOf(state) - 1)];
}

/**
 * The state after a vertical drag of `deltaY` pixels (screen coordinates:
 * negative is up). A drag shorter than the threshold changes nothing; a
 * longer one moves exactly one step, however far it went.
 */
export function stepSheet(state: SheetState, deltaY: number, threshold = SWIPE_THRESHOLD): SheetState {
  if (!Number.isFinite(deltaY) || Math.abs(deltaY) < threshold) return state;
  return deltaY < 0 ? nextSheet(state) : prevSheet(state);
}

/**
 * The state after a tap or key press on the handle: it opens one step and,
 * from full, closes back to compact, so a single button reaches every state.
 */
export function tapSheet(state: SheetState): SheetState {
  return state === "full" ? "compact" : nextSheet(state);
}

/**
 * The tool rows a state shows: compact the first row, half the first two,
 * full everything in one grid (a single row holding every tool).
 */
export function sheetRows<T>(state: SheetState, rows: readonly (readonly T[])[]): T[][] {
  if (state === "compact") return rows.slice(0, 1).map((row) => [...row]);
  if (state === "half") return rows.slice(0, 2).map((row) => [...row]);
  return [rows.flat()];
}
