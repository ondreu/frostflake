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
 * Append a card to a Hearth layout. The current shell refuses an append when
 * the new rectangle exceeds the fixed dashboard's row limit; this helper is
 * that rule in executable form so the remove/re-add regression can be pinned.
 */
export function placeAddedCard(
  layout: HearthLayout,
  definition: Pick<HearthCard, "id" | "title" | "template">,
  medium: boolean,
  viewportRows: number,
): AddedCard | null {
  const card = addCardGeometry(layout, definition);
  const rectangles = [...projectCards(layout.cards, medium).values()];
  const requiredRows = Math.max(0, ...rectangles.map((rect) => rect.y + rect.h));
  const rowLimit = !layout.scrollable ? Math.max(requiredRows, viewportRows) : undefined;
  const rect = medium ? card.grid.medium! : card.grid.wide;
  if (rowLimit !== undefined && layout.cards.length && rectangles.length && rect.y + rect.h > rowLimit) return null;
  return { layout: { ...layout, cards: [...layout.cards, card] }, card, scrollableEnabled: false };
}

/** Removal is the inverse append: the entry leaves the layout, the saved source does not. */
export function removeCardFromLayout(layout: HearthLayout, id: string): HearthLayout {
  return { ...layout, cards: layout.cards.filter((entry) => entry.id !== id) };
}
