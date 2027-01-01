// The page's entry. `?mode=server` opens web server mode: the storage guard
// goes in before any app module loads, so nothing the app or the shared UI
// does can reach OPFS, IndexedDB, localStorage, or the Cache API. A private
// session (`?mode=private`) does the same. Every other address opens the
// local-first app unchanged.

performance.mark("ff:boot:entry");

import { taken, takeLink } from "./link-address.ts";
import { installStorageGuard } from "./storage-guard.ts";
import { appWasUsed, registerAppServiceWorker } from "./service-worker.ts";
import { bootDone, bootFailed } from "../../../packages/ui/src/boot-ui.ts";

// Before anything that could tell the address to somebody.
taken.link = takeLink(location, history);
const mode = new URLSearchParams(location.search).get("mode");
if (mode === "server" || mode === "private") {
  const guard = installStorageGuard();
  Object.assign(window, { frostflakeStorageGuard: guard });
  try {
    await (mode === "server" ? import("./server-main.tsx") : import("./guest-main.tsx"));
    bootDone();
  } catch (error) {
    // A failed module or WASM load must never leave the "Loading" shell up.
    bootFailed(error);
  }
} else {
  // Somebody who only passes through, for a private session, leaves no copy
  // of the app behind; main.tsx does this when a notebook opens.
  if (appWasUsed()) registerAppServiceWorker();
  performance.mark("ff:boot:main-request");
  try {
    await import("./main.tsx");
  } catch (error) {
    bootFailed(error);
  }
}
