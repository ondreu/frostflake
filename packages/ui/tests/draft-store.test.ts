// The editor's draft/conflict decision helpers (draft-store.ts): what a
// refused save or a reopened note with a stored draft should do. The merge
// itself is the core's; a host injects it (WASM merge3 on web, the
// merge_notes command on desktop), and these tests pass a fake that follows
// the real merge's contract: clean merges combine disjoint edits, an
// overlap conflicts.
import assert from "node:assert/strict";
import { test } from "node:test";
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
