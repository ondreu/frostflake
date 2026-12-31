import { glideFold, holdStart } from "./motion.ts";

/** The folds that open and close with a movement. */
export const FOLDS = ".props-fold, .sync-fold, .objects-empty, .inbox-processed, .glacier-callout, .graph-panel details, .search-extra";

// Before the browser opens or closes it: where everything under it is now.
document.addEventListener("click", (event) => {
  const fold = event.target instanceof Element ? event.target.closest("summary")?.parentElement : null;
  if (fold instanceof HTMLDetailsElement && fold.matches(FOLDS)) glideFold(fold);
}, true);

/**
 * The scroller that moves carries `data-scrolling` until it rests. WebKit has
 * the block that passes under a resting pointer hovered at once: its handles
 * came and went at each line, and each time the whole note was painted anew.
 */
let scroller: HTMLElement | null = null;
let rest = 0;
const rested = () => {
  delete scroller?.dataset.scrolling;
  scroller = null;
};
document.addEventListener("scroll", ({ target }) => {
  const now = target instanceof HTMLElement ? target : document.documentElement;
  // Not inside a note: the editor watches its own elements for changes.
  if (now.closest(".ProseMirror")) return;
  if (now !== scroller) {
    rested();
    scroller = now;
    now.dataset.scrolling = "";
  }
  window.clearTimeout(rest);
  rest = window.setTimeout(rested, 250);
}, { capture: true, passive: true });

/**
 * What appears with a movement of the style sheets starts it with its first
 * picture. What a click or a key opens is found as soon as that is handled:
 * WebKit counts the time from the frame before, and a short movement can be
 * over before anything of it is painted. The rest is found when it is added.
 */
const known = new WeakSet<Animation>();
let looking = 0;
const look = () => {
  cancelAnimationFrame(looking);
  looking = 0;
  for (const animation of document.getAnimations()) {
    if (!(animation instanceof CSSAnimation) || known.has(animation)) continue;
    known.add(animation);
    holdStart(animation);
  }
};
new MutationObserver((changes) => {
  if (changes.some(({ addedNodes, target }) => addedNodes.length && !(target as Element).closest?.(".ProseMirror"))) looking ||= requestAnimationFrame(look);
}).observe(document.documentElement, { childList: true, subtree: true });
// On the window and not in the capture: React has handled it, and commits in a microtask that is waiting already.
for (const kind of ["click", "contextmenu", "keydown"]) window.addEventListener(kind, ({ target }) => {
  // Typing opens nothing by itself; a menu that comes with a letter is added to the page.
  if (kind !== "keydown" || !(target instanceof Element && target.closest(".ProseMirror, input, textarea"))) queueMicrotask(look);
}, { passive: true });
// A `<details>` opens only after its click.
document.addEventListener("toggle", look, { capture: true, passive: true });
