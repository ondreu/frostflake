import type { ArtifactSnapshot } from "../../../packages/ui/src/artifact-types";
import { otherMembers, type DeviceMap } from "../../../packages/ui/src/devices";
import type { DeletedEntry, DeviceRecording, LeftRecording, LocalVersion, RestoreResult, FolderAction, FolderPlan, FolderReceipt } from "../../../packages/ui/src/host";
import { attachmentFolder } from "../../../packages/ui/src/settings-store.ts";
import type { BackupReportRow, BackupStatus, SafetySettings } from "../../../packages/ui/src/safety-backup-model.ts";
import type { StorageUse } from "../../../packages/ui/src/storage-use.ts";
import type { HearthLayout, HearthSnapshot } from "../../../packages/ui/src/hearth-types";
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { ExportProgress, ExportReport } from "../../../packages/ui/src/vault-export-model.ts";
import type { AgentProgram, LocalAgentList, LocalAgents, AttachmentUrl, BasePage, BaseResult, PathsFound, BaseViewEdit, CaptureNoteRequest, Comment, ConvertedTask, ConflictCopy, ConflictComparison, Conventions, CsvBlockData, CsvBlockEdit, CreateObjectRequest, DailyNote, DailyNotePage, DrawingData, DrawingElements, FileBacklinks, FileInfo, FileKind, FolderPage, GraphData, InboxGroup, LinkEdits, LinkTarget, MermaidModelResult, MermaidOperation, NoteDraft, NoteHost, NoteVersion, PinnedEntry, ProcessedReceipt, RulePreview, VaultRules, SimilarPair, ObjectReceipt, ObjectTypes, ObjectTypesFile, Patch, Properties, SearchChoices, SearchModelStatus, SearchPage, SheetFormulas, SheetGrid, Snapshot, SyntaxResult, Unit, VaultTask, VaultTaskSettings, BrokenLink, DeleteNoteRequest, RenameNoteRequest, CreateNoteRequest, ImportAttachmentRequest, ImportedAttachment, NoteReceipt, Step, PendingConflict, ConflictExit, TasksFound, TasksQueryResult, InsertTemplateReceipt, InsertTemplateRequest, TemplateList } from "../../../packages/ui/src/host";
import { item, requestId, type LinkUpdate } from "../../../packages/ui/src/batch-item";
import { searchRequest } from "../../../packages/ui/src/search-request.ts";
import { taskFailure, taskMethods, type TaskCall } from "../../../packages/ui/src/task-api.ts";
import { GLOBAL_FILTER, withoutTaskTag } from "../../../packages/ui/src/tasks-model.ts";
import { runConflictExit, workingStore } from "../../../packages/ui/src/conflict-host.ts";
import type { TagRenamePreview, TagRenameReceipt } from "../../../packages/ui/src/tag-actions";
import { choosePhoneFolder, hasPhoneShell, keepAwake } from "./phone-shell";
import { appPlatform } from "./tauri-vaults";

/** Whether the running build is Android; known once the platform is read (at start, before the editor). */
let mobile = false;
void appPlatform().then((platform) => { mobile = platform.mobile; }, () => {});

/** A blob URL for bytes the native side read, released once (idempotent). */
function blobUrl(bytes: ArrayBuffer, type: string): AttachmentUrl {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  let released = false;
  return {
    url,
    release() {
      if (released) return;
      released = true;
      URL.revokeObjectURL(url);
    },
  };
}

/** Bytes as base64, in pieces small enough for one call. */
function base64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let at = 0; at < bytes.length; at += chunk) {
    binary += String.fromCharCode(...bytes.subarray(at, at + chunk));
  }
  return btoa(binary);
}

const PIECE = 4 * 1024 * 1024;

/** Brings a long file into the vault piece by piece; no more than a few pieces are in memory. */
async function upload({ name, folder, notePath }: ImportAttachmentRequest, file: Blob): Promise<ImportedAttachment> {
  const id = await invoke<number>("upload_start", {
    request: { name, folder: folder ?? null, notePath: notePath ?? null, size: file.size }, deviceSetting: attachmentFolder(),
  });
  try {
    for (let at = 0; at < file.size; at += PIECE) {
      const bytes = new Uint8Array(await file.slice(at, at + PIECE).arrayBuffer());
      // The copy has stopped, as with a full disk: the end says why.
      if (!await invoke<boolean>("upload_piece", { id, bytesBase64: base64(bytes) })) break;
    }
  } catch (error) {
    // Cut off, so nothing of it stays in the vault.
    await invoke("upload_finish", { id }).catch(() => undefined);
    throw error;
  }
  return invoke<ImportedAttachment>("upload_finish", { id });
}

/** A file's revision, as the native side computes it. */
async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The "command missing" failure from Tauri, as opposed to the command's own errors. */
function isMissingCommand(error: unknown): boolean {
  return /not found|unknown command/i.test(String(error));
}

async function applyFolder(plan: FolderPlan, kind: FolderAction["kind"]): Promise<FolderReceipt> {
  if (plan.action.kind !== kind) throw new Error("This folder plan is for a different action.");
  return invoke<FolderReceipt>("apply_folder", { plan });
}

/** The core's one task door; its refusals come back as JSON. */
const taskCall: TaskCall = async (source, request) => {
  try {
    return JSON.parse(await invoke<string>("task_api", { source, request: JSON.stringify(request) }));
  } catch (error) {
    throw taskFailure(JSON.parse(String(error)));
  }
};

/** Asks under a name, by which the core ends the question once nobody waits for the answer. */
async function question<T>(signal: AbortSignal | undefined, ask: (id: string) => Promise<T>): Promise<T> {
  if (signal?.aborted) throw { kind: "failed", code: "stopped", message: "Another question took the place of this one." };
  const id = crypto.randomUUID();
  const withdraw = () => void invoke("withdraw_question", { id }).catch(() => undefined);
  signal?.addEventListener("abort", withdraw, { once: true });
  try { return await ask(id); } finally { signal?.removeEventListener("abort", withdraw); }
}

