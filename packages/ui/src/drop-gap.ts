// Where a dragged row, column or block lands. The line on the page and the move
// that follows are read from one number, the gap: 0 is before the first item,
// `n` after the last. Pure, so `node --test` runs it.

export type Span = { start: number; end: number };

/** The gap nearest to `at`, among items in reading order. */
export function gapAt(items: readonly Span[], at: number): number {
  let gap = 0;
  items.forEach(({ start, end }, index) => { if (at >= (start + end) / 2) gap = index + 1; });
  return gap;
}

/** The place an item has once it is dropped in a gap; null when it stays where it is. */
export function landing(from: number, gap: number): number | null {
  const to = gap > from ? gap - 1 : gap;
  return to === from ? null : to;
}

/** Where the one line of a gap is drawn: halfway between its two neighbours, or at the outer edge. */
export function gapLine(items: readonly Span[], gap: number): number | null {
  if (!items.length || gap < 0 || gap > items.length) return null;
  if (gap === 0) return items[0].start;
  if (gap === items.length) return items[gap - 1].end;
  return (items[gap - 1].end + items[gap].start) / 2;
}

/** Which edge of a table's cell wears the line of a gap: its own start, or its end for the gap after the last one. */
export function cellEdge(index: number, count: number, gap: number): "before" | "after" | null {
  return index === gap ? "before" : index === count - 1 && gap === count ? "after" : null;
}

/**
 * Follows a drag wherever the pointer goes, not only over what may take the
 * drop: `over` says whether the pointer is near enough, and shows the line.
 */
export function followDrag({ over, drop, end }: { over: (x: number, y: number) => boolean; drop: () => void; end: () => void }): void {
  const take = (event: DragEvent): boolean => {
    if (!over(event.clientX, event.clientY)) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };
  const move = (event: DragEvent) => { if (take(event) && event.dataTransfer) event.dataTransfer.dropEffect = "move"; };
  const land = (event: DragEvent) => { const taken = take(event); stop(); if (taken) drop(); };
  const stop = () => {
    window.removeEventListener("dragover", move, true);
    window.removeEventListener("drop", land, true);
    window.removeEventListener("dragend", stop, true);
    window.removeEventListener("pointerdown", stop, true);
    end();
  };
  window.addEventListener("dragover", move, true);
  window.addEventListener("drop", land, true);
  window.addEventListener("dragend", stop, true);
  // The dragged handle may be gone when the drag ends: the next press ends it then.
  window.addEventListener("pointerdown", stop, true);
}
