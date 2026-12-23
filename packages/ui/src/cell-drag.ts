import type { Position } from "./grid-parity.ts";

// A drag from cell to cell, in the Grid and in every table that selects cells
// the same way.

/**
 * Follows a drag from cell to cell, scrolling at the edges. `end` gets the last cell, or null when the pointer never
 * left its place or Escape ended it. Returns what stops it.
 */
export function followCells(event: { pointerId: number; clientX: number; clientY: number }, { scrollers, cellAt, over, end }: {
  scrollers: () => HTMLElement[];
  /** The cell under a point; outside the cells the nearest one in view. */
  cellAt: (x: number, y: number) => Position | null;
  over: (at: Position) => void;
  end: (at: Position | null, clicked: boolean) => void;
}): () => void {
  const { pointerId, clientX, clientY } = event;
  let [x, y, moved] = [clientX, clientY, false];
  let last: Position | null = null;
  const look = () => {
    const next = cellAt(x, y);
    if (!next || (next.row === last?.row && next.column === last.column)) return;
    last = next;
    over(next);
  };
  const move = (next: globalThis.PointerEvent) => {
    if (next.pointerId !== pointerId) return;
    [x, y] = [next.clientX, next.clientY];
    moved ||= Math.hypot(x - clientX, y - clientY) > 3;
    if (moved) look();
  };
  const timer = window.setInterval(() => {
    if (!moved) return;
    let scrolled = false;
    const step = (value: number, from: number, to: number) => value < from + 16 ? -16 : value > to - 16 ? 16 : 0;
    for (const box of scrollers()) {
      const edge = box.getBoundingClientRect();
      const [left, top] = [box.scrollLeft, box.scrollTop];
      box.scrollBy(step(x, edge.left, edge.right), step(y, edge.top, edge.bottom));
      scrolled ||= left !== box.scrollLeft || top !== box.scrollTop;
    }
    if (scrolled) look();
  }, 40);
  const finish = (done: boolean) => {
    window.clearInterval(timer);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("keydown", key, true);
    end(done && moved ? last : null, done && !moved);
  };
  const up = (next: globalThis.PointerEvent) => { if (next.pointerId === pointerId) finish(true); };
  const cancel = (next: globalThis.PointerEvent) => { if (next.pointerId === pointerId) finish(false); };
  const key = (next: globalThis.KeyboardEvent) => {
    if (next.key !== "Escape") return;
    next.preventDefault();
    next.stopPropagation();
    finish(false);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
  window.addEventListener("keydown", key, true);
  return () => finish(false);
}
