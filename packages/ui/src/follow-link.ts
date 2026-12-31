import { createContext } from "react";
import type { Anchor } from "./preview";

/**
 * Follows a link as it is written: finds what it names, as seen from the note
 * it stands in, and hands the found path to `open`. What is not found is said.
 */
export type FollowLink = (target: string, from: string | undefined, open: (path: string, anchor?: Anchor) => void) => void;

/** Null where nothing opens (a picture of a note, a preview). */
export const FollowLink = createContext<FollowLink | null>(null);

/** The note a link stands in, when that is not the one in the middle: its row in a base, or the note beside. */
export const linksFrom = (element: Element): string | undefined => {
  const place = element.closest<HTMLElement>("[data-links-from], .base-view [data-path]");
  return place?.dataset.linksFrom ?? place?.dataset.path;
};

/** Offers to make the note a link names, when the vault has none: `open` gets it. Null where nothing can be made. */
export const OfferNote = createContext<FollowLink | null>(null);
