// The quick-switcher shortcut: one definition, read by the editor that
// listens for it and by every surface that shows it (the switcher hint,
// the Hearth header search). The combination is fixed by the app; the
// label follows the platform modifier the host reports, so the text a
// user reads is the combination that actually opens the switcher here.

/** The combination that opens the quick switcher. */
export const QUICK_SWITCHER_SHORTCUT = { control: true, meta: true, key: "k" } as const;

/** Whether a key event is that combination. Other modifiers disqualify. */
export function isQuickSwitcherShortcut(event: {
  ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; key?: string;
}): boolean {
  return Boolean(
    (event.ctrlKey || event.metaKey) && !event.altKey
    && event.key?.toLowerCase() === QUICK_SWITCHER_SHORTCUT.key,
  );
}

/**
 * The label for the combination on this platform: `Ctrl K` where Control
 * is the modifier, `⌘K` where Command is, `Ctrl/⌘ K` where both work.
 */
export function quickSwitcherShortcutLabel(control: boolean, meta: boolean): string {
  if (control && meta) return "Ctrl/⌘ K";
  if (control) return "Ctrl K";
  if (meta) return "⌘K";
  return "";
}

/**
 * Whether a key event belongs to an IME composition. While composing the
 * input method owns Enter and navigation keys, so nothing may submit or
 * move selection: composing covers `isComposing` and the legacy 229
 * keyCode some browsers still send.
 */
export function isComposingEvent(event: { isComposing?: boolean; keyCode?: number } | null | undefined): boolean {
  return Boolean(event && (event.isComposing || event.keyCode === 229));
}

/** The state a switcher result area is in, for one clear status line. */
export type SwitcherSearchState = "loading" | "empty" | "no-matches" | "error" | "results";

/**
 * Picks the one status line: an unfinished load first (the file list is
 * not ready yet, or a body search for the typed query is still in
 * flight with nothing to show); then a failure with nothing to show;
 * then results; then no matches for a typed query; then the empty
 * state. A failure alongside filename results still shows the results.
 */
export function switcherSearchState(input: {
  pathsReady: boolean; bodyPending: boolean; hasError: boolean; query: string; itemCount: number;
}): SwitcherSearchState {
  if (input.itemCount > 0) return "results";
  // A finished failure with nothing to show is the clearest line, even
  // while the file list is still coming in; a search still in flight
  // keeps the area in its loading state instead.
  if (input.hasError && !input.bodyPending) return "error";
  if (!input.pathsReady || input.bodyPending) return "loading";
  return input.query.trim() ? "no-matches" : "empty";
}

/** The explicit Deep search entry the anchored results offer. */
export type DeepSearchItem = { id: "deep-search"; query: string };

/**
 * The Deep search entry for a typed query, or null when there is nothing
 * to carry over (nothing typed — or a `/` command query, which searches
 * commands, not notes).
 */
export function switcherDeepSearchItem(query: string): DeepSearchItem | null {
  const text = query.trim();
  if (!text || text.startsWith("/")) return null;
  return { id: "deep-search", query: text };
}
