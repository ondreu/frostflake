import type { HearthCard, HearthGridRect, HearthLayout } from "./hearth-types";

export const EMPTY_HEARTH: HearthLayout = { version: 1, cards: [] };
export const HEARTH_ROW = 43;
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

export function editRect(layout: HearthLayout, id: string, medium: boolean, original: HearthGridRect,
  x: number, y: number, resize: boolean, rowLimit?: number): HearthLayout | null {
  const columns = medium ? MEDIUM : WIDE;
  const mode = medium ? "medium" : "wide";
  const rect = resize ? {
    ...original, w: Math.min(columns - original.x, Math.max(3, original.w + x)),
    h: Math.max(3, Math.min(20, original.h + y)),
  } : {
    ...original, x: Math.min(columns - original.w, Math.max(0, original.x + x)),
    y: Math.min(10_000 - original.h, Math.max(0, original.y + y)),
  };
  if (rect.x === original.x && rect.y === original.y && rect.w === original.w && rect.h === original.h) return layout;
  const neighbors = projectCards(layout.cards.filter((card) => card.id !== id), medium);
  if ([...neighbors.values()].some((other) => overlaps(other, rect)) || (rowLimit !== undefined && rect.y + rect.h > rowLimit)) return null;
  const timestamp = Date.now();
  return { ...layout, cards: layout.cards.map((card) => card.id === id
    ? { ...card, grid: { ...card.grid, [mode]: rect }, gridUpdatedAt: { ...(card.gridUpdatedAt as object), [mode]: timestamp } } : card) };
}

export function addCardGeometry(layout: HearthLayout, card: Pick<HearthCard, "id" | "title" | "template">): HearthCard {
  const phoneOrder = Math.max(-1, ...layout.cards.map((item) => item.phoneOrder)) + 1;
  const place = (medium: boolean, w: number): HearthGridRect => {
    const existing = [...projectCards(layout.cards, medium).values()];
    const gap = Math.max(0, ...existing.map((item) => item.y + item.h));
    for (let y = 0; y <= gap; y++) {
      for (const x of [0, w]) {
        const rect = { x, y, w, h: 4 };
        if (!existing.some((item) => overlaps(item, rect))) return rect;
      }
    }
    return { x: 0, y: gap, w, h: 4 };
  };
  const timestamp = Date.now();
  return { ...card, phoneOrder, phoneUpdatedAt: timestamp, gridUpdatedAt: { wide: timestamp, medium: timestamp }, grid: { wide: place(false, 6), medium: place(true, 4) } };
}
