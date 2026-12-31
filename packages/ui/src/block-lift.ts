// Moving a block with a finger: hold its handle until the block lifts, then
// drag. HTML's own drag and drop does not start from a touch in the Android
// app, and in a browser it would open the system's menu instead.

import { holdStart } from "./motion.ts";

/** How long the handle is held before the block lifts. */
export const LIFT_MS = 300;
/** A finger that wandered further before that is on its way elsewhere. */
export const LIFT_SLOP = 10;
/** From the edges of the note, where the text starts to scroll under the block. */
const EDGE = 64;
const FASTEST = 14;
/** The copy floats this far above the finger, so the line where the block will land stays in sight. */
const FLOAT = 20;
const TALLEST = 160;

/** Pixels to scroll in one frame while the finger is at `y`. */
export function edgeScroll(y: number, top: number, bottom: number): number {
  const over = y < top + EDGE ? y - top - EDGE : y > bottom - EDGE ? y - bottom + EDGE : 0;
  return Math.max(-FASTEST, Math.min(FASTEST, Math.round(over / 4)));
}

let tick: () => void = () => { navigator.vibrate?.(12); };
/** The app has the phone's own touch feedback, which needs no permission. */
export const setLiftFeedback = (run: () => void) => { tick = run; };

type Lift = {
  pointer: number; x: number; y: number;
  /** The block, for the copy under the finger. */
  block: HTMLElement;
  /** Where the note scrolls, and how much of its foot the keyboard and the toolbar cover. */
  scroller: HTMLElement | null; covered: () => number;
  over: (x: number, y: number) => boolean; drop: () => void; end: () => void;
};

/** Waits for the hold and then follows the finger. Answers through `over`, `drop` and `end`, as `followDrag` does. */
export function liftBlock({ pointer, x, y, block, scroller, covered, over, drop, end }: Lift): void {
  let ghost: HTMLElement | null = null;
  let frame = 0;
  let at = { x, y };
  /** From the finger to the top of the copy. */
  let above = 0;

  const lift = () => {
    const box = block.getBoundingClientRect();
    ghost = document.createElement("div");
    ghost.className = "block-ghost preview";
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    const copy = block.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(".block-controls").forEach((each) => each.remove());
    ghost.append(copy);
    Object.assign(ghost.style, { left: `${box.left}px`, top: "0", width: `${box.width}px`, maxHeight: `${TALLEST}px` });
    document.body.append(ghost);
    above = ghost.offsetHeight + FLOAT;
    block.classList.add("block-lifted");
    tick();
    follow();
    // From its place in the text up to the finger.
    if (document.documentElement.dataset.motion !== "reduce" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      holdStart(ghost.animate({ translate: [`0 ${box.top - (at.y - above)}px`, "0 0"] }, { duration: 140, easing: "ease-out" }));
    }
  };
  const follow = () => {
    if (!ghost) return;
    ghost.style.transform = `translateY(${at.y - above}px)`;
    over(at.x, at.y);
    frame = requestAnimationFrame(() => {
      const pane = scroller?.getBoundingClientRect();
      const by = pane ? edgeScroll(at.y, pane.top, Math.min(pane.bottom, window.innerHeight - covered())) : 0;
      if (by) scroller!.scrollBy({ top: by, behavior: "instant" });
      follow();
    });
  };
  const stop = () => {
    window.clearTimeout(hold);
    cancelAnimationFrame(frame);
    ghost?.remove();
    block.classList.remove("block-lifted");
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", cancel, true);
    window.removeEventListener("contextmenu", menu, true);
    window.removeEventListener("keydown", escape, true);
    end();
  };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointer) return;
    at = { x: event.clientX, y: event.clientY };
    if (!ghost && Math.hypot(at.x - x, at.y - y) > LIFT_SLOP) stop();
  };
  const up = (event: PointerEvent) => {
    if (event.pointerId !== pointer) return;
    const lifted = ghost !== null;
    if (lifted) {
      at = { x: event.clientX, y: event.clientY };
      // The press ends in a click, which would open the handle's menu.
      const swallow = (click: Event) => { click.preventDefault(); click.stopPropagation(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", swallow, true), 60);
    }
    const lands = lifted && over(at.x, at.y);
    stop();
    if (lands) drop();
  };
  const cancel = (event: PointerEvent) => { if (event.pointerId === pointer) stop(); };
  const menu = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !ghost) return;
    event.preventDefault();
    event.stopPropagation();
    stop();
  };
  const hold = window.setTimeout(lift, LIFT_MS);
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener("contextmenu", menu, true);
  window.addEventListener("keydown", escape, true);
}
