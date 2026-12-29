// What stands in the layer beside a canvas (floating.tsx), and the room it has in its card.

/** One thing that floats: what is around it, what holds it, and its room in the card. */
export type Float = { room: HTMLElement; outer: HTMLElement; inner: HTMLElement };
const byRoom = new WeakMap<Element, Float>();
const byOuter = new WeakMap<Element, Float>();

/** Finds it from its room and from itself. */
export function rememberFloat(float: Float) {
  byRoom.set(float.room, float);
  byOuter.set(float.outer, float);
}

/** The place in a card that belongs to something in the floating layer; anything else is its own place. */
export function inCard(target: Element): Element {
  const outer = target.closest(".canvas-float");
  return (outer && byOuter.get(outer)?.room) ?? target;
}

/** The first match in a card, also in what floats over it. */
export function findInCard<T extends Element>(card: Element, inPlace: string, floating: string): T | null {
  const found = card.querySelector<T>(inPlace);
  if (found) return found;
  for (const room of Array.from(card.querySelectorAll(".canvas-float-room"))) {
    const inside = byRoom.get(room)?.inner.querySelector<T>(floating);
    if (inside) return inside;
  }
  return null;
}
