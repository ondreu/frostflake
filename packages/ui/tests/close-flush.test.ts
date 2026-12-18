// V9R-02 — the last typed edit must survive a tab/window closing inside the
// 1 s autosave debounce. The async IndexedDB/Tauri draft write can die with
// the page, so the close path needs a synchronous copy that the existing
// draft-recovery decision reads on the next open.
//
// RED contract: on base there is no close-draft channel at all — the first
// assertion fails. The fake clock below is held deliberately before the
// autosave fires (250 ms < SAVE_AFTER_MS), which is the losing window.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as draftStore from "../src/draft-store.ts";
import type { DraftMerge, NoteDraft } from "../src/draft-store.ts";

const BASE = "Alpha line\r\n\r\nBeta line\r\n";
const TYPED = "Alpha line\r\n\r\nBeta line. The last typed sentence.\r\n";

/** Minimal synchronous Storage stand-in (no jsdom in the unit suite). */
function fakeStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem(key: string) { return values.has(key) ? values.get(key)! : null; },
    setItem(key: string, value: string) { values.set(key, String(value)); },
    removeItem(key: string) { values.delete(key); },
    clear() { values.clear(); },
    key(index: number) { return [...values.keys()][index] ?? null; },
    get length() { return values.size; },
  };
}

async function useStorage<T>(run: (storage: ReturnType<typeof fakeStorage>) => T | Promise<T>): Promise<T> {
  const storage = fakeStorage();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true });
  try { return await run(storage); } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
}

/** A debounce timer that never fires: the close beats it, as in the bug. */
function pendingAutosave(ms: number) {
  let pending = false;
  const set = () => { pending = true; return 1; };
  const clear = () => { pending = false; };
  assert.equal(ms, 1000, "the editor's autosave window is one second");
  return { schedule: set, cancel: clear, isPending: () => pending };
}

const fakeMerge = (base: string, ours: string, theirs: string): DraftMerge => {
  // Same contract as the core merge used by draft-store.test.ts: disjoint
  // line edits combine; edits to the same line conflict.
  const split = (text: string) => text.split("\n");
  const b = split(base), o = split(ours), t = split(theirs);
  const merged = b.map((line, i) => {
    if (o[i] === t[i]) return o[i];
    if (o[i] === line) return t[i];
    if (t[i] === line) return o[i];
    return null;
  });
  return merged.includes(null) ? { clean: false } : { clean: true, text: merged.join("\n") };
};

test("close inside the debounce window persists the last typed text synchronously", async () => {
  assert.equal(typeof draftStore.closeDraftFor, "function", "V9R-02: a synchronous close-draft planner must exist");
  assert.equal(typeof draftStore.putCloseDraft, "function", "V9R-02: a synchronous close-draft write must exist");

  const timer = pendingAutosave(1000);
  timer.schedule(); // last keystroke reset the 1 s autosave
  const nowMs = 250; // close happens well inside the window
  assert.equal(timer.isPending(), true, "the autosave has not fired when the tab closes");

  const base = { path: "Data/Last sentence.md", revision: "rev-a", source: BASE };
  const draft = draftStore.closeDraftFor(base, TYPED, nowMs);
  assert.ok(draft, "a close while text is pending must produce a draft");
  assert.equal(draft!.text, TYPED, "the last typed sentence is in the close draft");
  assert.equal(draft!.baseText, BASE, "the draft keeps its base for the merge path");
  assert.equal(draft!.baseRevision, "rev-a");
  assert.equal(draft!.path, base.path);

  // The async draft write is killed by the unload; only the synchronous
  // copy can survive. It must be in storage the instant the handler returns.
  await useStorage(async (storage) => {
    draftStore.putCloseDraft(draft!);
    assert.equal(storage.values.size, 1, "the close write is synchronous, not queued");
    const stored = await Promise.resolve(draftStore.readCloseDraft(base.path));
    assert.ok(stored, "the next open can read the close draft");
    assert.equal(stored!.text, TYPED);
    // No double-apply: a successful save clears the slot, and the recovery
    // decision then sees the note as already saved.
    draftStore.clearCloseDraft(base.path);
    assert.equal(draftStore.readCloseDraft(base.path), null, "a saved note leaves no close draft");
    const decision = await draftStore.decideDraftAsync(stored!, { revision: "rev-a", source: TYPED }, async (b, o, t) => fakeMerge(b, o, t));
    assert.deepEqual(decision, { action: "saved" });
  });
});

test("an external edit between type and close is merged, not clobbered", async () => {
  assert.equal(typeof draftStore.closeDraftFor, "function");
  const base = { path: "Data/External.md", revision: "rev-a", source: "First line.\n\nSecond line.\n" };
  const typed = "First line. MINE.\n\nSecond line.\n";
  const draft = draftStore.closeDraftFor(base, typed, 700)!;
  assert.ok(draft, "a close draft is planned before the debounce fires");
  const current = { revision: "rev-b", source: "First line.\n\nSecond line. THEIRS.\n" };
  const decision = await draftStore.decideDraftAsync(draft, current, async (b, o, t) => fakeMerge(b, o, t));
  assert.deepEqual(decision, { action: "merged", text: "First line. MINE.\n\nSecond line. THEIRS.\n" });
  assert.equal(draft.baseText, base.source, "the draft never carries the external bytes as its base");
});

test("no draft is written when there is no pending edit or text cannot be reconstructed", () => {
  assert.equal(typeof draftStore.closeDraftFor, "function");
  const base = { path: "Data/Clean.md", revision: "rev-a", source: "Unchanged.\n" };
  assert.equal(draftStore.closeDraftFor(base, base.source, 100), null, "an unchanged note writes nothing");
  assert.equal(draftStore.closeDraftFor(base, null, 100), null, "an unreconstructable note writes nothing");
  assert.equal(draftStore.closeDraftFor(null, "text", 100), null, "no base means no close draft");
});
