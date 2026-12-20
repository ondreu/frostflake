// RED: a missing journal must not fail a read, and persistence must be asked
// for without blocking boot. Both helpers are pinned before implementation.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as noteOpen from "../src/note-open.ts";
import * as vaultsModule from "../src/vaults.ts";

type MissingJournal = (error: unknown, readOnly: boolean) => boolean;
type Persistence = (storage: unknown, timeoutMs?: number) => Promise<boolean>;

test("a vanishing pending journal does not block a read but keeps writes strict", () => {
  const fallback = (noteOpen as unknown as { missingJournalAllowsRead?: MissingJournal }).missingJournalAllowsRead;
  assert.equal(typeof fallback, "function", "note-open exports missingJournalAllowsRead");
  const gone = new DOMException("gone", "NotFoundError");
  assert.equal(fallback!(gone, true), true, "a read proceeds when the journal file is gone");
  assert.equal(fallback!(gone, false), false, "a write must still see the journal gate");
  assert.equal(fallback!(new DOMException("busy", "NotReadableError"), true), false);
  assert.equal(fallback!(new DOMException("stale", "InvalidStateError"), true), false);
});

test("a persistence request is bounded and reports the browser answer", async () => {
  const request = (vaultsModule as unknown as { requestStoragePersistence?: Persistence }).requestStoragePersistence;
  assert.equal(typeof request, "function", "vaults exports requestStoragePersistence");
  let calls = 0;
  const granted = await request!({
    persist: async () => { calls += 1; return true; },
    persisted: async () => false,
  }, 50);
  assert.equal(granted, true);
  assert.equal(calls, 1);

  const denied = await request!({
    persist: async () => false,
    persisted: async () => false,
  }, 50);
  assert.equal(denied, false);

  const already = await request!({
    persist: async () => false,
    persisted: async () => true,
  }, 50);
  assert.equal(already, true);

  const hanging = await request!({
    persist: () => new Promise<boolean>(() => {}),
    persisted: async () => false,
  }, 20);
  assert.equal(hanging, false, "a browser permission prompt must never block boot");

  const refused = await request!({ persist: async () => { throw new Error("no"); }, persisted: async () => false }, 50);
  assert.equal(refused, false);
});
