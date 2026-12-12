// What the note editor does with a stored draft and a refused save
// (WEX-01/WEX-02, docs/bugs/2026-12-12-web-explore.md). These helpers are
// pure: a host injects the core three-way merge (WASM `merge3` on web, the
// `merge_notes` command on desktop) and the persistent draft store, so the
// decision can be unit-tested without a browser.

/** One unsaved editor draft, kept outside the vault by the host. */
export type NoteDraft = {
  path: string;
  /** The revision the draft was typed against (its base). */
  baseRevision: string;
  /** The base note's full text, so a moved revision can still merge. */
  baseText: string;
  /** The full note text held by the editor when the draft was written. */
  text: string;
  /** When the draft was written, ms since the epoch. */
  time: number;
};

/** The core merge of `ours` onto `theirs` over `base` (pkm_core::merge3). */
export type DraftMerge = { clean: true; text: string } | { clean: false };

export type DraftMergeFn = (base: string, ours: string, theirs: string) => DraftMerge;

/** What a refused save or a reopened draft becomes. */
export type DraftDecision =
  | { action: "restore" }
  | { action: "merged"; text: string }
  | { action: "conflict" }
  | { action: "saved" };

/**
 * Decides a stored draft against the note now on disk: restore when the
 * base still matches, merge when the note moved cleanly, conflict when
 * the edits overlap. `merge` is the host's async core merge.
 */
export async function decideDraftAsync(
  draft: NoteDraft,
  current: { revision: string; source: string },
  merge: (base: string, ours: string, theirs: string) => Promise<DraftMerge>,
): Promise<DraftDecision> {
  if (current.revision === draft.baseRevision) return { action: "restore" };
  if (draft.text === current.source) return { action: "saved" };
  const merged = await merge(draft.baseText, draft.text, current.source);
  return merged.clean ? { action: "merged", text: merged.text } : { action: "conflict" };
}

/**
 * Runs the core merge for one base/mine/theirs triple. The host merge is
 * the only place that knows the texts; this keeps the argument order (and
 * therefore the deterministic side order) in one tested place.
 */
export function mergeDecision(
  base: string,
  ours: string,
  theirs: string,
  merge: DraftMergeFn,
): DraftMerge {
  return merge(base, ours, theirs);
}

/**
 * Decides a stored draft against the note now on disk.
 *
 * - The note is still at the draft's base revision: restore the draft.
 * - The draft already equals the current note: it was saved; nothing to do.
 * - Otherwise three-way merge over the draft's base text: a clean merge
 *   is saved by the caller, an overlap keeps the draft for the banner.
 *
 * `current` is either a revision string or the current snapshot.
 */
export function decideDraft(
  draft: NoteDraft,
  current: string | { revision: string; source: string },
  merge: DraftMergeFn,
): DraftDecision {
  if (typeof current === "string") {
    return current === draft.baseRevision ? { action: "restore" } : { action: "conflict" };
  }
  if (current.revision === draft.baseRevision) return { action: "restore" };
  if (draft.text === current.source) return { action: "saved" };
  const merged = mergeDecision(draft.baseText, draft.text, current.source, merge);
  return merged.clean ? { action: "merged", text: merged.text } : { action: "conflict" };
}

/**
 * The draft for `path`, or null when the stored draft names another note
 * (a switch the host still holds while this note opens).
 */
export function draftForOpen(draft: NoteDraft | null | undefined, path: string): NoteDraft | null {
  return draft && draft.path === path ? draft : null;
}

/**
 * The text the conflict banner holds for a draft: the whole note the
 * editor held, in preference to any fragment list a refused save produced.
 */
export function conflictDraftText(whole: string | null, fragments: string[]): string {
  return whole ?? fragments.join("\n\n");
}
