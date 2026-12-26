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

test("a key replaced or removed in one window is no longer used in another", async () => {
  const shared = new Map<string, string>(), disk = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (key: string) => shared.get(key) ?? null, setItem: (key: string, value: string) => void shared.set(key, value), removeItem: (key: string) => void shared.delete(key) };
  const vault = (at: string) => ({ load: async () => disk.get(at) ?? null, save: async (key: string) => { disk.set(at, key); }, clear: async () => { disk.delete(at); } });
  const [one, two] = [await fresh(), await fresh()];
  for (const window of [one, two]) { window.setAiVault("v"); window.setKeyVault(vault("provider"), vault); }
  one.writeAiConfig({ provider: "openai", baseUrl: "https://a.test/v1", model: "m" });
  one.writeAgentLink("ed", { own: true, provider: "openai", baseUrl: "https://a.test/v1", model: "m" });
  await one.writeAiKey("sk-a"); await one.writeAiKey("sk-ed-a", true, "agent:ed");
  await two.loadAiKey(); await two.loadAiKey("agent:ed");
  assert.deepEqual([two.readAiKey(), two.readAiKey("agent:ed")], ["sk-a", "sk-ed-a"]);
  // As when an address from another device is accepted in the first window.
  await one.writeAiKey(""); one.writeAiConfig({ baseUrl: "https://b.test/v1" });
  await one.writeAiKey("sk-ed-b", true, "agent:ed"); one.writeAgentLink("ed", { baseUrl: "https://b.test/v1" });
  assert.equal(two.readAiConfig().baseUrl, "https://b.test/v1");
  assert.deepEqual([two.readAiKey(), two.readAiKey("agent:ed")], ["", ""], "at once, before anything is read again");
  await two.loadAiKey(); await two.loadAiKey("agent:ed");
  assert.deepEqual([two.readAiKey(), two.readAiKey("agent:ed"), one.readAiKey("agent:ed")], ["", "sk-ed-b", "sk-ed-b"]);
  assert.ok(![...shared.values()].some((value) => value.includes("sk-")), "no key beside the settings");
  // Without encrypted storage a key is in one window only, and the other does not take it away.
  for (const window of [one, two]) window.setKeyVault(null);
  await one.writeAiKey("sk-one"); await two.loadAiKey();
  assert.deepEqual([one.readAiKey(), two.readAiKey()], ["sk-one", ""]);
  delete (globalThis as any).localStorage;
});
