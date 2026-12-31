import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import { HEARTH_ROW, layoutWithPlaces, movePhoneCard, phoneCards, placeCard, projectCards, stepCard, mayPutDown, type Places } from "./hearth-grid.ts";
import type { HearthCard, HearthGridRect, HearthLayout } from "./hearth-types.ts";
import { t } from "./i18n";
import { holdStart, milliseconds, stillness } from "./motion";

const GAP = 8;
/** A press that moves less than this is a click. */
const SLOP = 4;
/** How near to the edge the dashboard starts to scroll. */
const EDGE = 56;
/** How far over the edge of Hearth a card is still meant for the cells at that edge. */
const OUTSIDE = 96;
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** How the cards stand while one of them is on its way: nothing of it is saved yet. */
type Shown = {
  id: string;
  /** On the desktop: the place of every card. */
  places?: Places;
  /** On the phone: the order of the cards. */
  order?: string[];
  /** The height the held card leaves free on the phone. */
  height?: number;
  by: "pointer" | "keys" | "saving";
};

type Options = {
  layout: HearthLayout; medium: boolean; phone: boolean; editing: boolean; busy: boolean; rowLimit?: number;
  viewport: RefObject<HTMLDivElement | null>;
  save(next: HearthLayout): Promise<void>;
  /** The card could not take the place or size it was given. */
  onNoRoom(): void;
};

/**
 * Moving and resizing Hearth cards by pointer and by keyboard. The other cards
 * make room while one is on its way, from where they stood at the start, so
 * going back or leaving with Escape leaves the dashboard as it was. Only
 * putting the card down saves.
 */
