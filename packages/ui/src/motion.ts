/** The person, or their system, asked for no movement. */
export const stillness = () => document.documentElement.dataset.motion === "reduce"
  || matchMedia("(prefers-reduced-motion: reduce)").matches;

type Place = { left: number; top: number };
/** More rows than this are a new list, not a change in one. */
const MANY = 400;

/** A CSS time in milliseconds: the built style sheet says `.18s` where the source says `180ms`. */
export const milliseconds = (time: string) => (parseFloat(time) || 0) * (/[\d.]s\s*$/.test(time) ? 1000 : 1);
const duration = (token: string) => milliseconds(getComputedStyle(document.documentElement).getPropertyValue(token));

/**
 * Makes the items of a list glide to their new places when one is added,
 * removed or moved, and lets a new one fade in. It only watches: the list is
 * already right when the glide starts, so nothing waits for it and a click
 * lands where the item is drawn. `selector` names the items; one may hold
 * others. With `placed`, items also glide when their own style gives them
 * another place; one with `data-held` is moved by a hand and left alone.
 * Returns the end of the watch.
 */
export function glideList(root: HTMLElement, selector: string, placed = false): () => void {
  let places = new Map<HTMLElement, Place>();
  const running = new WeakMap<HTMLElement, Animation>();

  /** Where each item belongs, whatever glides or scrolls right now. */
  function measure(): Map<HTMLElement, Place> {
    const found = new Map<HTMLElement, Place>();
    const items = Array.from(root.querySelectorAll<HTMLElement>(selector));
    if (items.length > MANY) return found;
    const origin = root.getBoundingClientRect();
    const scrolled = new Map<HTMLElement, Place>([[root, { left: root.scrollLeft, top: root.scrollTop }]]);
    const scrollOf = (element: HTMLElement): Place => {
      const known = scrolled.get(element);
      if (known) return known;
      const above = scrollOf(element.parentElement!);
      const sum = { left: above.left + element.scrollLeft, top: above.top + element.scrollTop };
      scrolled.set(element, sum);
      return sum;
    };
    const shifts = new Map<HTMLElement, Place>();
    for (const item of items) {
      const box = item.getBoundingClientRect();
      const scroll = scrollOf(item.parentElement!);
      const outer = item.parentElement!.closest<HTMLElement>(selector);
      const around = (outer && shifts.get(outer)) ?? { left: 0, top: 0 };
      const own = running.has(item) ? new DOMMatrix(getComputedStyle(item).transform) : null;
      const [x = 0, y = 0] = item.dataset.held === undefined ? [] : getComputedStyle(item).translate.split(" ").map((part) => parseFloat(part) || 0);
      const shift = { left: around.left + (own?.m41 ?? 0) + x, top: around.top + (own?.m42 ?? 0) + y };
      shifts.set(item, shift);
      found.set(item, { left: box.left - origin.left + scroll.left - shift.left, top: box.top - origin.top + scroll.top - shift.top });
    }
    return found;
  }

  function play(item: HTMLElement, from: Keyframe) {
    running.get(item)?.cancel();
    const animation = item.animate([from, {}], { duration: duration("--motion-normal"), easing: "cubic-bezier(.2,.8,.2,1)" });
    running.set(item, animation);
    animation.finished.then(() => { if (running.get(item) === animation) running.delete(item); }, () => {});
  }

  function changed() {
    const before = places;
    places = measure();
    if (!before.size || stillness() || ![...places.keys()].some((item) => before.has(item))) return;
    const moves = new Map<HTMLElement, Place>();
    for (const [item, now] of places) {
      if (item.dataset.held !== undefined) continue;
      const was = before.get(item);
      const outer = item.parentElement!.closest<HTMLElement>(selector);
      const around = (outer && moves.get(outer)) ?? { left: 0, top: 0 };
      if (!was) { if (!outer || before.has(outer)) play(item, { opacity: 0 }); continue; }
      const total = { left: was.left - now.left, top: was.top - now.top };
      moves.set(item, total);
      const own = running.has(item) ? new DOMMatrix(getComputedStyle(item).transform) : null;
      const left = total.left - around.left + (own?.m41 ?? 0);
      const top = total.top - around.top + (own?.m42 ?? 0);
      if (Math.abs(left) >= 1 || Math.abs(top) >= 1) play(item, { transform: `translate(${left}px, ${top}px)` });
    }
  }

  places = measure();
  const added = new MutationObserver((records) => {
    const own = records.filter(({ type, target }) => type === "childList" || (target as Element).matches(selector));
    // The held item follows the hand; when it is let go, it already has its place.
    if (own.some(({ type, attributeName, target }) => type === "childList" || attributeName === "style" && (target as HTMLElement).dataset.held === undefined)) changed();
    else if (own.some(({ attributeName }) => attributeName === "data-held")) places = measure();
  });
  added.observe(root, { childList: true, subtree: true, ...(placed ? { attributes: true, attributeFilter: ["style", "data-held"] } : {}) });
  // A wider panel or a row that grew: the next change starts from here.
  const resized = new ResizeObserver(() => { places = measure(); });
  resized.observe(root);
  return () => { added.disconnect(); resized.disconnect(); };
}

/** Where the parts of the window are: its panels, the text, and what stands above it. */
type Drawn = Map<HTMLElement, { left: number; width: number }>;
const PANEL = "panel-glide";

export function drawnParts(root: HTMLElement): Drawn {
  const parts = root.querySelectorAll<HTMLElement>(":scope > :is(.side, .right-col), .doc-inner, .doc-head > * > *");
  return new Map(Array.from(parts, (part) => {
    const { left, width } = part.getBoundingClientRect();
    return [part, { left, width }];
  }));
}

/**
 * Shows the way from `before` to how things are now, after a panel opened or
 * closed. The page is laid out once and only its picture moves: a width that
 * changes in every frame breaks the lines of a long note anew each time.
 */
export function glideParts(root: HTMLElement, before: Drawn): void {
  if (stillness()) return;
  const timing = { duration: duration("--motion-slow"), easing: "cubic-bezier(.2,.8,.2,1)", id: PANEL };
  for (const part of before.keys()) for (const on of [part, part.parentElement]) {
    for (const running of on?.getAnimations() ?? []) if (running.id === PANEL) running.cancel();
  }
  for (const [part, now] of drawnParts(root)) {
    const was = before.get(part);
    if (!was?.width || !now.width) continue;
    const grown = now.width - was.width;
    if (part.parentElement === root) {
      // A panel comes in from its edge of the window; what is left of one appears.
      if (grown > 1) part.animate([{ transform: `translateX(${part.matches(".side") ? -grown : grown}px)` }, {}], timing);
      else if (grown < -1) part.animate([{ opacity: 0 }, {}], timing);
      continue;
    }
    const by = was.left - now.left;
    // The text moves with what it scrolls in, which clips it at the edge.
    if (Math.abs(by) >= 1) (part.matches(".doc-inner") ? part.parentElement! : part).animate([{ transform: `translateX(${by}px)` }, {}], timing);
  }
}
