// The way back on the phone: one history entry for each screen the person
// went through, so Back retraces them one by one and ends on Home. Pure, so
// `node --test` runs it.

export type MobileScreen = {
  view: "list" | "note" | "panel"; panel: string | null; tab: string;
  /** On a note: which step of the open tab's own history it is, so Back opens that note again. */
  doc?: number;
  /** How many screens lie under this one; Home has none. */
  depth: number;
};

export const HOME: MobileScreen = { view: "list", panel: null, tab: "home", depth: 0 };

export type Move = { how: "stay" | "push" | "replace" | "drop"; screen: MobileScreen };

/**
 * The step a note opening makes. A panel (Search) gives its place to the note
 * chosen in it, so Back returns to the screen the panel was opened from; the
 * note that is already under the panel is stepped back to.
 */
export function toNote(now: MobileScreen, doc: number, under: number | undefined): Move {
  const screen = (depth: number): MobileScreen => ({ view: "note", panel: null, tab: now.tab, doc, depth });
  if (now.view === "note") return now.doc === doc ? { how: "stay", screen: now } : { how: "push", screen: screen(now.depth + 1) };
  if (now.view === "list") return { how: "push", screen: screen(now.depth + 1) };
  return under === doc ? { how: "drop", screen: screen(now.depth - 1) } : { how: "replace", screen: screen(now.depth) };
}

/** What the open document was last: its path and its step in the tab's history. */
export type Seen = { path: string | null; step: number; closed: boolean };

/** Tasks, Graph and the like: a page of the app, not a file. It has no steps of its own. */
const isView = (path: string) => !/\.[^/]+$/.test(path);

/**
 * Whether the document changed because another one was opened. A rename gives
 * the open note a new path at the same step, and opens nothing.
 */
export function opened(seen: Seen, path: string | null | undefined, step: number): { seen: Seen; opened: boolean } {
  if (!path) return { seen: { ...seen, closed: seen.path !== null }, opened: false };
  const next = { path, step, closed: false };
  if (seen.path === null) return { seen: next, opened: true };
  return { seen: next, opened: seen.closed || isView(seen.path) || isView(path) ? seen.path !== path : seen.step !== step };
}