export function useArranging(options: Options) {
  const now = useRef(options);
  now.current = options;
  const [shown, setShown] = useState<Shown | null>(null);
  /** Ends what is going on without a change. */
  const cancel = useRef<(() => void) | null>(null);
  const keys = useRef<{ card: HearthCard; resize: boolean; layout: HearthLayout; base: Places; places: Places } | null>(null);
  const { layout, medium, phone, editing } = options;

  // A change from elsewhere, or another width: the start no longer holds.
  useEffect(() => () => cancel.current?.(), [layout, medium, phone, editing]);

  const put = useCallback(async (layout: HearthLayout, next: HearthLayout, last: Shown) => {
    if (!mayPutDown(layout, now.current.layout, next)) { setShown(null); return; }
    // The cards stay as they are shown until the layout is saved; a failed save takes them back.
    setShown({ ...last, by: "saving" });
    try { await now.current.save(next); } catch { /* save() says what went wrong. */ }
    setShown(null);
  }, []);

  const press = (event: ReactPointerEvent<HTMLElement>, card: HearthCard, resize: boolean) => {
    const { layout, medium, phone, busy, rowLimit } = now.current;
    const scroller = now.current.viewport.current, item = event.currentTarget.closest<HTMLElement>(".hearth-card"), grid = item?.parentElement;
    if (!event.isPrimary || event.button !== 0 || busy || !scroller || !item || !grid) return;
    if (keys.current) { void drop(); return; }
    cancel.current?.();
    const handle = event.currentTarget, { pointerId, clientX: startX, clientY: startY } = event;
    const area = scroller.closest<HTMLElement>(".hearth")!;
    const box = item.getBoundingClientRect(), around = grid.getBoundingClientRect();
    const left = box.left - around.left, top = box.top - around.top, scrolled = scroller.scrollTop;
    const column = (around.width + GAP) / (medium ? 8 : 12), row = HEARTH_ROW + GAP;
    const base = projectCards(layout.cards, medium), from = base.get(card.id)!;
    const ids = phoneCards(layout.cards).map(({ id }) => id), others = ids.filter((id) => id !== card.id);
    const heights = others.map((id) => grid.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(id)}"]`)?.offsetHeight ?? 0);
    const foot = phone ? parseFloat(getComputedStyle(scroller).paddingBottom) || 0 : 0;
    let x = startX, y = startY, lifted = false, ended = false, frame = 0, wanted = "", full = false;
    let view: Shown = { id: card.id, by: "pointer", ...(phone ? { order: ids, height: box.height } : { places: base }) };
    const show = (next: Partial<Shown>) => { view = { ...view, ...next }; setShown(view); };

    const lift = () => {
      lifted = true;
      item.dataset.held = resize ? "size" : "move";
      // The room it leaves has to be there in the same picture in which it is lifted.
      flushSync(() => setShown(view));
      if (phone) Object.assign(item.style, { position: "absolute", left: `${left}px`, top: `${top}px`, width: `${box.width}px` });
    };
    const follow = () => {
      const byX = x - startX, byY = y - startY + scroller.scrollTop - scrolled;
      if (resize) {
        const width = Math.max(3 * column - GAP, Math.min(around.width - left, box.width + byX));
        const lowest = rowLimit === undefined ? Infinity : rowLimit * row - GAP - top;
        const height = Math.max(3 * row - GAP, Math.min(20 * row - GAP, lowest, box.height + byY));
        Object.assign(item.style, { width: `${width}px`, height: `${height}px` });
        const w = Math.round((width + GAP) / column), h = Math.round((height + GAP) / row);
        full = rowLimit !== undefined && box.height + byY > lowest + row / 2;
        if (wanted === `${w}:${h}`) return;
        wanted = `${w}:${h}`;
        const places = placeCard(base, card.id, medium, { ...from, w, h }, true, rowLimit);
        full ||= places === base && (w !== from.w || h !== from.h);
        show({ places });
        return;
      }
      // Kept on the dashboard: a card pulled over its edge would make it scroll and get wider.
      const visible = scroller.clientHeight + scroller.scrollTop - grid.offsetTop;
      const nextLeft = phone ? left : Math.max(-GAP, Math.min(around.width - box.width + GAP, left + byX));
      const nextTop = Math.max(-GAP, Math.min(Math.max(grid.offsetHeight, visible) - box.height, top + byY));
      item.style.translate = `${nextLeft - left}px ${nextTop - top}px`;
      const edge = area.getBoundingClientRect();
      const outside = x < edge.left - OUTSIDE || x > edge.right + OUTSIDE || y < edge.top - OUTSIDE || y > edge.bottom + OUTSIDE;
      if (phone) {
        let at = others.length, best = Infinity;
        for (let index = 0, start = 0; index <= others.length; start += (heights[index] ?? 0) + GAP, index++) {
          const way = Math.abs(start - nextTop);
          if (way < best) { best = way; at = index; }
        }
        if (outside) at = ids.indexOf(card.id);
        if (wanted === String(at)) return;
        wanted = String(at);
        show({ order: [...others.slice(0, at), card.id, ...others.slice(at)] });
        return;
      }
      const cellX = Math.round(nextLeft / column), cellY = Math.round(nextTop / row);
      const next = outside ? "outside" : `${cellX}:${cellY}`;
      if (wanted === next) return;
      wanted = next;
      // Outside Hearth the cards stand as before, and letting go there changes nothing.
      const places = outside ? base : placeCard(base, card.id, medium, { ...from, x: cellX, y: cellY }, false, rowLimit);
      full = !outside && places === base && rowLimit !== undefined && cellY + from.h > rowLimit;
      show({ places });
    };
    const scroll = () => {
      frame = 0;
      if (!lifted) return;
      const view = scroller.getBoundingClientRect();
      const over = Math.min(0, y - view.top - EDGE) + Math.max(0, y - (view.bottom - foot) + EDGE);
      const before = scroller.scrollTop;
      if (over) {
        const end = Math.max(before, grid.offsetTop + grid.offsetHeight + foot + EDGE - scroller.clientHeight);
        scroller.scrollTop = Math.max(0, Math.min(end, before + Math.max(-16, Math.min(16, over / 4))));
      }
      if (scroller.scrollTop === before) return;
      follow();
      frame = requestAnimationFrame(scroll);
    };
    const move = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      x = pointer.clientX; y = pointer.clientY;
      if (!lifted && Math.hypot(x - startX, y - startY) < SLOP) return;
      if (!lifted) lift();
      follow();
      frame ||= requestAnimationFrame(scroll);
    };
    const end = (keep: boolean, rendering = false) => {
      if (ended) return;
      ended = true;
      cancel.current = null;
      window.cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", leave);
      window.removeEventListener("blur", leave);
      window.removeEventListener("keydown", escape, true);
      handle.removeEventListener("lostpointercapture", leave);
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      if (!lifted) return;
      const was = item.getBoundingClientRect();
      const next = !keep ? layout : phone ? movePhoneCard(layout, card.id, view.order!.indexOf(card.id) - ids.indexOf(card.id))
        : layoutWithPlaces(layout, base, view.places!, medium);
      if (rendering) setShown(null);
      else flushSync(() => { void put(layout, next, view); });
      for (const name of ["translate", "width", "height", "position", "left", "top"]) item.style.removeProperty(name);
      if (rendering) delete item.dataset.held;
      else settle(item, was);
      if (keep && full && next === layout) now.current.onNoRoom();
    };
    const up = (pointer: PointerEvent) => { if (pointer.pointerId === pointerId) end(true); };
    const leave = () => end(false);
    const escape = (key: globalThis.KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.preventDefault(); key.stopPropagation();
      leave();
    };
    cancel.current = () => end(false, true);
    handle.setPointerCapture(pointerId);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", leave);
    window.addEventListener("blur", leave);
    window.addEventListener("keydown", escape, true);
    handle.addEventListener("lostpointercapture", leave);
  };

  /** Puts down the card that the arrow keys moved. */
  async function drop() {
    const held = keys.current;
    if (!held) return;
    keys.current = null; cancel.current = null;
    await put(held.layout, layoutWithPlaces(held.layout, held.base, held.places, now.current.medium), { id: held.card.id, places: held.places, by: "saving" });
  }

  const keyDown = (event: KeyboardEvent<HTMLElement>, card: HearthCard, resize: boolean) => {
    const { layout, medium, busy, rowLimit, viewport } = now.current, step = ARROWS[event.key];
    if (keys.current && keys.current.layout !== layout) cancel.current?.();
    const held = keys.current;
    if (step && !busy) {
      event.preventDefault();
      const base = held?.base ?? projectCards(layout.cards, medium);
      const places = stepCard(base, card.id, medium, (held?.places ?? base).get(card.id)!, ...step, resize, rowLimit);
      if (!places) { if (rowLimit !== undefined && event.key === "ArrowDown") now.current.onNoRoom(); return; }
      keys.current = { card, resize, layout, base, places };
      cancel.current = () => { keys.current = null; cancel.current = null; setShown(null); };
      flushSync(() => setShown({ id: card.id, places, by: "keys" }));
      viewport.current?.querySelector(`[data-card-id="${CSS.escape(card.id)}"]`)?.scrollIntoView({ block: "nearest", behavior: "instant" });
    } else if (held && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      void drop();
    } else if (held && event.key === "Escape") {
      event.preventDefault(); event.stopPropagation();
      cancel.current?.();
    }
  };
  // Going on to something else puts the card down; another window does not.
  const blur = () => { if (document.hasFocus()) void drop(); };

  const place: HearthGridRect | undefined = shown?.places?.get(shown.id);
  const held = keys.current;
  return {
    shown, press, keyDown, blur,
    /** What the keys did, for the eye and for a screen reader. */
    said: shown?.by !== "keys" || !place || !held ? "" : held.resize
      ? t("hearth.keySize", "{title}: {width} columns wide, {height} rows high. Enter keeps it, Escape takes it back.", { title: held.card.title, width: place.w, height: place.h })
      : t("hearth.keyPlace", "{title}: column {column}, row {row}. Enter puts it down, Escape takes it back.", { title: held.card.title, column: place.x + 1, row: place.y + 1 }),
  };
}

/** The card goes from the hand to its place. `data-held` keeps the glide of the others off it until then. */
function settle(item: HTMLElement, was: DOMRect) {
  const now = item.getBoundingClientRect();
  if (stillness()) { delete item.dataset.held; return; }
  item.dataset.held = "down";
  // Of another size it has that at once, with its lines broken once for it, and comes in softly.
  const sized = Math.abs(was.width - now.width) >= 1 || Math.abs(was.height - now.height) >= 1;
  const animation = holdStart(item.animate([
    { translate: `${was.left - now.left}px ${was.top - now.top}px`, ...(sized ? { opacity: .4 } : {}) },
    { translate: "0px 0px" },
  ], { duration: milliseconds(getComputedStyle(item).getPropertyValue("--motion-normal")), easing: "cubic-bezier(.2,.8,.2,1)" }));
  const done = () => { if (item.dataset.held === "down") delete item.dataset.held; };
  animation.finished.then(done, done);
}
