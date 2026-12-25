// The sync engine in a dedicated worker; see `workerRunner` in sync.ts.

import type { Core } from "./core.ts";
import { IndexedDbStore, OpfsStore } from "./storage.ts";
import { IndexedDbSyncState, OpfsSyncState, localRunner, syncHost, type SyncLocation, type SyncRunner } from "./sync.ts";
import { openWebSnapshots, withSnapshots } from "./snapshots.ts";

// Sync reads and writes exact bytes; it never edits through the core.
const noCore: Core = {
  async tagNotes() {
    throw new Error("the sync worker does not list tagged notes");
  },
  async tagRenamePlan() {
    throw new Error("the sync worker does not rename tags");
  },
  mergeNotes() {
    throw new Error("the sync worker does not merge notes");
  },
  artifactSnapshot() {
    throw new Error("the sync worker does not read artifacts");
  },
  planArtifactState() {
    throw new Error("the sync worker does not plan artifact state edits");
  },
  planArtifactDailyAppend() {
    throw new Error("the sync worker does not write daily notes");
  },
  validateHearthLayout() {
    throw new Error("the sync worker does not validate Hearth layouts");
  },
  serializeHearthLayout() {
    throw new Error("the sync worker does not serialize Hearth layouts");
  },
  hearthCardPath() {
    throw new Error("the sync worker does not address Hearth cards");
  },
  defaultHearthLayout() {
    throw new Error("the sync worker does not create Hearth layouts");
  },
  async rules() {
    throw new Error("the sync worker does not read the vault's rules");
  },
  async dailyPath() {
    throw new Error("the sync worker does not create notes");
  },
  async dailyPlan() {
    throw new Error("the sync worker does not create notes");
  },
  async dailyDates() {
    throw new Error("the sync worker does not list daily notes");
  },
  async objectTypes() {
    throw new Error("the sync worker does not create objects");
  },
  async createObject() {
    throw new Error("the sync worker does not create objects");
  },
  objectDefinitions() {
    throw new Error("the sync worker does not read object types");
  },
  syncTemplate() {
    throw new Error("the sync worker does not edit templates");
  },
  generatedTemplate() {
    throw new Error("the sync worker does not create objects");
  },
  plannedBase() {
    throw new Error("the sync worker does not create objects");
  },
  replannedBase() {
    throw new Error("the sync worker does not change object types");
  },
  hasDefinition() {
    throw new Error("the sync worker does not read object types");
  },
  configPath() {
    throw new Error("the sync worker does not write config files");
  },
  pinnedPlan() {
    throw new Error("the sync worker does not pin notes");
  },
  async detectConventions() {
    throw new Error("the sync worker does not detect conventions");
  },
  async notebook() {
    throw new Error("the sync worker does not change object definitions");
  },
  async seedPlan() {
    throw new Error("the sync worker does not create notes");
  },
  comments() {
    throw new Error("the sync worker does not read comments");
  },
  planCommentAdd() {
    throw new Error("the sync worker does not edit notes");
  },
  planCommentEdit() {
    throw new Error("the sync worker does not edit notes");
  },
  planCommentRemove() {
    throw new Error("the sync worker does not edit notes");
  },
  revision() {
    throw new Error("the sync worker does not edit notes");
  },
  applyPatches() {
    throw new Error("the sync worker does not edit notes");
  },
  planTransaction() {
    throw new Error("the sync worker does not edit notes");
  },
  planBlock() {
    throw new Error("the sync worker does not edit notes");
  },
  newNote() {
    throw new Error("the sync worker does not create notes");
  },
  planNote() {
    throw new Error("the sync worker does not create notes");
  },
  planTemplateInsert() {
    throw new Error("the sync worker does not edit notes");
  },
  noteTypes() {
    throw new Error("the sync worker does not create notes");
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
  async queryBase() {
    throw new Error("the sync worker does not evaluate bases");
  },
  fileKind() {
    throw new Error("the sync worker does not open attachments");
  },
  planPropertyEdit() {
    throw new Error("the sync worker does not edit notes");
  },
  async tasks() {
    throw new Error("the sync worker does not read or edit tasks");
  },
  async graph() {
    throw new Error("the sync worker does not build graphs");
  },
  async fileBacklinks() {
    throw new Error("the sync worker does not find backlinks");
  },
  async similarPairs() {
    throw new Error("the sync worker does not build similar pairs");
  },
  async tagTree() {
    throw new Error("the sync worker does not list tags");
  },
  planTableCellEdit() {
    throw new Error("the sync worker does not edit notes");
  },
  planTableEdit() {
    throw new Error("the sync worker does not edit notes");
  },
  resolveLink() {
    throw new Error("the sync worker does not follow links");
  },
  planMoveLinks() {
    throw new Error("the sync worker does not move notes");
  },
  planFolderLinks() {
    throw new Error("sync worker does not plan folder moves");
  },
  validFolderPath() {
    throw new Error("sync worker does not validate folder paths");
  },
  planBrokenLinks() {
    throw new Error("the sync worker does not delete notes");
  },
  planCanvasEdit() {
    throw new Error("the sync worker does not edit notes");
  },
  planCanvasChanges() {
    throw new Error("the sync worker does not edit notes");
  },
  mermaidModel() {
    throw new Error("the sync worker does not read diagrams");
  },
  planMermaidEdit() {
    throw new Error("the sync worker does not edit notes");
  },
  drawingRead() {
    throw new Error("the sync worker does not read drawings");
  },
  drawingSave() {
    throw new Error("the sync worker does not edit notes");
  },
  drawingElements() {
    throw new Error("the sync worker reads no drawings");
  },
  drawingNew() {
    throw new Error("the sync worker does not create notes");
  },
  async conflicts() {
    throw new Error("the sync worker does not list conflicts");
  },
  async compare() {
    throw new Error("the sync worker does not compare notes");
  },
  async kinship() {
    throw new Error("the sync worker does not compare notes");
  },
  async movedNote() {
    throw new Error("the sync worker does not list conflicts");
  },
  findUpdate() {
    throw new Error("the sync worker does not search notes");
  },
  find() {
    throw new Error("the sync worker does not search notes");
  },
  findChoices() {
    throw new Error("the sync worker does not search notes");
  },
  findPassages() {
    throw new Error("the sync worker does not search notes");
  },
  findSimilar() {
    throw new Error("the sync worker does not search notes");
  },
  findWords() {
    throw new Error("the sync worker does not search notes");
  },
  findMeaning() {
    throw new Error("the sync worker does not search notes");
  },
  planAttachment() {
    throw new Error("the sync worker does not import attachments");
  },
  planFolderImport() {
    throw new Error("the sync worker does not import folders");
  },
};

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
