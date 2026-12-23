// The way back on the phone: one history entry for each screen the person
// went through, so Back retraces them one by one and ends on Home. Pure, so
// `node --test` runs it.

export type MobileScreen = {
  view: "list" | "note" | "panel"; panel: string | null; tab: string;
  /** On a note: its path, so Back opens that note again. */
  doc?: string;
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
export function toNote(now: MobileScreen, doc: string, under: string | undefined): Move {
  const screen = (depth: number): MobileScreen => ({ view: "note", panel: null, tab: now.tab, doc, depth });
  if (now.view === "note") return now.doc === doc ? { how: "stay", screen: now } : { how: "push", screen: screen(now.depth + 1) };
  if (now.view === "list") return { how: "push", screen: screen(now.depth + 1) };
  return under === doc ? { how: "drop", screen: screen(now.depth - 1) } : { how: "replace", screen: screen(now.depth) };
}

/** What the open document was last: its path, and which tab and step of that tab's history it is in. */
export type Seen = { path: string | null; place: string; closed: boolean };

/** Tasks, Graph and the like: a page of the app, not a file. It has no steps of its own. */
const isView = (path: string) => !/\.[^/]+$/.test(path);

/**
 * What happened to the open document: another one was opened, or it was
 * renamed. A rename gives it a new path in the same place, and opens nothing.
 */
export function opened(seen: Seen, path: string | null | undefined, place: string): { seen: Seen; what: "same" | "opened" | "renamed" } {
  if (!path) return { seen: { ...seen, closed: seen.path !== null }, what: "same" };
  const next = { path, place, closed: false };
  if (seen.path === path) return { seen: next, what: "same" };
  return { seen: next, what: seen.path !== null && !seen.closed && !isView(seen.path) && !isView(path) && seen.place === place ? "renamed" : "opened" };
}
