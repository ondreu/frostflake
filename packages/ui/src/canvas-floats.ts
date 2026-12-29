import type { Rect } from "./canvas";
import { cutout, type Cover } from "./canvas-cutout.ts";
import type { View } from "./canvas-glide";
import type { Float } from "./float-rooms";
import type { FloatBoard } from "./floating";

// The layer beside the board for what has a layer of its own (floating.tsx).
// It moves with the camera in the same step, so nothing lags behind. In it each
// page and video stands where its room is in the card, is cut off where the
// card cuts its room off, and is cut out where another card, a corner or a
// connection dot is over it: those are drawn on the board under this layer.

/** As in canvas.css: the corners of a card, its line, and the shadow under it. */
const CORNER = 10, LINE = 1.5, SHADOW = 1.5;
/** The outline of a chosen card, its corners and dots, and a grip, in screen pixels; a finger gets larger ones. */
const OUTLINE = 2, HANDLE = 12, HANDLE_TOUCH = 18, HANDLE_CORNER = 3, GRIP = 12, GRIP_TOUCH = 18, HOT = 1.3;

type Held = {
  id: string; card: HTMLElement;
  /** Its room, and the part of it that is in sight, from the card's corner in canvas units. */
  room: Rect; seen: Rect;
  /** How round the corners of that part are: top left, top right, bottom right, bottom left. */
  round: number[];
  watch: ResizeObserver; changes: MutationObserver;
};

/** Where the cards are drawn at this moment, in the order they are drawn. */
export type DrawnCards = {
  order: { id: string; group: boolean }[];
  box: (id: string) => Rect | undefined;
  element: (id: string) => HTMLElement | undefined;
};

const meet = (a: Rect, b: Rect): Rect => {
  const [x, y] = [Math.max(a.x, b.x), Math.max(a.y, b.y)];
  return { x, y, width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x), height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y) };
};
const near = (a: number, b: number) => Math.abs(a - b) < 0.75;
const put = (style: CSSStyleDeclaration, values: Record<string, string>) => {
  for (const [name, value] of Object.entries(values)) if (style.getPropertyValue(name) !== value) style.setProperty(name, value);
};
const px = (value: number) => `${Math.round(value * 1000) / 1000}px`;

export class CanvasFloats implements FloatBoard {
  private layer: HTMLElement | null = null;
  private held = new Map<Float, Held | null>();
  private painted: View = { scale: 1, x: 0, y: 0 };
  private cards: DrawnCards | null = null;
  private hovered: string | null = null;

  /** The element of the layer, as React hands it over. */
  readonly attach = (layer: HTMLElement | null) => {
    if (!layer) return;
    this.layer = layer;
    layer.addEventListener("focusin", this.stay);
    for (const float of this.held.keys()) if (float.outer.parentNode !== layer) layer.append(float.outer);
  };
  /** Focus in here never scrolls the layer away from its board. */
  private readonly stay = () => { if (this.layer) this.layer.scrollLeft = this.layer.scrollTop = 0; };

  readonly add = (float: Float) => {
    this.held.set(float, null);
    this.layer?.append(float.outer);
    this.hold(float);
    return () => {
      this.release(float);
      this.held.delete(float);
      float.outer.remove();
    };
  };

  /** The board was moved: the layer stands at `at` on what was painted at `painted`, as the camera does. */
  draw(at: View, painted: View) {
    if (this.layer) this.layer.style.transform = `translate(${at.x}px, ${at.y}px) scale(${at.scale})`;
    if (this.painted === painted) return;
    this.painted = painted;
    this.place();
  }

  /** Cards were drawn, moved or chosen. */
  update(cards: DrawnCards) {
    this.cards = cards;
    this.place();
  }

  /** The card the pointer is on shows its dots. */
  hover(id: string | null) {
    if (this.hovered === id) return;
    this.hovered = id;
    this.place();
  }

  private hold(float: Float) {
    const card = float.room.closest<HTMLElement>(".canvas-node");
    if (!card?.dataset.id) return;
    const measure = () => { this.measure(float); this.place(); };
    const watch = new ResizeObserver(measure);
    const look = () => {
      watch.disconnect();
      // What is above it in the card moves it as well.
      for (let at: Element | null = float.room; at && at !== card; at = at.parentElement) {
        for (let part: Element | null = at; part; part = part.previousElementSibling) watch.observe(part);
      }
    };
    const changes = new MutationObserver(look);
    changes.observe(card, { childList: true, subtree: true });
    card.addEventListener("scroll", measure, { capture: true, passive: true });
    this.held.set(float, { id: card.dataset.id, card, room: { x: 0, y: 0, width: 0, height: 0 }, seen: { x: 0, y: 0, width: 0, height: 0 }, round: [0, 0, 0, 0],
      watch, changes });
    this.scrolls.set(float, measure);
    look();
    measure();
  }
  private scrolls = new Map<Float, () => void>();
  private release(float: Float) {
    const held = this.held.get(float);
    held?.watch.disconnect();
    held?.changes.disconnect();
    held?.card.removeEventListener("scroll", this.scrolls.get(float)!, { capture: true });
    this.scrolls.delete(float);
  }

