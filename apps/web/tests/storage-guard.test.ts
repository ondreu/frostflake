import { test } from "node:test";
import assert from "node:assert/strict";
import { installStorageGuard, storageProblem, PRIVATE_SESSION_PROBLEM } from "../src/storage-guard.ts";

function fakeWindow() {
  const real = { written: [] as string[] };
  const win: Record<string, unknown> = {
    name: "left-over secret",
    localStorage: { setItem: (key: string) => real.written.push(key) },
    sessionStorage: { setItem: (key: string) => real.written.push(key) },
    indexedDB: { open: () => real.written.push("idb") },
    caches: { open: () => real.written.push("cache") },
    navigator: {
      storage: { getDirectory: () => real.written.push("opfs"), persist: () => true },
      serviceWorker: { register: () => real.written.push("sw") },
    },
  };
  return { win, real };
}

test("the guard keeps web storage in memory and blocks persistent storage", () => {
  const { win, real } = fakeWindow();
  const guard = installStorageGuard(win);
  const local = win.localStorage as Storage;
  local.setItem("theme", "dark");
  assert.equal(local.getItem("theme"), "dark");
  assert.equal(local.length, 1);
  (win.sessionStorage as Storage).setItem("x", "y");
  assert.throws(() => (win.indexedDB as IDBFactory).open("vault"));
  assert.throws(() => (win.caches as CacheStorage).open("c"));
  const nav = win.navigator as { storage: { getDirectory(): unknown }; serviceWorker: { register(): unknown } };
  assert.throws(() => nav.storage.getDirectory());
  assert.throws(() => nav.serviceWorker.register());
  assert.equal(real.written.length, 0);
  assert.equal(guard.violations.join(","), "indexedDB.open,caches.open,navigator.storage.getDirectory,navigator.serviceWorker.register");
  assert.equal(win.name, "");
  assert.equal(installStorageGuard(win), guard);
});

test("a controlling or registered service worker blocks the session and is removed", async () => {
  assert.equal(await storageProblem({}), null);
  assert.equal(await storageProblem({ serviceWorker: { getRegistrations: async () => [] } }), null);
  let removed = 0;
  const registration = { unregister: async () => { removed += 1; return true; } };
  assert.equal(await storageProblem({ serviceWorker: { getRegistrations: async () => [registration] } }), PRIVATE_SESSION_PROBLEM);
  assert.equal(removed, 1);
  assert.equal(await storageProblem({ serviceWorker: { controller: {}, getRegistrations: async () => [] } }), PRIVATE_SESSION_PROBLEM);
});

test("on the app's own address the owner's notebook keeps its offline app", async () => {
  let removed = 0;
  const registration = { unregister: async () => { removed += 1; return true; } };
  assert.equal(await storageProblem({ serviceWorker: { controller: {}, getRegistrations: async () => [registration] } }, true), null);
  assert.equal(removed, 0);
});
