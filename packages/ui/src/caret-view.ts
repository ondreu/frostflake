// Keeps the caret in sight while writing on a phone. The browser only knows
// the page's edge; the keyboard and the toolbar on it lie over the page.

/** The room left between the caret and what is above or under it. */
const AIR = 16;

export type Band = { top: number; bottom: number };

/** How far to scroll so that `caret` is inside `band`; 0 when it already is. */
export function scrollFor(caret: Band, band: Band, air = AIR): number {
  if (caret.bottom + air > band.bottom) return Math.min(caret.bottom + air - band.bottom, Math.max(0, caret.top - band.top));
  if (caret.top - air < band.top) return caret.top - air - band.top;
  return 0;
}

/** The place of `offset` in the coloured layer a source field lies on: a field does not say where its caret is. */
function layerRange(layer: Element, offset: number): Range | null {
  const texts = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  let left = offset;
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const { length } = node as Text;
    if (left < length) {
      const range = document.createRange();
      range.setStart(node, left);
      range.setEnd(node, left + 1);
      return range;
    }
    left -= length;
  }
  return null;
}

type Editing = HTMLElement & { editor?: { view: { state: { selection: { head: number } }; coordsAtPos(at: number): Band } } };

function caretBand(): (Band & { from: Element }) | null {
  const active = document.activeElement;
  // The editor knows where its caret is, also on an empty line inside a block, which the page has no box for.
  const view = (active as Editing | null)?.editor?.view;
  if (active && view) {
    const { top, bottom } = view.coordsAtPos(view.state.selection.head);
    return { top, bottom, from: active };
  }
  if (active instanceof HTMLTextAreaElement) {
    const layer = active.parentElement?.querySelector(".source-layer");
    const rects = layer && layerRange(layer, active.selectionEnd)?.getClientRects();
    // The first box of a line end can be the line before it.
    const rect = rects?.[rects.length - 1];
    if (rect) return { top: rect.top, bottom: rect.bottom, from: active };
  }
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
    const { top, bottom } = active.getBoundingClientRect();
    return { top, bottom, from: active };
  }
  const selection = window.getSelection();
  if (!(active instanceof HTMLElement) || !active.isContentEditable || !selection?.rangeCount || !selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!active.contains(range.startContainer)) return null;
  // An empty line has no text to measure: its own box stands for the caret.
  const node = range.startContainer;
  const rect = range.getClientRects()[0] ?? (node instanceof Element ? node : node.parentElement)?.getBoundingClientRect();
  return rect ? { top: rect.top, bottom: rect.bottom, from: active } : null;
}

/** What scrolls around the caret's field. */
export function scrollerOf(from: Element | null): HTMLElement | null {
  let box = from?.parentElement ?? null;
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  return box;
}

/** Scrolls the caret out from under `covered` pixels at the bottom of the page. */
export function revealCaret(covered: number, smooth = false): void {
  const caret = caretBand();
  if (!caret) return;
  for (let box = scrollerOf(caret.from); box; box = scrollerOf(box)) {
    if (box.scrollHeight <= box.clientHeight) continue;
    const { top, bottom } = box.getBoundingClientRect();
    const by = scrollFor(caret, { top, bottom: Math.min(bottom, window.innerHeight - covered) });
    if (by) box.scrollBy({ top: by, behavior: smooth ? "smooth" : "instant" });
    return;
  }
}
