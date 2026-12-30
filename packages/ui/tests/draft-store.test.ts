// The editor's draft/conflict decision helpers (draft-store.ts): what a
// refused save or a reopened note with a stored draft should do. The merge
// itself is the core's; a host injects it (WASM merge3 on web, the
// merge_notes command on desktop), and these tests pass a fake that follows
// the real merge's contract: clean merges combine disjoint edits, an
// overlap conflicts.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as draftStore from "../src/draft-store.ts";
import {
  conflictDraftText, decideDraft, decideDraftAsync, DraftQueue, draftForOpen, isTombstoned, mergeDecision,
  type DraftMerge, type NoteDraft,
} from "../src/draft-store.ts";

const BASE = "First line.\n\nSecond line.\n";

// A stand-in with the core merge's contract for these cases: edits on
// different lines combine; edits to the same line conflict.
function fakeMerge(base: string, ours: string, theirs: string): DraftMerge {
  const split = (text: string) => text.split("\n");
  const b = split(base), o = split(ours), t = split(theirs);
  const merged = b.map((line, i) => {
    if (o[i] === t[i]) return o[i];
    if (o[i] === line) return t[i];
    if (t[i] === line) return o[i];
    return null;
  });
  return merged.includes(null) ? { clean: false } : { clean: true, text: merged.join("\n") };
}

test("a draft whose base revision still matches restores as-is", () => {
  const draft = { path: "Note.md", baseRevision: "rev-a", baseText: BASE, text: "Mine.\n", time: 3 };
  assert.deepEqual(decideDraft(draft, "rev-a", fakeMerge), { action: "restore" });
});

test("a draft over a moved base merges cleanly when the edits are disjoint", () => {
  const draft = { path: "Note.md", baseRevision: "rev-a", baseText: BASE, text: "First line, mine.\n\nSecond line.\n", time: 3 };
  const current = { revision: "rev-b", source: "First line.\n\nSecond line, theirs.\n" };
  assert.deepEqual(decideDraft(draft, current, fakeMerge), {
    action: "merged",
    text: "First line, mine.\n\nSecond line, theirs.\n",
  });
});

test("a draft over a moved base with overlapping edits keeps the draft for the banner", () => {
  const draft = { path: "Note.md", baseRevision: "rev-a", baseText: BASE, text: "First line, mine.\n\nSecond line.\n", time: 3 };
  const current = { revision: "rev-b", source: "First line, theirs.\n\nSecond line.\n" };
  assert.deepEqual(decideDraft(draft, current, fakeMerge), { action: "conflict" });
});

test("a draft that equals the current note is already saved, not a conflict", () => {
  const draft = { path: "Note.md", baseRevision: "rev-a", baseText: BASE, text: "Same.\n", time: 3 };
  const current = { revision: "rev-b", source: "Same.\n" };
  assert.deepEqual(decideDraft(draft, current, fakeMerge), { action: "saved" });
});

test("mergeDecision carries base, mine, and theirs to the merge", () => {
  const calls: [string, string, string][] = [];
  const merge = (base: string, ours: string, theirs: string): DraftMerge => {
    calls.push([base, ours, theirs]);
    return { clean: false };
  };
  assert.deepEqual(mergeDecision("base", "mine", "theirs", merge), { clean: false });
  assert.deepEqual(calls, [["base", "mine", "theirs"]]);
});

test("a Markdown marker fragment is not unsaved user text", () => {
  for (const text of ["-", "- [ ] ", "> ", "#", "**", "1. "]) {
    assert.equal(draftStore.isMarkerOnlyLostText(text), true, text);
  }
  for (const text of ["", "- [ ] Bread", "Milk", "42", "a-b", "  hello  "]) {
    assert.equal(draftStore.isMarkerOnlyLostText(text), false, text);
  }
});

test("conflictDraftText prefers the draft's full text over fragments", () => {
  // The banner shows both versions: the draft is the whole note the editor
  // held, never a joined fragment of lost pieces.
  assert.equal(conflictDraftText("whole note\n", ["fragment"]), "whole note\n");
  assert.equal(conflictDraftText(null, ["a", "b"]), "a\n\nb");
});

test("draftForOpen only offers a draft for the note being opened", () => {
  const draft = { path: "Other.md", baseRevision: "rev-a", baseText: "", text: "x", time: 1 };
  assert.equal(draftForOpen(draft, "Note.md"), null);
  assert.equal(draftForOpen(draft, "Other.md"), draft);
  assert.equal(draftForOpen(null, "Note.md"), null);
  assert.equal(draftForOpen(undefined, "Note.md"), null);
});