  private measure(float: Float) {
    const held = this.held.get(float);
    if (!held?.card.isConnected) return;
    const from = held.card.getBoundingClientRect();
    const scale = from.width / parseFloat(held.card.style.width);
    if (!(scale > 0)) return;
    const boxOf = (element: Element, line = false): Rect => {
      const { left, top, width, height } = element.getBoundingClientRect();
      const box = { x: (left - from.left) / scale, y: (top - from.top) / scale, width: width / scale, height: height / scale };
      if (!line) return box;
      const { borderLeftWidth, borderTopWidth, borderRightWidth, borderBottomWidth } = getComputedStyle(element);
      const [l, t, r, b] = [borderLeftWidth, borderTopWidth, borderRightWidth, borderBottomWidth].map(parseFloat);
      return { x: box.x + l, y: box.y + t, width: box.width - l - r, height: box.height - t - b };
    };
    const room = boxOf(float.room);
    let seen = room;
    let inside: Rect | null = null;
    for (let at = float.room.parentElement; at && at !== held.card; at = at.parentElement) {
      if (getComputedStyle(at).overflowY === "visible") continue;
      const box = boxOf(at, true);
      seen = meet(seen, box);
      if (at.classList.contains("canvas-card")) inside = box;
    }
    held.room = room;
    held.seen = seen;
    const [left, top, right, bottom] = !inside ? [false, false, false, false]
      : [near(seen.x, inside.x), near(seen.y, inside.y), near(seen.x + seen.width, inside.x + inside.width), near(seen.y + seen.height, inside.y + inside.height)];
    held.round = [left && top, right && top, right && bottom, left && bottom].map((corner) => (corner ? CORNER - LINE : 0));
  }

  private place() {
    if (!this.layer || !this.cards || !this.held.size) return;
    const { x, y, scale } = this.painted;
    const touch = matchMedia("(pointer: coarse)").matches;
    const narrow = matchMedia("(max-width: 820px)").matches;
    const grips = this.grips(touch);
    for (const [float, held] of this.held) {
      if (!held) continue;
      const box = this.cards.box(held.id);
      const { room, seen } = held;
      // A card being written in covers what it shows otherwise.
      const covered = held.card.classList.contains("editing") && !float.room.closest(".canvas-text-editor");
      const shown = !!box && seen.width > 0 && seen.height > 0 && !covered;
      put(float.outer.style, { visibility: shown ? "inherit" : "hidden" });
      put(float.inner.style, { width: px(room.width), ...(float.outer.classList.contains("fill") ? { height: px(room.height) } : {}) });
      if (!shown) continue;
      const at = { x: x + (box.x + seen.x) * scale, y: y + (box.y + seen.y) * scale, width: seen.width * scale, height: seen.height * scale };
      const cut = cutout(at.width, at.height, [...this.covers(held, box, narrow), ...grips].map((cover) => ({ ...cover, x: cover.x - at.x, y: cover.y - at.y })));
      put(float.outer.style, { left: px(at.x), top: px(at.y), width: px(at.width), height: px(at.height),
        "border-radius": held.round.map((corner) => px(corner * scale)).join(" "), "clip-path": cut ? `path("${cut}")` : "none" });
      put(float.inner.style, { transform: `translate(${px((room.x - seen.x) * scale)}, ${px((room.y - seen.y) * scale)}) scale(${scale})` });
    }
  }

  /** What the board draws over a card: the cards after it, and the dots and corners of any card. */
  private covers(held: Held, own: Rect, narrow: boolean): Cover[] {
    const { x, y, scale } = this.painted;
    const covers: Cover[] = [];
    const size = narrow ? HANDLE_TOUCH : HANDLE;
    const reach = (size * HOT) / scale;
    let after = false;
    for (const { id, group } of this.cards!.order) {
      const itself = id === held.id;
      // Groups, with all that belongs to them, are under every card.
      const box = group ? undefined : this.cards!.box(id);
      if (box && box.x - reach < own.x + own.width && box.x + box.width + reach > own.x && box.y - reach < own.y + own.height && box.y + box.height + reach > own.y) {
        const card = this.cards!.element(id);
        const chosen = !!card && (card.classList.contains("selected") || card.classList.contains("link-target"));
        const at = { x: x + box.x * scale, y: y + box.y * scale, width: box.width * scale, height: box.height * scale };
        if (after) {
          const line = chosen || card?.matches(":focus-visible") ? OUTLINE : 0;
          covers.push({ x: at.x - line, y: at.y - line, width: at.width + 2 * line, height: at.height + line + Math.max(line, SHADOW * scale), radius: CORNER * scale + line });
        }
        if (card && (chosen || id === this.hovered)) for (const part of Array.from(card.children) as HTMLElement[]) {
          const { side, corner } = part.dataset;
          if (!side && !corner) continue;
          const wide = part.classList.contains("hot") ? size * HOT : size;
          const [across, down] = side ? [side === "left" ? 0 : side === "right" ? 1 : 0.5, side === "top" ? 0 : side === "bottom" ? 1 : 0.5]
            : [corner!.endsWith("w") ? 0 : 1, corner!.startsWith("n") ? 0 : 1];
          covers.push({ x: at.x + across * at.width - wide / 2, y: at.y + down * at.height - wide / 2, width: wide, height: wide, radius: side ? wide / 2 : HANDLE_CORNER });
        }
      }
      if (itself) after = true;
    }
    return covers;
  }

  /** The ends of a line that can be taken, which are over every card. */
  private grips(touch: boolean): Cover[] {
    const plane = this.layer!.parentElement?.querySelector(":scope > .canvas-camera > .canvas-plane");
    const size = touch ? GRIP_TOUCH : GRIP;
    return Array.from(plane?.getElementsByClassName("canvas-grip") ?? []).flatMap((grip) => {
      const found = /translate\(([-\d.e]+)[ ,]+([-\d.e]+)\)/.exec(grip.getAttribute("transform") ?? "");
      if (!found) return [];
      const [x, y] = [this.painted.x + Number(found[1]) * this.painted.scale, this.painted.y + Number(found[2]) * this.painted.scale];
      return [{ x: x - size / 2, y: y - size / 2, width: size, height: size, radius: size / 2 }];
    });
  }
}
