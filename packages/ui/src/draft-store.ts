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
  /**
   * Source-view replacement, when this record holds one instead of the
   * whole-note text the live-preview editor stores. Kept in the same host
   * draft store desktop and web already use; see `sourceDraftKey`.
   */
  source?: SourceDraftPayload;
};

/** The unsaved replacement typed in Source view for one note. */
export type SourceDraftPayload = {
  /** Character offsets into `visibleSource` when the draft was written. */
  start: number;
  end: number;
  replacement: string;
  /** The revision the replacement was typed against. */
  baseRevision: string;
};

/**
 * Key of the Source-view replacement in the host draft store. One draft per
 * note path is the host contract, so the replacement gets a distinct key;
 * NUL cannot occur in a vault-relative path and keeps the two editors from
 * overwriting each other's drafts for the same note.
 */
export function sourceDraftKey(notePath: string): string {
  return `${notePath}\u0000source`;
}

/**
 * Key of a draft that waits for the user's answer: its text overlaps what
 * the file holds now. It has its own place, so neither a save nor a newer
 * draft of the same note takes it away before it is answered.
 */
export function unansweredDraftKey(notePath: string): string {
  return `${notePath}\u0000unanswered`;
}

/** Packs a Source-view replacement into the host's `NoteDraft` record. */
export function makeSourceDraft(
  notePath: string,
  revision: string,
  payload: SourceDraftPayload,
  time: number,
): NoteDraft {
  return {
    path: sourceDraftKey(notePath), baseRevision: revision,
    baseText: "", text: payload.replacement, time, source: payload,
  };
}

/**
 * Restores a stored Source replacement only when it belongs to this note,
 * was typed against the note's current revision, and its range still fits.
 * Anything else is a conflict: the stale draft is invalidated rather than
 * applied to bytes it was never typed against.
 */
export function sourceDraftForOpen(
  stored: NoteDraft | null | undefined,
  notePath: string,
  revision: string,
  sourceLength: number,
): SourceDraftPayload | null {
  const payload = stored?.source;
  if (!payload || stored.path !== sourceDraftKey(notePath)) return null;
  if (payload.baseRevision !== revision) return null;
  if (!Number.isInteger(payload.start) || !Number.isInteger(payload.end)) return null;
  if (payload.start < 0 || payload.end < payload.start || payload.end > sourceLength) return null;
  return payload;
}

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
  if (isStaleDraft(draft, current.source)) return { action: "saved" };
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
 * Serialises draft-store writes behind a save generation (the stale-draft
 * resurrection fix, gate c8): every successful save (or conflict answer)
 * clears the store AND bumps the generation; a put queued before the
 * clear carries the old generation and is dropped when it runs, so a
 * mid-typing snapshot can never land after its own save cleared it.
 * `enqueueClear` is the tombstone write: it removes the stored record
 * (and, on hosts that keep one, leaves a cleared marker the reopen check
 * honours). A put enqueued after the clear gets the new generation and
 * is the only thing that may land.
 */
export class DraftQueue {
  private chain: Promise<unknown> = Promise.resolve();
  private gen = 0;
  /**
   * Logical clock for stamps assigned when an operation EXECUTES (not
   * when it is enqueued). A post-clear put must always carry a stamp
   * strictly newer than the tombstone written by that clear, even when
   * IPC is slow or both happen in the same millisecond; see gate-nlt.
   */
  /** The next strict stamp, monotonic even inside one millisecond. */
  nextStamp(): number {
    return nextDraftStamp();
  }

  /** The generation a new put belongs to right now. */
  generationOf(_draft: NoteDraft): number {
    return this.gen;
  }

  /** Queues a put at the current generation; dropped if a clear intervenes. */
  enqueuePut(draft: NoteDraft, put: (draft: NoteDraft) => Promise<void>): void {
    this.enqueuePutAt(this.gen, draft, put);
  }

  /** Queues a put stamped with `generation`; dropped unless it is still current. */
  enqueuePutAt(generation: number, draft: NoteDraft, put: (draft: NoteDraft) => Promise<void>): void {
    this.chain = this.chain.then(async () => {
      if (generation !== this.gen) return;
      try {
        // Stamp at execution: the draft lands with a time newer than any
        // tombstone that already ran, so a post-save edit is never
        // discarded as stale on the next open (gate-nlt).
        await put({ ...draft, time: this.nextStamp() });
      } catch {
        // Best-effort safety net (see rich-editor writeDraftSoon).
      }
    });
  }

  /** Bumps the generation and queues the tombstone clear behind earlier puts. */
  enqueueClear(clear: (clearedAt: number) => Promise<void>): void {
    this.gen += 1;
    this.chain = this.chain.then(async () => {
      try {
        await clear(this.nextStamp());
      } catch {
        // A leftover record is reconciled on the next open.
      }
    });
  }

  /** Resolves when every queued write has settled. */
  drain(): Promise<unknown> {
    return this.chain;
  }
}

/**
 * Whether a stored draft carrying a clear tombstone is stale history: it
 * was written before the last successful save cleared drafts for its
 * note, so its text is an ancestor state, never unsaved work (gate c8).
 */
export function isTombstoned(draft: NoteDraft, clearedAt: number | null | undefined): boolean {
  return clearedAt !== null && clearedAt !== undefined && draft.time < clearedAt;
}

