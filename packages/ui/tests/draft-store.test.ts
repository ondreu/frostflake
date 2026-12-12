// The editor's draft/conflict decision helpers (draft-store.ts): what a
// refused save or a reopened note with a stored draft should do. The merge
// itself is the core's; a host injects it (WASM merge3 on web, the
// merge_notes command on desktop), and these tests pass a fake that follows
// the real merge's contract: clean merges combine disjoint edits, an
// overlap conflicts.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  conflictDraftText, decideDraft, draftForOpen, mergeDecision, type DraftMerge,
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
