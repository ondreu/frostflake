// The sync engine in a dedicated worker; see `workerRunner` in sync.ts.

import type { Core } from "./core.ts";
import { OpfsStore } from "./storage.ts";
import { OpfsSyncState, localRunner, syncHost, type SyncLocation, type SyncRunner } from "./sync.ts";

// Sync reads and writes exact bytes; it never edits through the core.
const noCore: Core = {
  revision() {
    throw new Error("the sync worker does not edit notes");
  },
  applyEdit() {
    throw new Error("the sync worker does not edit notes");
  },
  newNote() {
    throw new Error("the sync worker does not create notes");
  },
  noteTypes() {
    throw new Error("the sync worker does not create notes");
  },
  presets() {
    throw new Error("the sync worker does not create vaults");
  },
  blocks() {
    throw new Error("the sync worker does not edit notes");
  },
  syntax() {
    throw new Error("the sync worker does not parse notes");
  },
  properties() {
    throw new Error("the sync worker does not edit notes");
  },
  search() {
    throw new Error("the sync worker does not search notes");
  },
  queryBase() {
    throw new Error("the sync worker does not evaluate bases");
  },
  planPropertyEdit() {
    throw new Error("the sync worker does not edit notes");
  },
  sheet() {
    throw new Error("the sync worker does not edit sheets");
  },
  planCellEdit() {
    throw new Error("the sync worker does not edit sheets");
  },
  graph() {
    throw new Error("the sync worker does not build graphs");
  },
  planTableCellEdit() {
    throw new Error("the sync worker does not edit notes");
  },
  resolveLink() {
    throw new Error("the sync worker does not follow links");
  },
  planCanvasEdit() {
    throw new Error("the sync worker does not edit notes");
  },
  planCanvasChanges() {
    throw new Error("the sync worker does not edit notes");
  },
  conflicts() {
    throw new Error("the sync worker does not list conflicts");
  },
  compare() {
    throw new Error("the sync worker does not compare notes");
  },
  kinship() {
    throw new Error("the sync worker does not compare notes");
  },
  movedNote() {
    throw new Error("the sync worker does not list conflicts");
  },
};

let runner: Promise<SyncRunner> | null = null;

function open(location: SyncLocation): Promise<SyncRunner> {
  runner ??= (async () => {
    const vault = await OpfsStore.open(noCore, location.vault);
    const state = await OpfsSyncState.open(location.state);
    return localRunner(syncHost(vault, state, location.maxFileBytes));
  })();
  return runner;
}

type Request =
  | { id: number; location: SyncLocation; op: "round"; settingsJson: string; nowMs: number }
  | { id: number; location: SyncLocation; op: "wait"; settingsJson: string; after: number; seconds: number };

self.onmessage = async (event: MessageEvent<Request>) => {
  const request = event.data;
  try {
    const sync = await open(request.location);
    const value = request.op === "round"
      ? await sync.round(request.settingsJson, request.nowMs)
      : await sync.wait(request.settingsJson, request.after, request.seconds);
    self.postMessage({ id: request.id, value });
  } catch (error) {
    self.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) });
  }
};
