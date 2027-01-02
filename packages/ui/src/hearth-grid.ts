import type { HearthCard, HearthGridRect, HearthLayout } from "./hearth-types";

export const EMPTY_HEARTH: HearthLayout = { version: 1, cards: [] };
export const HEARTH_ROW = 52;
const WIDE = 12;
const MEDIUM = 8;

export function phoneCards(cards: HearthCard[]): HearthCard[] {
  return [...cards].sort((a, b) => a.phoneOrder - b.phoneOrder || a.id.localeCompare(b.id));
}

export function movePhoneCard(layout: HearthLayout, id: string, delta: number): HearthLayout {
  const cards = phoneCards(layout.cards);
  const at = cards.findIndex((card) => card.id === id);
  const next = at + delta;
  if (at < 0 || next < 0 || next >= cards.length) return layout;
  cards.splice(next, 0, cards.splice(at, 1)[0]);
  const order = new Map(cards.map((card, index) => [card.id, index]));
  const timestamp = Date.now();
  return { ...layout, cards: layout.cards.map((card) => {
    const phoneOrder = order.get(card.id)!;
    return card.phoneOrder === phoneOrder ? card : { ...card, phoneOrder, phoneUpdatedAt: timestamp };
  }) };
}

function overlaps(a: HearthGridRect, b: HearthGridRect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function position(card: HearthCard, medium: boolean): HearthGridRect {
  const { wide, medium: preferred } = card.grid;
  if (!medium) return wide;
  if (preferred) return preferred;
  const w = Math.max(1, Math.round(wide.w * MEDIUM / WIDE));
  return { ...wide, x: Math.min(MEDIUM - w, Math.round(wide.x * MEDIUM / WIDE)), w };
}

/** Resolve collisions from resized workspaces or sync without altering saved positions. */
export function projectCards(cards: HearthCard[], medium: boolean): Map<string, HearthGridRect> {
  const positions = new Map<string, HearthGridRect>();
  const source = cards.map((card) => ({ card, rect: position(card, medium) }));
  source.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x || a.card.id.localeCompare(b.card.id));
  for (const { card, rect } of source) {
    let next = rect;
    for (let hit = [...positions.values()].find((item) => overlaps(item, next)); hit;
      hit = [...positions.values()].find((item) => overlaps(item, next))) {
      next = { ...next, y: hit.y + hit.h };
    }
    positions.set(card.id, next);
  }
  return positions;
}

/** The place of every card, by card id. */
export type Places = Map<string, HearthGridRect>;

