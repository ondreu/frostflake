import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { VaultList } from "../src/vaults.ts";

register(new URL("./ts-transform-loader.mjs", import.meta.url).href, import.meta.url);
const { webVaultHost } = await import("../src/vault-host.ts");

test("deleting a vault deletes the drawings kept on this device for it, once its notes are gone", async () => {
  const store = Object.create({
    getItem(this: Record<string, string>, key: string) { return this[key] ?? null; },
    setItem(this: Record<string, string>, key: string, value: string) { this[key] = value; },
    removeItem(this: Record<string, string>, key: string) { delete this[key]; },
  }) as Record<string, string> & Storage;
  Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true });
  let refuse = true;
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: { databases: async () => [], deleteDatabase() {
    const request: { onsuccess?: () => void; onblocked?: () => void } = {};
    queueMicrotask(() => (refuse ? request.onblocked?.() : request.onsuccess?.()));
    return request;
  } } });
  const list = new VaultList(store);
  const vault = list.create("Mine", "indexeddb");
  const mine = `pkm.drawing.${vault.id}.a.excalidraw.md`;
  store.setItem(mine, "{}");
  store.setItem("pkm.drawing.other.a.excalidraw.md", "{}");
  const host = webVaultHost(list, () => {});
  await assert.rejects(host.forgetVault(vault.location));
  assert.ok(mine in store, "a vault that stays keeps its drawing");
  refuse = false;
  await host.forgetVault(vault.location);
  assert.deepEqual(Object.keys(store).filter((key) => key.startsWith("pkm.drawing.")), ["pkm.drawing.other.a.excalidraw.md"]);
});