test("stale draft: a pre-save snapshot over a reset base is tombstoned, never restored", async () => {
  // The gate-c8 resurrection: type "$$" (draft written at t=5), save the
  // full text (clear tombstones at t=10), then the file is reset
  // externally to the ORIGINAL base. The old "$$"-only snapshot predates
  // the tombstone, so the reopen check discards it (this is what
  // openDraft does with host.draftTombstone before deciding).
  const draft: NoteDraft = {
    path: "Data/Pending structure.md", baseRevision: "rev-base",
    baseText: BASE, text: BASE + "$$\n", time: 5,
  };
  assert.equal(isTombstoned(draft, 10), true, "the pre-save snapshot predates the save's tombstone");
  // And if it somehow has no tombstone, it is still an ancestor of the
  // saved state the note passed through: decideDraftAsync must not merge
  // it silently over a later saved state.
  const later = { revision: "rev-saved", source: BASE + "$$\ny2typed\n" };
  const outcome = await decideDraftAsync(draft, later, async () => ({ clean: true, text: "merged" }));
  assert.equal(outcome.action, "saved", "an ancestor snapshot over its own saved descendant is discarded");
});

test("stale draft: a post-clear snapshot over a reset base is new work, bannered not merged", async () => {
  // Typed AFTER the save (new generation, time after the tombstone) over
  // the reset base: genuine unsaved work. Over its own base it restores;
  // the generation gate is what kept it from being the old snapshot.
  const draft: NoteDraft = {
    path: "Data/Pending structure.md", baseRevision: "rev-base",
    baseText: BASE, text: BASE + "new work\n", time: 15,
  };
  assert.equal(isTombstoned(draft, 10), false);
  const current = { revision: "rev-base", source: BASE };
  const outcome = await decideDraftAsync(draft, current, async () => ({ clean: false }));
  assert.deepEqual(outcome, { action: "restore" });
});

test("a genuine crash draft still restores over an unchanged base", async () => {
  // No save intervened: draft typed over rev-base, file still at rev-base,
  // draft text is NEWER work never saved. This is the WEX-02 case and
  // must keep restoring.
  const draft = {
    path: "Note.md", baseRevision: "rev-a", baseText: BASE,
    text: "First line. UNSAVED\n\nSecond line.\n", time: 11,
  };
  const current = { revision: "rev-a", source: BASE };
  const outcome = await decideDraftAsync(draft, current, async () => ({ clean: false }));
  assert.deepEqual(outcome, { action: "restore" });
});

test("draft queue: a write queued before a clear can never store after it", async () => {
  // Simulates writeDraftSoon/clearDraft ordering: put(A) queued, clear(),
  // put(B) queued after a new keystroke. The queue must end empty (B was
  // typed after the save against the NEW base, so it is kept only if its
  // generation is current; A must never land).
  const q = new DraftQueue();
  const a: NoteDraft = { path: "N.md", baseRevision: "r1", baseText: BASE, text: "A\n", time: 1 };
  const b: NoteDraft = { path: "N.md", baseRevision: "r2", baseText: BASE + "saved\n", text: "B\n", time: 2 };
  const stored: NoteDraft[] = [];
  const put = async (d: NoteDraft) => { stored.push(d); };
  const clear = async () => { stored.length = 0; };
  q.enqueuePut(a, put);
  q.enqueueClear(clear);
  q.enqueuePut(b, put);
  await q.drain();
  assert.deepEqual(stored.map((d) => d.text), ["B\n"], "the pre-clear snapshot A never lands; only post-clear B does");
  // And a put with a stale generation after a clear is dropped entirely.
  const q2 = new DraftQueue();
  const stored2: NoteDraft[] = [];
  const gen = q2.generationOf(a);
  q2.enqueueClear(clear);
  q2.enqueuePutAt(gen, a, async (d: NoteDraft) => { stored2.push(d); });
  await q2.drain();
  assert.deepEqual(stored2, [], "a stale-generation put after a clear is dropped");
});

test("tombstone: a draft predating the last clear is stale, a newer one is not", () => {
  const draft: NoteDraft = { path: "N.md", baseRevision: "r1", baseText: BASE, text: "$$\n", time: 5 };
  assert.equal(isTombstoned(draft, 10), true, "written before the save's clear: stale history");
  assert.equal(isTombstoned(draft, 3), false, "written after the clear: new unsaved work");
  assert.equal(isTombstoned(draft, null), false, "never cleared: not tombstoned");
  assert.equal(isTombstoned(draft, undefined), false);
});

