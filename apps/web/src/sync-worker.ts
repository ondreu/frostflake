// The sync engine in a dedicated worker; see `workerRunner` in sync.ts.

import { noCore } from "./no-core.ts";
import { IndexedDbStore, OpfsStore } from "./storage.ts";
import { IndexedDbSyncState, OpfsSyncState, localRunner, syncHost, type SyncLocation, type SyncRunner } from "./sync.ts";
import { openWebSnapshots, withSnapshots } from "./snapshots.ts";

let runner: Promise<SyncRunner> | null = null;

function open(location: SyncLocation): Promise<SyncRunner> {
  runner ??= (async () => {
    const vault = location.kind === "opfs"
      ? await OpfsStore.open(noCore, location.vault)
      : await IndexedDbStore.open(noCore, location.vault);
    const state = location.kind === "opfs"
      ? await OpfsSyncState.open(location.state)
      : await IndexedDbSyncState.open(location.state);
    // Sync applies remote bytes through this store; wrapping it snapshots
    // the replaced bytes before every apply, exactly like an app write.
    const snapshots = await openWebSnapshots(location.vault, location.kind);
    const history = snapshots ? withSnapshots(vault, snapshots, undefined, "sync") : vault;
    return localRunner(syncHost(history, state, location.maxFileBytes, location.secrets));
  })();
  return runner;
}

type Request =
  | { id: number; location: SyncLocation; op: "round"; settingsJson: string; nowMs: number }
  | { id: number; location: SyncLocation; op: "wait"; settingsJson: string; after: number; seconds: number }
  | { id: number; location: SyncLocation; op: "rotate"; settingsJson: string; fresh: boolean }
  | { id: number; location: SyncLocation; op: "listPending"; settingsJson: string }
  | { id: number; location: SyncLocation; op: "resolvePending"; settingsJson: string; path: string; choice: string }
  | { id: number; location: SyncLocation; op: "listVersions"; settingsJson: string; path: string }
  | { id: number; location: SyncLocation; op: "readVersion"; settingsJson: string; path: string; revision: string }
  | { id: number; location: SyncLocation; op: "confirmRestore"; settingsJson: string; notice: import("./sync.ts").RestoreNotice };

self.onmessage = async (event: MessageEvent<Request>) => {
  const request = event.data;
  try {
    const sync = await open(request.location);
    let value: unknown;
    if (request.op === "round") {
      value = await sync.round(request.settingsJson, request.nowMs);
    } else if (request.op === "wait") {
      value = await sync.wait(request.settingsJson, request.after, request.seconds);
    } else if (request.op === "listPending") {
      if (!sync.listPending) throw new Error("this sync runner cannot list pending conflicts");
      value = await sync.listPending(request.settingsJson);
    } else if (request.op === "resolvePending") {
      if (!sync.resolvePending) throw new Error("this sync runner cannot resolve conflicts");
      value = await sync.resolvePending(request.settingsJson, request.path, request.choice);
    } else if (request.op === "listVersions") {
      if (!sync.listVersions) throw new Error("this sync runner cannot list note versions");
      value = await sync.listVersions(request.settingsJson, request.path);
    } else if (request.op === "readVersion") {
      if (!sync.readVersion) throw new Error("this sync runner cannot read note versions");
      value = await sync.readVersion(request.settingsJson, request.path, request.revision);
    } else if (request.op === "confirmRestore") {
      if (!sync.confirmRestore) throw new Error("this sync runner cannot confirm a restore");
      value = await sync.confirmRestore(request.settingsJson, request.notice);
    } else {
      if (!sync.rotate) throw new Error("this sync runner cannot rotate keys");
      value = await sync.rotate(request.settingsJson, request.fresh);
    }
    self.postMessage({ id: request.id, value });
  } catch (error) {
    self.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) });
  }
};
