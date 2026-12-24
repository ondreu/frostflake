// The page's entry. `?mode=server` opens web server mode: the storage guard
// goes in before any app module loads, so nothing the app or the shared UI
// does can reach OPFS, IndexedDB, localStorage, or the Cache API. Every
// other address opens the local-first app unchanged.

performance.mark("ff:boot:entry");

import { installStorageGuard } from "./storage-guard.ts";
import { registerAppServiceWorker } from "./service-worker.ts";
import { bootDone, bootFailed } from "../../../packages/ui/src/boot-ui.ts";

if (new URLSearchParams(location.search).get("mode") === "server") {
  const guard = installStorageGuard();
  Object.assign(window, { frostflakeStorageGuard: guard });
  try {
    await import("./server-main.tsx");
    bootDone();
  } catch (error) {
    // A failed module or WASM load must never leave the "Loading" shell up.
    bootFailed(error);
  }
} else {
  registerAppServiceWorker();
  performance.mark("ff:boot:main-request");
  try {
    await import("./main.tsx");
  } catch (error) {
    bootFailed(error);
  }
}