/**
 * Whether a stored draft is stale history rather than unsaved work: its
 * text is the current note's own text or an ancestor of it (the current
 * source starts with the draft's text, or the draft's text equals a
 * state the note passed through). A stale draft is discarded on open,
 * never restored and never merged - that is the gate-c8 resurrection,
 * where a "$$"-only pre-save snapshot restored over a file reset to the
 * original base.
 */
export function isStaleDraft(draft: NoteDraft, currentSource: string): boolean {
  if (draft.text === currentSource) return true;
  // Trailing-newline-only difference: the autosave saved this very text
  // (held text ends with the note's final newline; the saved source may
  // not round-trip it identically in every editor path).
  if (draft.text.replace(/\n+$/, "") === currentSource.replace(/\n+$/, "")) return true;
  if (draft.text !== draft.baseText && currentSource.startsWith(draft.text)) return true;
  if (currentSource === draft.baseText && draft.text !== draft.baseText) {
    // The file sits at the draft's base: the draft is either genuine
    // unsaved work (newer than any save) or a pre-save snapshot. The
    // generation gate in DraftQueue is what separates them; this pure
    // check only fires on the text relations above.
    return false;
  }
  return false;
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
  if (typeof current !== "string" && isStaleDraft(draft, current.source)) return { action: "saved" };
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
/**
 * A fragment the save path could not map that is only Markdown punctuation
 * (a bare "-", "> ", "- [ ] ") is syntax, not the user's unsaved words.
 * Reporting it as "Your text was not saved: -" is a false alarm.
 */
export function isMarkerOnlyLostText(text: string): boolean {
  const value = text.trim();
  if (value.length === 0 || value.length > 16) return false;
  return /^[>+\-*#\[\]!.\s\d]+$/.test(value) && /[>+\-*#\[\]!.]/.test(value);
}

/**
 * The text the conflict banner holds for a draft: the whole note the
 * editor held, in preference to any fragment list a refused save produced.
 */
export function conflictDraftText(whole: string | null, fragments: string[]): string {
  return whole ?? fragments.join("\n\n");
}

// ---- Unload-safe close draft (V9R-02) ------------------------------------
// The normal draft write goes through the host's IndexedDB/Tauri IPC queue,
// which is async and can die with a tab or window that closes inside the
// 1 s autosave debounce. A close event therefore also writes one small copy
// to localStorage, which is synchronous in the browser and in every WebView
// that hosts the shared UI (web, Linux desktop, Android). The next open
// reads it through the same draft decision as any other stored draft.
// localStorage is shared by every vault of one origin: the key is scoped by
// the vaultKey the host already passes to the editor (the same identity used
// for the draft store, hearth and conflict-working records). Without a
// stable vault id nothing is written or read - a cross-vault restore is
// worse than losing a last sentence.

const CLOSE_DRAFT_PREFIX = "frostflake.editor.close-draft:";
let lastStamp = 0;

/** A stamp newer than any earlier draft write or tombstone in this session. */
export function nextDraftStamp(): number {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return lastStamp;
}

/** Null when the host exposed no stable vault id: no copy is kept at all. */
export function closeDraftKey(vaultKey: string | undefined, path: string): string | null {
  if (!vaultKey) return null;
  return `${CLOSE_DRAFT_PREFIX}${encodeURIComponent(vaultKey)}\u0000${path}`;
}

function closeStorage(): Storage | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; }
  catch { return null; }
}

/**
 * The draft a close event must persist. `heldText` is the editor's own
 * reconstruction from byte ranges, so a note with no pending edit or an
 * unreconstructable one gets no draft: nothing is written outside the
 * edited range and the merge/conflict path keeps its existing contract.
 */
export function closeDraftFor(
  base: { path: string; revision: string; source: string } | null,
  heldText: string | null,
  time: number,
): NoteDraft | null {
  if (!base || heldText === null || heldText === base.source) return null;
  return { path: base.path, baseRevision: base.revision, baseText: base.source, text: heldText, time };
}

let copiesLast = true;

/**
 * This page's storage ends with its tab (a private session): a close copy still
 * helps while the tab is open, but it is no reason to let the tab go unasked.
 */
export function closeCopiesEndWithTab(): void { copiesLast = false; }

/** Writes synchronously (no queue, no await) so the copy survives unload. True when it does. */
export function putCloseDraft(draft: NoteDraft, vaultKey?: string): boolean {
  const key = closeDraftKey(vaultKey, draft.path);
  if (!key) return false;
  const storage = closeStorage();
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(draft));
    return copiesLast;
  } catch {
    return false;
  }
}

/** Reads the close copy. It is removed only by a successful save/answer. */
export function readCloseDraft(path: string, vaultKey?: string): NoteDraft | null {
  const key = closeDraftKey(vaultKey, path);
  if (!key) return null;
  const storage = closeStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const draft = JSON.parse(raw) as NoteDraft | null;
    if (!draft || draft.path !== path || typeof draft.text !== "string"
      || typeof draft.baseText !== "string" || typeof draft.baseRevision !== "string"
      || typeof draft.time !== "number") return null;
    return draft;
  } catch {
    return null;
  }
}

/** Drops the close copy once the note is saved or the conflict is answered. */
export function clearCloseDraft(path: string, vaultKey?: string): void {
  const key = closeDraftKey(vaultKey, path);
  if (!key) return;
  const storage = closeStorage();
  if (!storage) return;
  try { storage.removeItem(key); } catch { /* best effort */ }
}