test("a post-clear draft landing after a slow clear is never tombstoned (desktop truncation)", async () => {
  // The gate-nlt desktop failure: typing continues while the autosave's
  // clear is queued behind slow Tauri IPC. The newest draft is enqueued
  // after the clear (so its generation is current and it DOES land), but
  // the tombstone is written when the clear executes - later than the
  // draft's enqueue time. On restart the draft looks older than the
  // tombstone and is discarded: the newest typed words are lost.
  const q = new DraftQueue();
  const draft: NoteDraft = {
    path: "Data/Draft restart.md", baseRevision: "r1", baseText: BASE,
    text: "Restart draft base. RESTART_DRAFT\n", time: Date.now(),
  };
  let tombstone = 0;
  let landed: NoteDraft | null = null;
  // The clear callback receives the clear's stamp in the fixed version;
  // before the fix it gets nothing and stamps with Date.now() after a
  // delay, which makes the newer draft look stale.
  q.enqueueClear(async (clearedAt?: number) => {
    await new Promise((done) => setTimeout(done, 30));
    tombstone = clearedAt ?? Date.now();
  });
  q.enqueuePutAt(q.generationOf(draft), draft, async (d: NoteDraft) => { landed = d; });
  await q.drain();
  assert.ok(landed, "the post-clear put landed");
  assert.equal(isTombstoned(landed, tombstone), false,
    "a draft written after the save must never be discarded as stale");
});

test("logical stamps keep post-clear drafts newer than the tombstone within one millisecond", () => {
  // Two operations in the same millisecond must still order strictly.
  const q = new DraftQueue();
  const first = q.nextStamp();
  const second = q.nextStamp();
  assert.ok(second > first, "each queued operation gets a strictly newer stamp");
});

// AND-02: the Source-view replacement must survive a process kill. These
// helpers are the shared-core contract the editor uses to persist it in the
// same host draft store desktop and web already use.
const sourceDraftKey = (draftStore as unknown as {
  sourceDraftKey?: (path: string) => string;
}).sourceDraftKey;
const makeSourceDraft = (draftStore as unknown as {
  makeSourceDraft?: (path: string, revision: string, payload: {
    start: number; end: number; replacement: string; baseRevision: string;
  }, time: number) => NoteDraft;
}).makeSourceDraft;
const sourceDraftForOpen = (draftStore as unknown as {
  sourceDraftForOpen?: (stored: NoteDraft | null | undefined, path: string,
    revision: string, length: number) => {
      start: number; end: number; replacement: string; baseRevision: string;
    } | null;
}).sourceDraftForOpen;

test("the Source replacement uses a distinct key in the existing draft store", () => {
  assert.equal(typeof sourceDraftKey, "function",
    "the shared core exposes a source-draft key (RED: AND-02 replacement is React state only)");
  const key = sourceDraftKey!("Data/Note.md");
  assert.notEqual(key, "Data/Note.md", "it cannot collide with the rich editor's whole-note draft");
  assert.equal(key, sourceDraftKey!("Data/Note.md"), "the key is stable across opens");
  assert.notEqual(key, sourceDraftKey!("Other.md"), "different notes get different keys");
});

test("a stored replacement restores only for its own note and revision", () => {
  assert.equal(typeof makeSourceDraft, "function", "the shared core builds a host draft record");
  assert.equal(typeof sourceDraftForOpen, "function", "the shared core restores a stored replacement");
  const payload = { start: 3, end: 8, replacement: "REPLACED", baseRevision: "rev-a" };
  const record = makeSourceDraft!("Data/Note.md", "rev-a", payload, 42);
  assert.equal(record.path, sourceDraftKey!("Data/Note.md"));
  assert.equal(record.time, 42);
  assert.deepEqual(record.source, payload);
  assert.deepEqual(sourceDraftForOpen!(record, "Data/Note.md", "rev-a", 40), payload);
  assert.equal(sourceDraftForOpen!(record, "Data/Note.md", "rev-b", 40), null,
    "a note that moved on is a conflict: the stale replacement is invalidated");
  assert.equal(sourceDraftForOpen!(record, "Other.md", "rev-a", 40), null,
    "a draft recorded for another note is never restored");
  assert.equal(sourceDraftForOpen!(record, "Data/Note.md", "rev-a", 5), null,
    "a stale byte/character range is invalidated, not applied to unrelated text");
  assert.equal(sourceDraftForOpen!(null, "Data/Note.md", "rev-a", 40), null);
});

test("a rich-editor draft record is not mistaken for a Source replacement", () => {
  const rich: NoteDraft = {
    path: "Data/Note.md", baseRevision: "rev-a", baseText: BASE, text: "Mine.\n", time: 3,
  };
  assert.equal(sourceDraftForOpen!(rich, "Data/Note.md", "rev-a", BASE.length), null);
});
test("a close copy in a tab whose storage ends with it does not count as stored", () => {
  const items = new Map<string, string>();
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value); }, removeItem: (key: string) => { items.delete(key); },
  } });
  try {
    const draft = { path: "Note.md", baseRevision: "r", baseText: "a", text: "b", time: 1 };
    assert.equal(draftStore.putCloseDraft(draft, "v"), true);
    draftStore.closeCopiesEndWithTab();
    assert.equal(draftStore.putCloseDraft(draft, "v"), false, "so the tab asks before it closes");
    assert.equal(draftStore.readCloseDraft("Note.md", "v")?.text, "b", "and it still helps while the tab is open");
  } finally {
    if (before) Object.defineProperty(globalThis, "localStorage", before); else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});
