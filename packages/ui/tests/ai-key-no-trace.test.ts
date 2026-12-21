import assert from "node:assert/strict";
import { test } from "node:test";

// A fresh copy of the module per test: its key state is module-level.
let copy = 0;
const fresh = () => import(`../src/ai-config.ts?copy=${copy++}`) as Promise<typeof import("../src/ai-config.ts")>;

/** An indexedDB that records every open and fails it, as the no-trace guard does. */
function recordingIndexedDb() {
  const opened: string[] = [];
  (globalThis as any).indexedDB = { open(name: string) { opened.push(name); throw new Error("Storage is disabled in server mode"); } };
  return opened;
}

test("by default the key loader looks for an encrypted key in IndexedDB", async () => {
  const opened = recordingIndexedDb();
  const config = await fresh();
  await config.loadAiKey();
  assert.deepEqual(opened, ["pkm-ai-secrets"]);
  assert.equal(config.aiKeyStorage(), "memory", "a refused open falls back to memory");
  delete (globalThis as any).indexedDB;
});

test("in no-trace mode the key stays in memory and IndexedDB is never tried", async () => {
  const opened = recordingIndexedDb();
  const config = await fresh();
  config.keepAiKeyInMemory();
  await config.loadAiKey();
  await config.writeAiKey("sk-session", true);
  assert.deepEqual(opened, [], "no storage API touched, not even to fail");
  assert.equal(config.readAiKey(), "sk-session");
  assert.equal(config.aiKeyRemembered(), false);
  delete (globalThis as any).indexedDB;
});
