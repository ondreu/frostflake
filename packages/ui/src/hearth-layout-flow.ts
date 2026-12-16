import { addCardGeometry, projectCards } from "./hearth-grid.ts";
import type { HearthCard, HearthLayout } from "./hearth-types.ts";

/** Absolute grid cap; a card can never be placed beyond it. */
export const HEARTH_MAX_ROWS = 10_000;

export type AddedCard = {
  layout: HearthLayout;
  card: HearthCard;
  /** A fixed dashboard had to become scrollable for the new card to stay reachable. */
  scrollableEnabled: boolean;
};

/**
 * Append a card to a Hearth layout. A fixed dashboard that has run out of
 * visible rows becomes scrollable so the card is reachable; the "full" error
 * is reserved for the absolute grid cap, never for a viewport-sized count.
 */
export function placeAddedCard(
  layout: HearthLayout,
  definition: Pick<HearthCard, "id" | "title" | "template">,
  medium: boolean,
  viewportRows: number,
): AddedCard | null {
  const card = addCardGeometry(layout, definition);
  const cards = [...layout.cards, card];
  const rectangles = [...projectCards(cards, medium).values()];
  const requiredRows = Math.max(0, ...rectangles.map((rect) => rect.y + rect.h));
  const rect = medium ? card.grid.medium! : card.grid.wide;
  if (rect.y + rect.h > HEARTH_MAX_ROWS || requiredRows > HEARTH_MAX_ROWS) return null;
  const scrollableEnabled = !layout.scrollable && requiredRows > viewportRows;
  return {
    layout: { ...layout, cards, ...(scrollableEnabled ? { scrollable: true } : {}) },
    card,
    scrollableEnabled,
  };
}

/** Removal is the inverse append: the entry leaves the layout, the saved source does not. */
export function removeCardFromLayout(layout: HearthLayout, id: string): HearthLayout {
  return { ...layout, cards: layout.cards.filter((entry) => entry.id !== id) };
}