const same = (a: HearthGridRect, b: HearthGridRect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
const bottomOf = (places: Iterable<HearthGridRect>) => Math.max(0, ...Array.from(places, (rect) => rect.y + rect.h));
/** A column is about half as wide again as a row is high. */
const far = (a: HearthGridRect, b: HearthGridRect) => Math.hypot((a.x + a.w - b.x - b.w) * 1.5, a.y + a.h - b.y - b.h);
/** What a row the dashboard has to grow by is worth, measured in rows of the way to a better place. */
const GROWTH = 1.5;

/** The others make room downwards, or upwards into the space the card left. */
function push(others: [string, HearthGridRect][], id: string, rect: HearthGridRect, up: boolean): Places | null {
  const placed: Places = new Map([[id, rect]]);
  const order = [...others].sort(([one, a], [two, b]) => (up ? b.y + b.h - a.y - a.h : a.y - b.y) || a.x - b.x || one.localeCompare(two));
  for (const [other, from] of order) {
    let next = from;
    for (let hit; (hit = [...placed.values()].find((item) => overlaps(item, next)));) {
      next = { ...next, y: up ? hit.y - next.h : hit.y + hit.h };
      if (next.y < 0) return null;
    }
    placed.set(other, next);
  }
  return placed;
}

/** Only the cards in the way move, each to the nearest free space: two cards change places. */
function swap(others: [string, HearthGridRect][], id: string, rect: HearthGridRect, columns: number, rows: number): Places | null {
  const placed: Places = new Map([[id, rect]]);
  const inWay = others.filter(([, other]) => overlaps(other, rect));
  for (const [other, from] of others) if (!overlaps(from, rect)) placed.set(other, from);
  for (const [other, from] of inWay.sort(([, a], [, b]) => b.w * b.h - a.w * a.h || a.y - b.y || a.x - b.x)) {
    let best: HearthGridRect | null = null;
    for (let y = 0; y + from.h <= rows; y++) for (let x = 0; x + from.w <= columns; x++) {
      const next = { ...from, x, y };
      if ((!best || far(next, from) < far(best, from)) && ![...placed.values()].some((item) => overlaps(item, next))) best = next;
    }
    if (!best) return null;
    placed.set(other, best);
  }
  return placed;
}

type Arranged = { places: Places; growth: number };

/** Puts one card at `rect` and lets the others move aside; null when they do not fit above `rowLimit`. */
function arrange(base: Places, id: string, rect: HearthGridRect, columns: number, rowLimit = 10_000): Arranged | null {
  if (rect.y + rect.h > rowLimit) return null;
  const others = [...base].filter(([other]) => other !== id);
  const enough = Math.max(bottomOf(base.values()), rect.y + rect.h);
  let best: (Arranged & { moved: number }) | null = null;
  // In the order of preference when two ways are equally good.
  for (const places of [push(others, id, rect, false), push(others, id, rect, true), swap(others, id, rect, columns, Math.min(rowLimit, enough))]) {
    if (!places) continue;
    const bottom = bottomOf(places.values());
    if (bottom > rowLimit) continue;
    const growth = Math.max(0, bottom - enough);
    const moved = others.reduce((sum, [other, from]) => sum + far(places.get(other)!, from), 0);
    if (!best || growth < best.growth || (growth === best.growth && moved < best.moved)) best = { places, growth, moved };
  }
  return best;
}

function sizes(base: Places, id: string, medium: boolean, rowLimit?: number) {
  const from = base.get(id)!, columns = medium ? MEDIUM : WIDE;
  const below = bottomOf([...base].filter(([other]) => other !== id).map(([, rect]) => rect));
  return { from, columns,
    // Nothing is gained by a card far below all others.
    maxY: rowLimit === undefined ? Math.min(10_000 - from.h, Math.max(below, from.y)) : Math.max(from.y, rowLimit - from.h),
    minW: Math.min(3, from.w), maxW: columns - from.x, minH: Math.min(3, from.h), maxH: Math.max(20, from.h) };
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/**
 * Where a card lands when it is held over `wanted`, with the others moved
 * aside. There is always an answer: the nearest place that works, at worst
 * the one it came from.
 */
export function placeCard(base: Places, id: string, medium: boolean, wanted: HearthGridRect, resize: boolean, rowLimit?: number): Places {
  const { from, columns, maxY, minW, maxW, minH, maxH } = sizes(base, id, medium, rowLimit);
  const goal = resize ? { ...from, w: clamp(wanted.w, minW, maxW), h: clamp(wanted.h, minH, maxH) }
    : { ...from, x: clamp(wanted.x, 0, columns - from.w), y: clamp(wanted.y, 0, maxY) };
  const options: HearthGridRect[] = [];
  if (resize) for (let w = minW; w <= maxW; w++) for (let h = minH; h <= maxH; h++) options.push({ ...from, w, h });
  else for (let x = 0; x + from.w <= columns; x++) for (let y = 0; y <= maxY; y++) options.push({ ...from, x, y });
  let best = base, cost = Infinity;
  for (const rect of options.sort((a, b) => far(a, goal) - far(b, goal) || far(b, from) - far(a, from))) {
    const way = far(rect, goal);
    if (way >= cost) break;
    const found = same(rect, from) ? { places: base, growth: 0 } : arrange(base, id, rect, columns, rowLimit);
    // A size is what the person asks for; a place half over two cards is only on the way to a better one.
    const total = found ? way + (resize ? 0 : found.growth * GROWTH) : Infinity;
    if (found && total < cost) { best = found.places; cost = total; }
  }
  return best;
}

/** Whether a card may be put down: it moved, and the dashboard is still the one it was lifted from. A change from elsewhere stays. */
export function mayPutDown(start: HearthLayout, current: HearthLayout, next: HearthLayout): boolean {
  return next !== start && start === current;
}

/** One press of an arrow key: the next place or size in that direction that works. Null: there is none. */
export function stepCard(base: Places, id: string, medium: boolean, current: HearthGridRect, x: number, y: number, resize: boolean, rowLimit?: number): Places | null {
  const { from, columns, maxY, minW, maxW, minH, maxH } = sizes(base, id, medium, rowLimit);
  let possible: Places | null = null;
  for (let step = 1; ; step++) {
    const rect = resize ? { ...current, w: current.w + x * step, h: current.h + y * step } : { ...current, x: current.x + x * step, y: current.y + y * step };
    if (resize ? rect.w < minW || rect.w > maxW || rect.h < minH || rect.h > maxH : rect.x < 0 || rect.x + rect.w > columns || rect.y < 0 || rect.y > maxY) return possible;
    const found = same(rect, from) ? { places: base, growth: 0 } : arrange(base, id, rect, columns, rowLimit);
    if (found && (resize || !found.growth)) return found.places;
    possible ??= found?.places ?? null;
  }
}

/** Saves places as they were shown. Cards that stay where they are saved keep their entry as it is. */
export function layoutWithPlaces(layout: HearthLayout, base: Places, places: Places, medium: boolean): HearthLayout {
  if ([...places].every(([id, rect]) => same(rect, base.get(id)!))) return layout;
  const mode = medium ? "medium" : "wide", timestamp = Date.now();
  return { ...layout, cards: layout.cards.map((card) => {
    const { x, y, w, h } = places.get(card.id)!, saved = position(card, medium);
    return same(places.get(card.id)!, saved) ? card
      : { ...card, grid: { ...card.grid, [mode]: { ...saved, x, y, w, h } }, gridUpdatedAt: { ...(card.gridUpdatedAt as object), [mode]: timestamp } };
  }) };
}

export function addCardGeometry(layout: HearthLayout, card: Pick<HearthCard, "id" | "title" | "template">): HearthCard {
  const phoneOrder = Math.max(-1, ...layout.cards.map((item) => item.phoneOrder)) + 1;
  // Six weeks and the chosen day need more than the usual height, and a picture a little more.
  const h = card.template === "month" ? 6 : /^(?:snowflake|valley|constellation|snow-globe|breathe)$/.test(card.template ?? "") ? 5 : 4;
  const place = (medium: boolean, w: number): HearthGridRect => {
    const existing = [...projectCards(layout.cards, medium).values()];
    const gap = Math.max(0, ...existing.map((item) => item.y + item.h));
    for (let y = 0; y <= gap; y++) {
      for (const x of [0, w]) {
        const rect = { x, y, w, h };
        if (!existing.some((item) => overlaps(item, rect))) return rect;
      }
    }
    return { x: 0, y: gap, w, h };
  };
  const timestamp = Date.now();
  return { ...card, phoneOrder, phoneUpdatedAt: timestamp, gridUpdatedAt: { wide: timestamp, medium: timestamp }, grid: { wide: place(false, 6), medium: place(true, 4) } };
}
