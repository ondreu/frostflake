// V9R-02 — the last typed edit must survive a tab/window closing inside the
// 1 s autosave debounce. The async IndexedDB/Tauri draft write can die with
// the page, so the close path needs a synchronous copy that the existing
// draft-recovery decision reads on the next open.
//
// RED contract: on base there is no close-draft channel at all — the first
// assertion fails. The fake clock below is held deliberately before the
// autosave fires (250 ms < SAVE_AFTER_MS), which is the losing window.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
    draftStore.putCloseDraft(draft!, "vault-A");
    assert.equal(storage.values.size, 1, "the close write is synchronous, not queued");
    const stored = await Promise.resolve(draftStore.readCloseDraft(base.path, "vault-A"));
    assert.ok(stored, "the next open can read the close draft");
    assert.equal(stored!.text, TYPED);
    // No double-apply: a successful save clears the slot, and the recovery
    // decision then sees the note as already saved.
    draftStore.clearCloseDraft(base.path, "vault-A");
    assert.equal(draftStore.readCloseDraft(base.path, "vault-A"), null, "a saved note leaves no close draft");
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

// BLOCKER 1: localStorage is shared by every vault of one origin. Two
// notebooks can both contain "Start here.md"; a close copy must be scoped
// by the stable vault identity the host already exposes.
test("a close copy never crosses from one vault to another", async () => {
  const path = "Start here.md";
  const draftA: NoteDraft = { path, baseRevision: "rev-a", baseText: "Vault A base.\n", text: "Vault A last words.\n", time: 5 };
  await useStorage(async (storage) => {
    assert.equal(draftStore.putCloseDraft(draftA, "vault-A"), true, "a known vault can write its close copy");
    assert.equal(storage.values.size, 1);
    assert.equal(draftStore.readCloseDraft(path, "vault-B"), null,
      "a second vault with the same relative path must not read vault A's copy");
    assert.equal(draftStore.readCloseDraft(path, "vault-A")?.text, draftA.text, "the owning vault still reads it");
    // Without a stable id nothing is written: a collision is worse than a
    // lost last sentence.
    assert.equal(draftStore.putCloseDraft(draftA, ""), false, "no vault id means no close copy");
    assert.equal(storage.values.size, 1, "the unscoped write left no slot");
    draftStore.clearCloseDraft(path, "vault-B");
    assert.equal(draftStore.readCloseDraft(path, "vault-A")?.text, draftA.text, "clearing B does not touch A");
    draftStore.clearCloseDraft(path, "vault-A");
    assert.equal(draftStore.readCloseDraft(path, "vault-A"), null);
  });
});

// BLOCKER 2: the close event is the fix. Ordinary keystrokes keep the async
// queue and must not stringify a large note into synchronous localStorage.
test("normal typing performs zero localStorage writes before a close event", () => {
  const source = readFileSync(new URL("../src/rich-editor.tsx", import.meta.url), "utf8");
  const start = source.indexOf("private writeDraftSoonInner()");
  const end = source.indexOf("Deletes the stored draft once the note is saved", start);
  assert.ok(start > 0 && end > start, "the async draft write path is present");
  const perWrite = source.slice(start, end);
  assert.equal(perWrite.includes("putCloseDraft"), false,
    "the per-change draft queue must not mirror into the synchronous close slot");
  assert.equal(perWrite.includes("localStorage"), false,
    "the per-change draft queue must not touch storage synchronously");
  const close = source.slice(source.indexOf("flushOnClose(): void"), source.indexOf("// ---- Drafts", source.indexOf("flushOnClose(): void")));
  assert.ok(close.includes("putCloseDraft"), "the close handler is where the synchronous copy is written");
  assert.ok(perWrite.includes("this.draftStored = false"), "stored accounting stays with the async queue");
});

test("a 1 MB close write is one setItem and a quota failure does not escape", async () => {
  const path = "Data/Large.md";
  const base = { path, revision: "rev-a", source: "Header\n" };
  const big = "x".repeat(1024 * 1024);
  const draft = draftStore.closeDraftFor(base, big, 9)!;
  await useStorage(async (storage) => {
    let sets = 0;
    const original = storage.setItem.bind(storage);
    storage.setItem = (key: string, value: string) => { sets += 1; original(key, value); };
    assert.equal(draftStore.putCloseDraft(draft, "vault-A"), true);
    assert.equal(sets, 1, "one close event is exactly one synchronous setItem");
    assert.equal(draftStore.readCloseDraft(path, "vault-A")?.text.length, 1024 * 1024);
    draftStore.clearCloseDraft(path, "vault-A");
  });
  await useStorage(async () => {
    const storage = globalThis.localStorage as Storage;
    storage.setItem = () => { throw new Error("QuotaExceededError"); };
    let escaped = false;
    try {
      assert.equal(draftStore.putCloseDraft(draft, "vault-A"), false, "a failed write reports no stored copy");
      assert.equal(draftStore.readCloseDraft(path, "vault-A"), null);
    } catch {
      escaped = true;
    }
    assert.equal(escaped, false, "a quota failure never throws into the close handler, so the async flush still runs");
  });
});
