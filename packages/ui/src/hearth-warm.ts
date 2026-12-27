import { allowedAsks } from "./artifact-permissions.ts";
import { HEARTH_ROW, phoneCards, projectCards } from "./hearth-grid.ts";
import { followed } from "./hearth-link.ts";
import type { HearthCard } from "./hearth-types.ts";

/** A phone shows one card under the other; this many are in or near the first view. */
const PHONE_CARDS = 3;
/** Cards this far below the view start too, in rows. */
const NEAR_ROWS = 5;

/**
 * How many cards will run as soon as Hearth is drawn: those in the first view
 * that the user has allowed to run. It only says how many sandboxes are worth
 * loading early. What may run is decided where it always is, when the card's
 * file has been read.
 */
export function cardsAboutToRun(cards: HearthCard[], view: { vaultKey: string; phone: boolean; medium: boolean; height: number }): number {
  const places = projectCards(cards, view.medium);
  const first = view.phone ? phoneCards(cards).slice(0, PHONE_CARDS)
    : cards.filter((card) => (places.get(card.id)?.y ?? 0) * (HEARTH_ROW + 8) < view.height + NEAR_ROWS * HEARTH_ROW);
  return first.filter((card) => allowedAsks(view.vaultKey, followed(card) ?? `hearth:${card.id}`) !== null).length;
}
