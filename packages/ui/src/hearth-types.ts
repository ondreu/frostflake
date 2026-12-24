/** One saved rectangle in Hearth's breakpoint grid. */
export interface HearthGridRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Card metadata and independently persisted grid positions. */
export interface HearthCard {
  id: string;
  title: string;
  template?: string;
  grid: {
    wide: HearthGridRect;
    medium?: HearthGridRect;
  };
  /** The artifact of the vault this card follows, as a path; without it the card runs its own page. */
  follows?: string;
  phoneOrder: number;
  gridUpdatedAt?: { wide?: number; medium?: number };
  phoneUpdatedAt?: number;
  /** Forward-compatible layout fields survive a read/write cycle. */
  [key: string]: unknown;
}

/** The versioned, vault-local layout document. */
export interface HearthLayout {
  version: 1;
  cards: HearthCard[];
  scrollable?: boolean;
  /** Forward-compatible layout fields survive a read/write cycle. */
  [key: string]: unknown;
}

/** Null revision means no saved layout exists yet. */
export interface HearthSnapshot {
  layout: HearthLayout;
  revision: string | null;
}