export const tauriHost: NoteHost = {
  notebookKind: () => invoke("notebook_kind"),
  findFileWrapper: (path) => invoke("find_file_wrapper", { path }),
  spelling: {
    load: (language, aff, dic) => invoke("spell_load", { language, aff: new TextDecoder().decode(aff), dic: new TextDecoder().decode(dic) }),
    forget: (language) => invoke("spell_forget", { language }),
    check: (language, words) => invoke("spell_check", { language, words }),
    suggest: (language, word) => invoke("spell_suggest", { language, word }),
  },
  giveFileObject: (path) => invoke("give_file_object", { path }),
  previewSchemaChange: (typeName, change) => invoke("preview_schema_change", { typeName, change }),
  applySchemaChange: (typeName, change, id) => invoke("apply_schema_change", { typeName, change, id }),
  undoSchemaChange: (id) => invoke("undo_schema_change", { id }),
  previewTypeChange: (path, newType, mode) => invoke("preview_type_change", { path, newType, mode }),
  applyTypeChange: (path, newType, mode, id) => invoke("apply_type_change", { path, newType, mode, id }),
  undoTypeChange: (id) => invoke("undo_type_change", { id }),
  previewBulkChange: (change) => invoke("preview_bulk_change", { change }),
  applyBulkChange: (change, id) => invoke("apply_bulk_change", { change, id }),
  undoBulkChange: (id, keep) => invoke("undo_bulk_change", { id, keep }),
  renameListed: true,
  planFolder: (action: FolderAction) => invoke<FolderPlan>("plan_folder", { action }),
  moveFolder: (plan) => applyFolder(plan, "move"),
  renameFolder: (plan) => applyFolder(plan, "move"),
  deleteFolder: (plan) => applyFolder(plan, "delete"),
  undoFolder: (id: string) => invoke<FolderReceipt>("undo_folder", { id }),
  async capabilities() {
    const [write, batch, recover] = await Promise.all([
      invoke<boolean>("can_write"), invoke<boolean>("can_batch"), invoke<boolean>("can_recover"),
    ]);
    return { write, batch, recover, search: true };
  },
  readNote: (path) => invoke<Snapshot>("read_note", { path }),
  putDraft: (draft: NoteDraft) => invoke<void>("put_draft", { draft: { path: draft.path, baseRevision: draft.baseRevision, baseText: draft.baseText, text: draft.text, time: draft.time, source: draft.source ?? null } }),
  getDraft: (path) => invoke<NoteDraft | null>("get_draft", { path }),
  clearDraft: (path, clearedAt) => invoke<void>("clear_draft", { path, clearedAt: clearedAt ?? null }),
  draftTombstone: async (path) => {
    const clearedAt = await invoke<number | null>("draft_tombstone", { path });
    return clearedAt === null ? null : { clearedAt };
  },
  mergeNotes: (base, ours, theirs) => invoke<{ clean: true; text: string } | { clean: false }>("merge_notes", { base, ours, theirs }),
  readArtifact: (path, selection) => invoke<ArtifactSnapshot>("artifact_state_read", { path, selection }),
  writeArtifactState: (path, selection, fileRevision, edit) =>
    invoke<ArtifactSnapshot>("artifact_state_write", { path, selection, fileRevision, edit }),
  planArtifactDailyAppend: (source, line) => invoke<Patch>("plan_artifact_daily_append", { source, line }),
  hearthRead: () => invoke<HearthSnapshot | null>("hearth_read"),
  hearthWrite: (layout: HearthLayout, expectedRevision: string | null) =>
    invoke<HearthSnapshot>("hearth_write", { layout, expectedRevision }),
  hearthCardRead: (id) => invoke<Snapshot>("hearth_card_read", { id }),
  hearthCardWrite: (id, source, expectedRevision) =>
    invoke<Snapshot>("hearth_card_write", { id, source, expectedRevision }),
  hearthArtifactRead: (id) => invoke<ArtifactSnapshot>("hearth_artifact_read", { id }),
  hearthArtifactWrite: (id, fileRevision, edit) =>
    invoke<ArtifactSnapshot>("hearth_artifact_write", { id, fileRevision, edit }),
  aiFiles: {
    list: (folder) => invoke<string[]>("ai_files_list", { folder }),
    read: (paths) => invoke<({ text: string; revision: string } | null)[]>("ai_files_read", { paths }),
    write: (path, text, expected) => invoke<string>("ai_file_write", { path, text, expected }),
    trash: (path, expected) => invoke<string>("ai_file_trash", { path, expected }),
  },
  ...(/Android|iPhone|iPad/i.test(navigator.userAgent) ? {} : { localAgents: {
    read: () => invoke<LocalAgentList>("local_agents"),
    add: (agent, place) => invoke<boolean>("add_local_agent", { agent, place }),
    set: (name, { on = null, auto = null }) => invoke<void>("set_local_agent", { name, on, auto }),
    remove: (name) => invoke<void>("remove_local_agent", { name }),
    knowDevice: (key, name) => invoke<string>("know_device", { key, name }),
    forgetDevice: (id) => invoke<void>("forget_device", { id }),
    pickFolder: (title: string) => invoke<string | null>("pick_folder", { title }),
  } satisfies LocalAgents }),
  fetchPage: (url) => invoke<{ url: string; html: string }>("fetch_page", { url }),
  pageCard: (url) => invoke<{ url: string; frames: boolean | null; html: string }>("page_card", { url }),
  videoFrame: (src) => invoke<string | null>("video_frame", { src }),
  detectConventions: () => invoke<Conventions>("detect_conventions"),
  editNote: (request) => invoke<Snapshot>("edit_note", { path: request.path, revision: request.revision, patches: request.patches, typing: request.typing }),
  async moveNote(path, revision, newPath) {
    // The batch move, previewed then applied with its link updates, as the
    // vault panel's move does; nothing is written when the preview refuses.
    const request = (link_updates: LinkUpdate[]) => ({
      batch_id: requestId(),
      items: [item(path, { kind: "move", expected_revision: revision, new_path: newPath, link_updates })],
    });
    type Outcome = { status: string; reason?: string; link_updates?: LinkUpdate[]; link_conflicts?: string[] };
    const refused = (reason: string | undefined) => ({
      kind: "failed" as const, code: reason ?? "move_refused",
      message: `The note could not be moved.${reason ? ` (${reason})` : ""}`,
    });
    const preview = await invoke<{ items: Outcome[] }>("preview_batch", { request: request([]) });
    const plan = preview.items[0];
    if (!plan || plan.status !== "would_apply") throw refused(plan?.reason);
    const result = await invoke<{ items: Outcome[] }>("apply_batch", { request: request(plan.link_updates ?? []) });
    const outcome = result.items[0];
    if (!outcome || outcome.status !== "applied") throw refused(outcome?.reason);
    const moved = await invoke<Snapshot>("read_note", { path: newPath });
    const unlinked = (outcome.link_conflicts ?? []).filter((path) => !path.startsWith(".frostflake/"));
    return unlinked.length ? { ...moved, unlinked } : moved;
  },
  async renameNote(request: RenameNoteRequest) {
    // A same-folder move: the folder is the note's, the name is the new
    // title without its extension, and the batch move keeps the kind.
    const slash = request.path.lastIndexOf("/");
    const folder = slash >= 0 ? request.path.slice(0, slash + 1) : "";
    const name = request.path.slice(slash + 1);
    const dot = name.lastIndexOf(".");
    const extension = dot > 0 ? name.slice(dot) : ".md";
    let title = request.newTitle.trim();
    // Only the note's own trailing extension is redundant; a dotted title
    // ("Version 2.0") must keep every character, or links follow a wrong name.
    if (title.length > extension.length && title.toLowerCase().endsWith(extension.toLowerCase())) {
      title = title.slice(0, -extension.length).trim();
    }
    title = title.replace(/\.+$/, "").trim();
    if (!title || title.startsWith(".") || title.includes("/") || title.includes("\\")) {
      throw { kind: "failed" as const, code: "invalid_title", message: "The new title is not a valid note name." };
    }
    return tauriHost.moveNote!(request.path, (await invoke<Snapshot>("read_note", { path: request.path })).revision, `${folder}${title}${extension}`);
  },
  async deleteNote(request: DeleteNoteRequest) {
    // The batch delete, previewed first so a read-only vault refuses
    // before anything is written; the preview's broken links are only a
    // preview — the applied outcome recomputes them on disk.
    const batch = (batch_id: string) => ({
      batch_id,
      items: [item(request.path, { kind: "delete", expected_revision: request.expectedRevision })],
    });
    type Outcome = { status: string; reason?: string; broken_links?: BrokenLink[]; trash_path?: string };
    const refused = (reason: string | undefined) => ({
      kind: "failed" as const, code: reason ?? "delete_refused",
      message: `The note could not be deleted.${reason ? ` (${reason})` : ""}`,
    });
    const preview = await invoke<{ items: Outcome[] }>("preview_batch", { request: batch(requestId()) });
    const plan = preview.items[0];
    if (!plan || plan.status !== "would_apply") throw refused(plan?.reason);
    const result = await invoke<{ items: Outcome[] }>("apply_batch", { request: batch(requestId()) });
    const outcome = result.items[0];
    if (!outcome || outcome.status !== "applied") throw refused(outcome?.reason);
    return { brokenLinks: outcome.broken_links ?? [], trashPath: outcome.trash_path };
  },
  async listTrash() {
    const listed = await invoke<Array<{
      trash_path: string; original_path: string; original_folder: string;
      name: string; deleted_at_ms: number; revision: string; title?: string | null;
    }>>("list_trash");
    return listed.map((entry) => ({
      trashPath: entry.trash_path,
      originalPath: entry.original_path,
      originalFolder: entry.original_folder,
      name: entry.name,
      deletedAtMs: entry.deleted_at_ms,
      revision: entry.revision,
      title: entry.title ?? undefined,
    }));
  },
  async restoreFromTrash(trashPath: string) {
    const receipt = await invoke<{ path: string; original_path: string; taken: boolean }>(
      "restore_from_trash", { trashPath });
    return { path: receipt.path, originalPath: receipt.original_path, taken: receipt.taken };
  },
  changeProperties: (changes) => invoke("change_properties", { changes }),
  undoChanges: (steps) => invoke("undo_changes", { steps: steps.map(({ path, revision, patch }) => ({ path, revision, patch })) }),
  trashMany: (paths) => invoke("trash_many", { paths }),
  restoreMany: (trashPaths) => invoke("restore_many", { trashPaths }),
  async deleteForever(trashPath: string) {
    await invoke<void>("delete_forever", { trashPath });
  },
  async planDelete(path) {
    const batch = {
      batch_id: requestId(),
      items: [item(path, { kind: "delete", expected_revision: "" })],
    };
    type Outcome = { status: string; reason?: string; broken_links?: BrokenLink[]; current_revision?: string };
    const preview = await invoke<{ items: Outcome[] }>("preview_batch", { request: batch });
    const plan = preview.items[0];
    if (!plan) throw { kind: "failed" as const, code: "delete_refused", message: "The note could not be planned for deletion." };
    if (plan.status === "rejected" && plan.reason !== "invalid_revision" && plan.reason !== "conflict") {
      throw { kind: "failed" as const, code: plan.reason ?? "delete_refused", message: `The note could not be planned for deletion.${plan.reason ? ` (${plan.reason})` : ""}` };
    }
    // With an empty expected revision the preview may refuse as a
    // conflict; the broken links are still listed on a would_apply, and
    // otherwise the note's own revision is used for a real preview.
    if (plan.status === "would_apply") return plan.broken_links ?? [];
    const revision = plan.current_revision;
    if (!revision) return [];
    const retry = await invoke<{ items: Outcome[] }>("preview_batch", {
      request: { batch_id: requestId(), items: [item(path, { kind: "delete", expected_revision: revision })] },
    });
    const again = retry.items[0];
    return again && again.status === "would_apply" ? again.broken_links ?? [] : [];
  },
  async planTransaction(source, steps) {
    try {
      return await invoke<Patch[]>("plan_transaction", { source, steps });
    } catch (error) {
      throw { code: (error as { code?: string }).code ?? "failed" };
    }
  },
  async planBlock(source, plan) {
    try {
      return await invoke<Step[]>("plan_block", { source, request: plan });
    } catch (error) {
      throw { code: (error as { code?: string }).code ?? "failed" };
    }
  },
  blocks: async (source) => JSON.parse(await invoke<string>("note_blocks", { source })) as Unit[],
  async syntax(source, start, end, maxBytes): Promise<SyntaxResult> {
    try {
      const json = await invoke<string>("syntax_tree", {
        source, start: start ?? null, end: end ?? null, maxBytes: maxBytes ?? null,
      });
      return { ok: true, json };
    } catch (error) {
      const code = String(error);
      return { ok: false, error: code === "too_large" ? "too_large" : code === "invalid_range" ? "invalid_range" : "failed" };
    }
  },
  listPaths: () => invoke<string[]>("list_paths"),
  findPaths: (list, asks) => invoke<PathsFound[]>("find_paths", { list, asks }),
  pathsThere: (paths) => invoke<string[]>("paths_there", { paths }),
  tagTree: async () => withoutTaskTag(await invoke("tag_tree", { prefix: null }), await tauriHost.taskFilter!().catch(() => GLOBAL_FILTER)),
  search: (query, criteria, cursor, recent) => invoke<SearchPage>("find_notes", { request: searchRequest(query, criteria, cursor, recent) }),
  searchChoices: () => invoke<SearchChoices>("search_choices"),
  searchIndex: {
    status: () => invoke("search_index_status"),
    rebuild: () => invoke("search_index_rebuild"),
  },
  searchModel: {
    status: () => invoke<SearchModelStatus>("search_model_status"),
    download: () => invoke("search_model_download"),
    cancel: () => invoke("search_model_cancel"),
    remove: () => invoke("search_model_remove"),
    find: (query, criteria, alone) => invoke("find_by_meaning", { request: searchRequest(query, criteria), alone }),
  },
  graph: (center, depth, signal) => question(signal, (id) => invoke<GraphData>("note_graph", { center, depth, id })),
  similarPairs: (perNote, maxPairs) => invoke<SimilarPair[]>("note_similar_pairs", { perNote: perNote ?? null, maxPairs: maxPairs ?? null }),
  async dailyNote(date, settings) {
    return invoke<DailyNote>("daily_note", { date, settings: settings ?? null });
  },
  async listDailyNotes(cursor, limit, settings) {
    const page = await invoke<{ notes: DailyNotePage["notes"]; next?: string | null }>(
      "list_daily_notes", { cursor: cursor ?? null, limit: limit ?? null, settings: settings ?? null });
    return page.next ? { notes: page.notes, next: page.next } : { notes: page.notes };
  },
  captureNote: (request: CaptureNoteRequest) =>
    invoke<NoteReceipt>("capture_note", { request }),
  listInbox: () => invoke<InboxGroup[]>("list_inbox"),
  processInboxNote: (path, revision, mode, folder) =>
    invoke<ProcessedReceipt>("process_inbox_note", { request: { path, revision, mode, folder: folder ?? null } }),
  planLinks: (from, to) => invoke<LinkEdits>("plan_links", { from, to }),
  vaultRules: () => invoke<VaultRules>("vault_rules"),
  saveVaultRules: (change) => invoke<VaultRules>("save_vault_rules", { change }),
  previewVaultRule: (change, settings, day) => invoke<RulePreview>("preview_vault_rule", { change, settings, day }),
  saveTaskFilter: (filter) => invoke<void>("save_task_filter", { filter }),
  objectTypes: () => invoke<ObjectTypes>("object_types"),
  objectTemplateFile: (path) => invoke("object_template_file", { path }),
  createObjectType: (request) => invoke("create_object_type", { request }),
  updateObjectType: (request) => invoke("update_object_type", { request }),
  renameObjectType: (request) => invoke("rename_object_type", { request }),
  removeObjectType: (request) => invoke("remove_object_type", { request }),
  adoptObjectCandidate: (request) => invoke("adopt_object_candidate", { request }),
  listPropertyTypes: () => invoke("list_property_types"),
  setPropertyType: (request) => invoke("set_property_type", { request }),
  async listPinned() {
    const page = await invoke<{ pinned: PinnedEntry[]; revision: string }>("list_pinned");
    return page.pinned;
  },
  async pin(path, position) {
    // The pin file's current revision, read fresh: the write is checked
    // against it under the vault's save lock, so a changed file conflicts.
    const current = await invoke<{ revision: string }>("list_pinned");
    const page = await invoke<{ pinned: PinnedEntry[] }>("pin_note", { path, position: position ?? null, revision: current.revision });
    return page.pinned;
  },
  async unpin(path) {
    const current = await invoke<{ revision: string }>("list_pinned");
    const page = await invoke<{ pinned: PinnedEntry[] }>("unpin_note", { path, revision: current.revision });
    return page.pinned;
  },
  async movePinned(path, toIndex) {
    const current = await invoke<{ revision: string }>("list_pinned");
    const page = await invoke<{ pinned: PinnedEntry[] }>("move_pinned", { path, toIndex, revision: current.revision });
    return page.pinned;
  },
  createObject: (request: CreateObjectRequest) => invoke<ObjectReceipt>("create_object", { request }),
  createTypeTemplate: (typeName, name) => invoke("create_type_template", { typeName, name }),
  ensureObjectBase: (typeName) => invoke("ensure_object_base", { typeName }),
  createCompanion: (path, source) => invoke<Snapshot>("create_companion", { path, source }),
  createNote: ({ templatePath, ...request }: CreateNoteRequest) => invoke<NoteReceipt>("create_note", {
    request: { ...request, template_path: templatePath },
  }),
  listTemplates: () => invoke<TemplateList>("list_templates"),
  insertTemplate: (request: InsertTemplateRequest) => invoke<InsertTemplateReceipt>("insert_template", {
    request: {
      path: request.path, revision: request.revision, at_byte: request.atByte,
      replaceLen: request.replaceLen ?? 0, template_path: request.templatePath,
    },
  }),
  async importAttachment(request: ImportAttachmentRequest): Promise<ImportedAttachment> {
    if (request.bytes instanceof Blob) return upload(request, request.bytes);
    // The device's attachment-folder setting (Settings → Files), read
    // fresh so a change applies at once. The vault layer uses it only in
    // our own vaults; an external vault's own setting still wins.
    return invoke<ImportedAttachment>("import_attachment", {
      request: {
        name: request.name, folder: request.folder ?? null, notePath: request.notePath ?? null,
        bytesBase64: base64(request.bytes),
      },
      deviceSetting: attachmentFolder(),
    });
  },
  recordings: {
    lasting: true,
    // WebKitGTK has no recorder that can be relied on (`microphone.rs`).
    ...(/Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent) ? { async record(request: { started: number; note: string | null }): Promise<DeviceRecording> {
      const id = await invoke<string>("recording_record", request);
      return {
        id,
        level: () => invoke<number>("recording_level", { id }),
        pause: () => invoke<void>("recording_pause", { id, paused: true }),
        resume: () => invoke<void>("recording_pause", { id, paused: false }),
        stop: () => invoke<void>("recording_stop", { id }),
      };
    } } : {}),
    begin: (request) => invoke<string>("recording_begin", request),
    add: (id, piece) => invoke<void>("recording_add", { id, bytesBase64: base64(piece) }),
    keep: (id, { name, notePath }) => invoke<ImportedAttachment>("recording_keep", {
      id, name, notePath: notePath ?? null, deviceSetting: attachmentFolder(),
    }),
    drop: (id) => invoke<void>("recording_drop", { id }),
    left: () => invoke<LeftRecording[]>("recordings_left"),
  },
  async readAttachment(path) {
    const bytes = new Uint8Array(await invoke<ArrayBuffer>("read_attachment", { path }));
    return { bytes, revision: await sha256(bytes) };
  },
  replaceAttachment: ({ path, bytes, expectedRevision, ownCopy = false }) => invoke<string>("replace_attachment", {
    request: { path, expectedRevision, bytesBase64: base64(bytes), ownCopy },
  }),
  attachmentVersions: (path) => invoke<LocalVersion[]>("attachment_versions", { path }),
  readAttachmentVersion: async (path, revision) => new Uint8Array(await invoke<ArrayBuffer>("read_attachment_version", { path, revision })),
  mcpProgram: (folder) => invoke<AgentProgram | null>("mcp_program", { folder }),
  async clipboardPicture() {
    const bytes = new Uint8Array(await invoke<ArrayBuffer>("clipboard_picture"));
    return bytes.length ? bytes : null;
  },
  clipboardFiles: () => invoke<string[]>("clipboard_files"),
  importPaths: (request) => invoke<ImportedAttachment[]>("import_paths", { request }),
  async importFolder(files) {
    const encoded = files.map(([path, bytes]) => ({ path, bytesBase64: base64(bytes) }));
    return invoke<{ copied: string[]; skipped: [string, string][] }>("import_folder", { files: encoded });
  },
  listFolder: (folder, cursor) => invoke<FolderPage>("list_folder", { folder, cursor: cursor ?? null }),
  askBase: (base, ask, options) => {
    const { source = null, thisPath = null, changed = null, signal } = options ?? {};
    return question(signal, (id) => invoke<BaseResult>("ask_base", { question: { base, source, thisPath, ask, nowMs: Date.now(), utcOffsetMinutes: -new Date().getTimezoneOffset(), changed, id } }));
  },
  basePage: (id, ask) => invoke<BasePage | null>("base_page", { id, ask }),
  properties: async (source) => JSON.parse(await invoke<string>("note_properties", { source })) as Properties,
  sheet: async (source) => JSON.parse(await invoke<string>("sheet_grid", { source })) as SheetGrid,
  workbookFormulas: async (sheets) => JSON.parse(await invoke<string>("workbook_formulas", { sheets })),
  checkCell: async (value) => JSON.parse(await invoke<string>("check_cell", { value })) as string | null,
  sheetFormulas: async (source) => JSON.parse(await invoke<string>("sheet_formulas", { source })) as SheetFormulas,
  async csvBlock(source, index) {
    const output = JSON.parse(await invoke<string>("csv_block", { source, index }));
    if (output?.error) throw { kind: "failed", code: "invalid_sheet", message: output.error };
    return output as CsvBlockData;
  },
  async planCsvBlockEdit(source, index, edit: CsvBlockEdit, beside) {
    const patch = JSON.parse(await invoke<string>("plan_csv_block_edit", {
      source, request: JSON.stringify({ index, edit, beside }),
    }));
    if (patch?.error) throw { kind: "failed", code: "invalid_sheet", message: patch.error };
    type Core = { start_byte: number; end_byte: number; replacement: string };
    const read = ({ start_byte, end_byte, replacement }: Core): Patch => ({ startByte: start_byte, endByte: end_byte, replacement });
    return patch ? { ...read(patch), files: patch.files?.map((file: Core & { name: string }) => ({ name: file.name, ...read(file) })) } : null;
  },
  async tableToCsvBlock(source, start, end, info) {
    const patch = JSON.parse(await invoke<string>("table_to_csv_block", { source, start, end, info }));
    if (patch?.error) throw { kind: "failed", code: "invalid_sheet", message: patch.error };
    return patch ? { startByte: patch.start_byte, endByte: patch.end_byte, replacement: patch.replacement } as Patch : null;
  },
  async csvBlockToTable(source, index) {
    const patch = JSON.parse(await invoke<string>("csv_block_to_table", { source, index }));
    if (patch?.error) throw { kind: "failed", code: "invalid_sheet", message: patch.error };
    return patch ? { startByte: patch.start_byte, endByte: patch.end_byte, replacement: patch.replacement } as Patch : null;
  },
  async csvToMarkdownTable(csv, delimiter, sheets) {
    const output = JSON.parse(await invoke<string>("csv_to_markdown_table", { csv, delimiter: delimiter ?? null, sheets }));
    if (output?.error) throw { kind: "failed", code: "invalid_sheet", message: output.error };
    return output.markdown as string;
  },
  sheetExchange: async (request) => JSON.parse(await invoke<string>("sheet_exchange", { request: JSON.stringify(request) })),
  saveFile: (name, bytes) => invoke<boolean>("save_file", { name, bytesBase64: base64(bytes) }),
  async templateFromFields(typeName: string, properties: [string, string][]) {
    return invoke<string>("template_from_fields", { typeName, properties });
  },
  tagNotes: (tag) => invoke<string[]>("tag_notes", { tag }),
  async planTagRename(from, to) {
    // The native tag rename is one standalone batch item. The preview lists
    // every byte update and returns the plan hash the apply must carry.
    const batch_id = requestId();
    const item_id = requestId();
    const request = (plan: string) => ({
      batch_id, items: [{ ...item("", { kind: "rename_tag" as const, from, to, plan }), item_id }],
    });
    type Outcome = {
      status: string; reason?: string; plan?: string;
      tag_updates?: { path: string; expected_revision: string; start_byte: number; end_byte: number; replacement: string }[];
      skipped_notes?: { path: string; reason: string }[];
    };
    const preview = await invoke<{ items: Outcome[] }>("preview_batch", { request: request("") });
    const outcome = preview.items[0];
    if (!outcome || outcome.status !== "would_apply" || !outcome.plan) {
      throw { kind: "failed", code: outcome?.reason ?? "rename_refused",
        message: `The tag could not be renamed.${outcome?.reason ? ` (${outcome.reason})` : ""}` };
    }
    return { from, to, batch_id, item_id, plan: outcome.plan,
      updates: (outcome.tag_updates ?? []).map((update) => ({ ...update })),
      skipped: (outcome.skipped_notes ?? []).map((note) => ({ path: note.path, reason: note.reason })),
    } satisfies TagRenamePreview;
  },
  async applyTagRename(preview) {
    const request = {
      batch_id: preview.batch_id,
      items: [{ ...item("", { kind: "rename_tag" as const,
        from: preview.from, to: preview.to, plan: preview.plan }), item_id: preview.item_id ?? requestId() }],
    };
    type Outcome = { status: string; reason?: string; tag_conflicts?: string[]; skipped_notes?: { path: string; reason: string }[] };
    const result = await invoke<{ items: Outcome[] }>("apply_batch", { request });
    const outcome = result.items[0];
    if (!outcome || outcome.status !== "applied") {
      throw { kind: "failed", code: outcome?.reason ?? "rename_refused",
        message: `The tag was not renamed.${outcome?.reason ? ` (${outcome.reason})` : ""}` };
    }
    return { batch_id: preview.batch_id,
      updated: [...new Set(preview.updates.map((update) => update.path))],
      conflicts: outcome.tag_conflicts ?? [],
    } satisfies TagRenameReceipt;
  },
  similar: (path, limit) => invoke<{ path: string; score: number }[]>("similar_notes", { path, limit }),
  async mermaidModel(source, index) {
    const request = JSON.stringify(index === undefined ? {} : { index });
    const result = JSON.parse(await invoke<string>("mermaid_model", { source, request }));
    if (result?.error) throw { message: result.message ?? "The mermaid model could not be read." };
    return result as MermaidModelResult;
  },
  async planMermaidEdit(source, index, operations: MermaidOperation[]) {
    const request = JSON.stringify({ index, operations });
    const result = JSON.parse(await invoke<string>("plan_mermaid_edit", { source, request }));
    if (result?.error) throw { message: result.message ?? "The mermaid diagram could not be changed." };
    return {
      changed: result?.changed === true,
      patches: (result?.patches ?? []).map((patch: { start_byte: number; end_byte: number; replacement: string }) => ({
        startByte: patch.start_byte, endByte: patch.end_byte, replacement: patch.replacement,
      })),
    };
  },
  async createBaseFile(request) {
    return invoke<{ path: string; revision: string }>("create_base_file", {
      path: request.path, view: request.view ?? 0, source: request.source ?? null,
    });
  },
  async planBaseViewEdit(source: string, edit: BaseViewEdit) {
    const result = JSON.parse(await invoke<string>("plan_base_view_edit", { source, edit }));
    if (result?.error) throw { message: result.error };
    return (result.patches ?? []).map((patch: { start_byte: number; end_byte: number; replacement: string }) => ({
      startByte: patch.start_byte, endByte: patch.end_byte, replacement: patch.replacement,
    }));
  },
  async planTableCellEdit(source, unit, row, column, value) {
    const plan = JSON.parse(await invoke<string>("plan_table_cell_edit", {
      source, start: unit.start, end: unit.end, row, column, value,
    }));
    if (plan?.error) throw { message: plan.error };
    return plan ? { startByte: plan.start_byte, endByte: plan.end_byte, replacement: plan.replacement } as Patch : null;
  },
  async planTableEdit(source, unit, edit) {
    const plan = JSON.parse(await invoke<string>("plan_table_edit", {
      source, start: unit.start, end: unit.end, request: JSON.stringify(edit),
    }));
    if (plan?.error) throw { message: plan.error };
    return plan ? { startByte: plan.start_byte, endByte: plan.end_byte, replacement: plan.replacement } as Patch : null;
  },
  resolveLink: (source, target) => invoke<LinkTarget | null>("resolve_link", { source, target }),
  listConflicts: () => invoke<ConflictCopy[]>("sync_conflicts"),
  listPendingConflicts: () => invoke<PendingConflict[]>("pending_conflicts"),
  resolvePendingConflict: (path, choice) =>
    invoke<boolean>("resolve_pending", { path, choice }),
  mergeConflict: (base, ours, theirs) => invoke<{ clean: boolean; text?: string }>("merge_notes", { base, ours, theirs }),
  async recordConflictWorking(vaultKey, path, source, revision) {
    workingStore(vaultKey).set(path, { source, revision });
  },
  async conflictWorking(vaultKey, path) { return workingStore(vaultKey).get(path); },
  async resolveConflictExit(path, exit, merged, taken) {
    const records = await invoke<PendingConflict[]>("pending_conflicts");
    const record = records.find((item) => item.path === path);
    if (!record) return { ok: false, cleared: false, snapshotToken: "", siblingPath: null };
    return runConflictExit(tauriHost, record, exit, merged, "", taken);
  },
  listNoteVersions: (path) => invoke<NoteVersion[]>("note_versions", { path }),
  async readNoteVersion(path, revision) {
    const source = await invoke<string>("read_note_version", { path, revision });
    return { path, source, revision };
  },
  restoreNoteVersion: (path, revision) =>
    invoke<Snapshot>("restore_note_version", { path, revision }),
  listLocalVersions: (path) => invoke<LocalVersion[]>("note_local_versions", { path }),
  async readLocalVersion(path, revision) {
    const source = await invoke<string>("read_local_version", { path, revision });
    return { path, source, revision };
  },
  async historyDevices() {
    const map = await invoke<DeviceMap | null>("mesh_devices");
    return map ? otherMembers(map) : [];
  },
  listDeviceVersions: async (device, path) => (await invoke<Omit<LocalVersion, "device">[]>("mesh_device_versions", { device, path }))
    .map((row) => ({ ...row, device: "" })),
  async readDeviceVersion(device, path, revision) {
    return { path, source: await invoke<string>("mesh_device_version", { device, path, revision }), revision };
  },
  ownSync: {
    devices: () => invoke<DeviceMap | null>("mesh_devices"),
    put: (own, changed) => invoke("mesh_set_private", { own, changed }),
    take: () => invoke("mesh_take_private"),
  },
  async exportVault({ name, includeTrash, onProgress, signal }) {
    const progress = new Channel<ExportProgress>();
    progress.onmessage = onProgress;
    const stop = () => void invoke("stop_vault_export");
    signal.addEventListener("abort", stop);
    // A phone that turns its screen off would pause a long export.
    keepAwake(true);
    try {
      return await invoke<ExportReport | null>("export_vault", { name, includeTrash, progress });
    } finally {
      signal.removeEventListener("abort", stop);
      keepAwake(false);
    }
  },
  backupStatus: () => invoke<BackupStatus>("backup_status"),
  backupConfigure: (settings: SafetySettings) => invoke<BackupStatus>("backup_configure", { settings }),
  backupNow: () => invoke<BackupReportRow>("backup_now"),
  backupQuiet: () => invoke<void>("backup_quiet"),
  pickBackupFolder: () => hasPhoneShell() ? choosePhoneFolder() : invoke<string | null>("pick_folder", { title: "Choose a backup folder" }),
  trimSnapshots: (retention) => invoke<{ removed: number }>("trim_snapshots", { retention }),
  storageUse: () => invoke<StorageUse>("storage_use"),
  listRecentlyDeleted: () => invoke<DeletedEntry[]>("recently_deleted"),
  restoreDeleted: (path, id) => invoke<RestoreResult>("restore_deleted", { path, id }),
  async compareConflict(copy) {
    const result = await invoke<{ copy_revision: string; note_revision: string | null; comparison: string | null }>(
      "compare_conflict", { copy });
    const parsed = result.comparison === null ? null : JSON.parse(result.comparison) as { lines?: ConflictComparison["lines"]; unrelated?: boolean };
    return {
      copy_revision: result.copy_revision, note_revision: result.note_revision,
      text: parsed !== null, lines: parsed?.lines ?? null,
      // Only a note at the path can be unrelated (an orphan compares with "").
      unrelated: result.note_revision !== null && parsed?.unrelated === true,
    };
  },
  resolveConflict: (copy, copyRevision, keep, noteRevision) =>
    invoke<{ resolved_to?: string; note_revision: string }>("resolve_conflict",
      { copy, copyRevision, keep, noteRevision: noteRevision ?? null }),
  async planCanvasEdit(source, edit) {
    const plan = JSON.parse(await invoke<string>("plan_canvas_edit", {
      source, id: edit.id, x: edit.x ?? null, y: edit.y ?? null, width: edit.width ?? null,
      height: edit.height ?? null, text: edit.text ?? null,
    }));
    if (plan?.error) throw { message: plan.message };
    return plan ? { startByte: plan.start_byte, endByte: plan.end_byte, replacement: plan.replacement } as Patch : null;
  },
  async planCanvasChanges(source, changes) {
    const plan = JSON.parse(await invoke<string>("plan_canvas_changes", {
      source, request: JSON.stringify({ ops: changes }),
    }));
    if (plan?.error) throw { message: plan.message };
    return plan ? { startByte: plan.start_byte, endByte: plan.end_byte, replacement: plan.replacement } as Patch : null;
  },
  async readDrawing(path, source) {
    const result = JSON.parse(await invoke<string>("read_drawing", { path, source })) as
      { kind: DrawingData["kind"]; compressed: boolean; scene: unknown } | { error: string; message: string };
    if ("error" in result) throw { kind: "failed", code: result.error, message: result.message };
    return { kind: result.kind, compressed: result.compressed, scene: JSON.stringify(result.scene) };
  },
  async planDrawingSave(path, source, scene) {
    const plan = JSON.parse(await invoke<string>("plan_drawing_save", { path, source, scene })) as
      { start_byte: number; end_byte: number; replacement: string } | { error: string; message: string } | null;
    if (plan && "error" in plan) throw { kind: "failed", code: plan.error, message: plan.message };
    return plan ? { startByte: plan.start_byte, endByte: plan.end_byte, replacement: plan.replacement } : null;
  },
  async drawingElements({ scene, ops, seed }) {
    const result = JSON.parse(await invoke<string>("drawing_elements", {
      request: JSON.stringify({ scene: scene ? JSON.parse(scene) : undefined, ops, seed, now_ms: Date.now() }),
    })) as { scene: unknown; elements: DrawingElements["elements"] } | { error: string; message: string };
    if ("error" in result) throw { kind: "failed", code: result.error, message: result.message };
    return { scene: JSON.stringify(result.scene), elements: result.elements };
  },
  createDrawing: (path, scene) => invoke<Snapshot>("create_drawing", { path, scene }),
  async planCellEdit(source, row, column, value) {
    const plan = JSON.parse(await invoke<string>("plan_cell_edit", { source, row, column, value }));
    if (plan?.error) throw { message: plan.error };
    return plan ? { startByte: plan.start_byte, endByte: plan.end_byte, replacement: plan.replacement } as Patch : null;
  },
  fileKind: (path) => invoke<FileKind>("file_kind", { path }),
  attachmentBacklinks: (path) => invoke<FileBacklinks>("file_backlinks", { path }),
  fileInfo: (path) => invoke<FileInfo>("file_info", { path }),
  videoSample: (path) => invoke<ArrayBuffer>("video_sample", { path }),
  async attachmentUrl(path, mime) {
    if (/^(audio|video)\//.test(mime)) {
      // Played piece by piece from an address that is good until the file is closed. Linux names a whole address (media_server.rs).
      const { id, url } = await invoke<{ id: string; url: string | null }>("start_media", { path });
      return { url: url ?? convertFileSrc(id, "vaultvideo"), release: () => { void invoke("stop_media", { id }); } };
    }
    const bytes = await invoke<ArrayBuffer>("read_attachment", { path });
    return blobUrl(bytes, mime);
  },
  async convertImage(path) {
    try {
      return blobUrl(await invoke<ArrayBuffer>("decode_image", { path }), "image/png");
    } catch (error) {
      if (isMissingCommand(error)) return null;
      throw error;
    }
  },
  readText: (path) => invoke<string>("read_text", { path }),
  writeConfig: (path, text) => invoke<void>("write_config", { path, text }),
  async openExternal(path) {
    const result = await invoke<{ how: "opened" } | { how: "android"; path: string; mime: string }>("open_external", { path });
    if (result.how !== "android") return "opened";
    // Android has no default app to open here: the app's bridge starts an ACTION_VIEW intent.
    const bridge = (window as unknown as { FrostflakeOpener?: { open: (path: string, mime: string) => boolean } }).FrostflakeOpener;
    if (!bridge) throw { kind: "failed", code: "no_opener", message: "This device cannot open files from Frostflake." };
    if (bridge.open(result.path, result.mime) === false) {
      throw { kind: "failed", code: "no_app", message: "No app on this device opens this file type." };
    }
    return "opened";
  },
  get openExternalLabel() {
    return mobile ? "Open with another app" : "Open with default app";
  },
  // The Rust side checks the scheme again; this call only forwards the address.
  openUrl: (url) => invoke<null>("open_url", { url }).then(() => undefined),
  canOpenInTab: false,
  get revealInFolder() {
    return mobile ? null : (path: string) => invoke<null>("reveal_in_folder", { path }).then(() => undefined);
  },
  async planPropertyEdit(source, edit) {
    let json: string;
    try {
      json = await invoke<string>("plan_property_edit", { source, request: JSON.stringify(edit) });
    } catch (error) {
      const shaped = error as { code?: string; message?: string } | null;
      throw {
        kind: "failed",
        code: shaped?.code ?? "invalid_request",
        message: shaped?.message ?? "The property edit could not be planned.",
      };
    }
    const plan = JSON.parse(json);
    return plan ? { startByte: plan.start_byte, endByte: plan.end_byte, replacement: plan.replacement } as Patch : null;
  },
  ...taskMethods(taskCall),
  listTasks: (filter) => invoke<VaultTask[]>("list_tasks", { globalFilter: filter.globalFilter }),
  findTasks: (ask) => invoke<TasksFound>("find_tasks", { ask }),
  taskFilter: () => invoke<string>("task_filter"),
  taskSettings: () => invoke<VaultTaskSettings>("task_settings"),
  queryTasks: (source, today, path) =>
    invoke<TasksQueryResult>("query_tasks", { source, today: today ?? null, path: path ?? null }),
  addTask: (text, target, dailySettings, details) => invoke<{ path: string; revision: string; start_byte: number; end_byte: number }>(
    "add_task", { request: { text, target: target ?? null, dailySettings: dailySettings ?? null, ...details } }),
  addTaskNote: (text, details) => invoke<NoteReceipt>("add_task_note", { request: { text, ...details } }),
  convertTask: (task, id) => invoke<ConvertedTask>("convert_task", { path: task.path, revision: task.revision, line: task.line, id }),
  async listComments(source) {
    return JSON.parse(await invoke<string>("note_comments", { source })) as Comment[];
  },
  async planCommentAdd(source, start, end, text) {
    const plan = JSON.parse(await invoke<string>("plan_comment_add", { source, start, end, text }));
    if (plan?.error) throw { error: plan.error, message: plan.message };
    return { startByte: plan.start_byte, endByte: plan.end_byte, replacement: plan.replacement } as Patch;
  },
  async planCommentEdit(source, comment, text) {
    const plan = JSON.parse(await invoke<string>("plan_comment_edit", { source, comment, text }));
    if (plan?.error) throw { error: plan.error, message: plan.message };
    return { startByte: plan.start_byte, endByte: plan.end_byte, replacement: plan.replacement } as Patch;
  },
  async planCommentRemove(source, comment) {
    const plan = JSON.parse(await invoke<string>("plan_comment_remove", { source, comment }));
    if (plan?.error) throw { error: plan.error, message: plan.message };
    return { startByte: plan.start_byte, endByte: plan.end_byte, replacement: plan.replacement } as Patch;
  },
};
