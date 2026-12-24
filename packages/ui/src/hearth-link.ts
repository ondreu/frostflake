// A card may follow an artifact of the vault instead of holding a page of its
// own: then the card runs that file, with the file's permissions and saved data.
import type { HearthCard } from "./hearth-types.ts";

/** The path of the artifact the card follows, or null for a card with its own page. */
export function followed(card: HearthCard): string | null {
  const path = card.follows;
  return typeof path === "string" && /\.artifact\.html$/i.test(path) && !path.includes("\\")
    && !path.split("/").some((part) => !part || part.startsWith(".")) ? path : null;
}

/** What the card's permissions and its run are kept under. */
export const cardArtifact = (card: HearthCard): string => followed(card) ?? `hearth:${card.id}`;
