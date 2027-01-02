import { companionOwner, companionPath } from "../../../packages/ui/src/companion.ts";
import { clearLeftover, removeCompanion, withCompanion } from "./companions.ts";
import type { BulkChange, BulkPlan, ByteSplice, NotebookKind, ObjectOperationReceipt, SchemaChange, SchemaChangePlan, TypeChangeMode, TypeChangePlan } from "../../../packages/ui/src/host.ts";
import { editSession, sameValue, type FolderChange, type FolderSession } from "./folder-storage.ts";
import { sha256 } from "./storage.ts";
import { noteSearch, noticing } from "./note-search.ts";
import { searchModel } from "./search-model.ts";
import { removeVectors } from "./search-vectors.ts";
import { attachmentFolder } from "../../../packages/ui/src/settings-store.ts";
import { searchRequest } from "../../../packages/ui/src/search-request.ts";
import { noteTexts } from "./note-texts.ts";
import { baseDesk } from "./base-desk.ts";
import { textStart, titleHeading } from "../../../packages/ui/src/note-parts.ts";
import { isTemplatePath } from "../../../packages/ui/src/objects-model.ts";
import { sliceBytes } from "../../../packages/ui/src/units.ts";
import { folderPage, kindFromName, type AttachmentUrl, type BrokenLink, type Comment, type CommandError, type Conventions, type CsvBlockData, type CsvBlockEdit, type DailySettings, type DeleteNoteRequest, type FileKind, type MermaidOperation, type NoteDraft, type NoteHost, type NoteVersion, type ObjectBase, type ObjectTypes, type PinnedEntry, type RenameNoteRequest, type SheetFormulas, type SheetGrid, type Snapshot, type VaultTask, type CreateNoteRequest, type PendingConflict, type ConflictExit, type CaptureNoteRequest, type InboxGroup as HostInboxGroup, type Json, type PropertyEdit, type RulePreview, type RecordingStore, type ImportAttachmentRequest, type VaultRules } from "../../../packages/ui/src/host.ts";
import { loadSheets, loadTables, localNow, modelRuntime, type Core, type DetectionRequest, type PlannedObject } from "./core.ts";
import type { WebSnapshotStore } from "./snapshots.ts";
import { convertLine, recoverConversion } from "./convert-task.ts";
import { EditSessions, noteTime, type DateRules } from "./edit-sessions.ts";
import { openDraftStore, type DraftStore } from "./drafts.ts";
import { buildBackup, downloadBackup } from "./backup.ts";
import type { BackupStatus, SafetySettings } from "../../../packages/ui/src/safety-backup-model.ts";
import { storagePlace, type StorageUse } from "../../../packages/ui/src/storage-use.ts";
import { SyntaxWorker } from "./syntax.ts";
import { browserSpelling } from "./spelling.ts";
import { uniqueImportName } from "../../../packages/ui/src/import-names.ts";
import { planNewTask, queryResult, readTaskSettings, taskMethods, taskPatch } from "../../../packages/ui/src/task-api.ts";
import { runConflictExit, workingStore } from "../../../packages/ui/src/conflict-host.ts";
import { afterMove } from "../../../packages/ui/src/drawing-model.ts";
import { captureFileName, capturePath, captureTitle, finishedPath, hasCaptureName, inboxGroups, renderCapture, shownTitle, taskLineOf } from "../../../packages/ui/src/inbox-model.ts";
import { restorePatch } from "../../../packages/ui/src/text-patch.ts";
import { inboxCandidates, pairs, previewCandidates, ruledDaily } from "./vault-rules.ts";
import { longNotes } from "./long-notes.ts";
import type { NoteStore } from "./storage.ts";
import { folderMethods } from "./folder-host.ts";
import { aiFiles } from "./ai-files.ts";
import { breather, describeHostError, formatBrowserDetail, isShapedHostError, noteReadFailure } from "./note-open.ts";
import {
  isTrashPath, originalPathFor, parseTrashMeta, rawTrashEntries, restoreTargetFor,
  trashMetaPath, trashMetaText, trashPathFor, type TrashMeta,
} from "../../../packages/ui/src/trash.ts";
import { GLOBAL_FILTER, withoutTaskTag } from "../../../packages/ui/src/tasks-model.ts";
import type { TagRenamePreview, TagRenameReceipt } from "../../../packages/ui/src/tag-actions.ts";
import type { HearthLayout, HearthSnapshot } from "../../../packages/ui/src/hearth-types.ts";

const RENAME_KEY = (plan: string) => `pkm-tag-rename-${plan}`;
/** Session start for diagnostic detail: elapsed time since this page loaded. */
const SESSION_STARTED = Date.now();
const sessionElapsed = () => Date.now() - SESSION_STARTED;

/** Web Safety choices live beside the vault in browser storage, never in it. */
type WebBackupPrefs = { keep: number; includeTrash: boolean; lastAt: string; lastResult: string };
const webBackupKey = (name: string) => `pkm-backup-${name}`;
function webBackupPrefs(name: string): WebBackupPrefs {
  try {
    const raw = localStorage.getItem(webBackupKey(name));
    if (raw) {
      const saved = JSON.parse(raw) as Partial<WebBackupPrefs>;
      return {
        keep: typeof saved.keep === "number" ? Math.max(1, saved.keep) : 14,
        includeTrash: saved.includeTrash === true,
        lastAt: typeof saved.lastAt === "string" ? saved.lastAt : "",
        lastResult: typeof saved.lastResult === "string" ? saved.lastResult : "",
      };
    }
  } catch { /* private mode: no persisted preferences */ }
  return { keep: 14, includeTrash: false, lastAt: "", lastResult: "" };
}
function saveWebBackupPrefs(name: string, prefs: WebBackupPrefs): void {
  try { localStorage.setItem(webBackupKey(name), JSON.stringify(prefs)); } catch { /* private mode */ }
}

/** Calls one lazily loaded sheet function with JSON in and out. */
async function callTables(name: "pkm_csv_block" | "pkm_csv_block_edit" | "pkm_table_to_csv_block" | "pkm_csv_block_to_table" | "pkm_csv_to_markdown_table", source: string | null, request: unknown) {
  const sheets = await loadTables();
  const encoder = new TextEncoder();
  const inputs = source === null ? [encoder.encode(JSON.stringify(request))]
    : [encoder.encode(source), encoder.encode(JSON.stringify(request))];
  const [status, bytes] = sheets.call(name, inputs);
  const text = new TextDecoder().decode(bytes);
  const output = text ? JSON.parse(text) : null;
  if (status !== 0 || output?.error) throw failed("invalid_sheet", output?.error ?? "The CSV table could not be handled.");
  return output;
}

const toPatch = (patch: { start_byte: number; end_byte: number; replacement: string } | null) =>
  patch ? { startByte: patch.start_byte, endByte: patch.end_byte, replacement: patch.replacement } : null;

const HEARTH_LAYOUT_PATH = ".frostflake/home/layout.json";
const MAX_HEARTH_LAYOUT_BYTES = 1024 * 1024;

const messages = {
  invalid_range: "The selection must start and end at character boundaries.",
  invalid_utf8: "The note is not valid UTF-8.",
  invalid_revision: "The revision is malformed.",
  overlapping_patches: "The edits overlap, so none was saved.",
};

/** One worker per page; created on the first syntax request. */
let syntaxReader: SyntaxWorker | undefined;

function failed(code: string, message: string): CommandError {
  return { kind: "failed", code, message };
}

function describe(error: unknown) {
  // A shaped failure keeps its sentence; a bare browser error is named by
  // its kind, never dumped (its text can carry the vault's storage path).
  return describeHostError(error);
}

/** A raw DOMException must never travel from a store into the UI's status
 * line, where `error.message` would print the browser's own sentence. */
function shapeHostError(error: unknown, site?: string): unknown {
  if (isShapedHostError(error)) return error;
  // Safe diagnostic for the dev console: real browser name and call site,
  // never the browser message (it can carry a vault path) or note content.
  if (error instanceof DOMException && site) {
    console.debug(`[frostflake] browser storage failure: ${formatBrowserDetail(error, site, sessionElapsed())}`);
  }
  const shape = failed("host_unavailable", describeHostError(error, site));
  if (error instanceof DOMException && site) {
    return { ...shape, detail: formatBrowserDetail(error, site, sessionElapsed()) };
  }
  return shape;
}

/** Call every host method through one boundary that shapes raw store errors. */
function shapeHost(host: NoteHost): NoteHost {
  return new Proxy(host, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function" || property === "then") return value;
      const method = value as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => {
        let result: unknown;
        try {
          result = method.apply(target, args);
        } catch (error) {
          throw shapeHostError(error, String(property));
        }
        if (result && typeof (result as Promise<unknown>).then === "function") {
          return (result as Promise<unknown>).catch((error) => { throw shapeHostError(error, String(property)); });
        }
        return result;
      };
    },
  });
}

function snapshot(path: string, bytes: Uint8Array, revision: string): Snapshot {
  // Keep the BOM in the source so byte offsets match the stored note.
  const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  return { path, source, revision };
}

/**
 * Blob URLs for attachments in server mode, where the session's store is
 * in memory and its URLs are revoked when the session ends.
 */
export type AttachmentSource = {
  objectUrl?: (path: string, type: string) => Promise<string | null>;
  releaseUrl?: (url: string) => void;
};

/**
 * The daily-notes settings when the caller passes none: one note per day in
 * `Daily/`, no template, no carry-over.
 */
const DEFAULT_DAILY: DailySettings = { folder: "Daily", format: "YYYY-MM-DD", template: null, carryOver: false };

/** Where a Frostflake vault keeps its object types (docs/objects.md). */
const TYPES_PATH = ".frostflake/types.json";
/** Where a Frostflake vault keeps its sidebar pin list, so it syncs. */
const PINNED_PATH = ".frostflake/pinned.json";
/** Where a Frostflake vault keeps its task-filter setting. */
const TASKS_PATH = ".frostflake/tasks.json";
const RULES_PATH = ".frostflake/rules.json";

/** Where an external Obsidian vault keeps its settings; its `attachmentFolderPath` decides the import folder. */
const APP_JSON_PATH = ".obsidian/app.json";
/** The largest attachment a host imports, as the desktop caps it (64 MiB). */
const MAX_IMPORT_BYTES = 64 * 1024 * 1024;
/** The longest file a browser's own folder takes. It is copied piece by piece, but moving or deleting it later reads it whole. */
const MAX_LONG_FILE = 1024 * 1024 * 1024;

const hidden = (path: string) => path.split("/").some((part) => part.startsWith("."));

/** Nothing new goes into a hidden folder such as `.obsidian` or `.trash`, as in the desktop core. */
function refuseHidden(path: string): void {
  if (hidden(path)) throw failed("invalid_path", `${path} is in a hidden folder.`);
}

/** Refuses a file name that is not one plain name (no separators, no traversal, not hidden), as the core does. */
function checkImportName(name: string): void {
  if (name === "" || name.includes("/") || name.includes("\\") || name.includes("\0")
    || name === "." || name === ".." || name.startsWith(".") || name.trim() !== name || name.endsWith(".")) {
    throw failed("invalid_attachment_name", "The file name must be one plain name: no path, no separators, not hidden.");
  }
}

/** The vault's `.frostflake/types.json` text, or null when it has none. */
async function typesText(store: NoteStore): Promise<string | null> {
  const bytes = await store.readBytes(TYPES_PATH);
  if (bytes === null) return null;
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

const PROPERTY_TYPES_PATH = ".obsidian/types.json";

async function readTextFile(store: Pick<NoteStore, "readBytes">, path: string): Promise<string | null> {
  const bytes = await store.readBytes(path);
  if (bytes === null) return null;
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

/** The vault's templates folder from its Obsidian configs, else Templates. */
async function templatesFolder(store: Pick<NoteStore, "readBytes">): Promise<string> {
  const found = await detectConventionsVia(store);
  return found.templates_folder ?? "Templates";
}

async function detectConventionsVia(store: Pick<NoteStore, "readBytes">) {
  // Filled by the host's detectConventions; a light copy here keeps the
  // helper above free of the full core call ordering.
  const files: [string, string][] = [];
  for (const path of DETECTION_CONFIGS) {
    const text = await readTextFile(store, path).catch(() => null);
    if (text !== null) files.push([path, text]);
  }
  const coreText = files.find(([path]) => path === ".obsidian/templates.json")?.[1];
  const templaterText = files.find(([path]) => path.includes("templater"))?.[1];
  const pick = (json: string | undefined, key: string): string | null => {
    if (!json) return null;
    try {
      const value = JSON.parse(json)?.[key];
      return typeof value === "string" ? value : null;
    } catch { return null; }
  };
  const folder = pick(coreText, "folder") ?? pick(templaterText, "templates_folder");
  return { templates_folder: folder ? folder.replace(/\/+$/, "") : null };
}

/** Every definition template in the templates folder: [path, source][]. */
async function definitionTemplates(store: Pick<NoteStore, "readBytes" | "list">, core: Core): Promise<[string, string][]> {
  return definitionsOf(await templateNotes(store), core);
}

async function definitionsOf(notes: [string, string][], core: Core): Promise<[string, string][]> {
  const out: [string, string][] = [];
  for (const note of notes) if (await core.hasDefinition(note[1]).catch(() => false)) out.push(note);
  return out;
}

/** Every note directly in the templates folder: [path, source][]. */
async function templateNotes(store: Pick<NoteStore, "readBytes" | "list">): Promise<[string, string][]> {
  const folder = await templatesFolder(store);
  const prefix = folder ? `${folder}/` : "";
  const out: [string, string][] = [];
  for (const path of await store.list()) {
    if (!path.startsWith(prefix)) continue;
    if (path.slice(prefix.length).includes("/")) continue;
    const text = await readTextFile(store, path).catch(() => null);
    if (text !== null) out.push([path, text]);
  }
  out.sort((a, b) => a[0].localeCompare(b[0]));
  return out;
}

const NOTEBOOK_PATH = ".frostflake/notebook.json";
const notebookDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const notebookEncoder = new TextEncoder();

async function notebookKind(core: Core, store: Pick<NoteStore, "readBytes">): Promise<NotebookKind> {
  const marker = await readTextFile(store, NOTEBOOK_PATH);
  return marker === null ? "folders" : core.notebook({ op: "kind", marker });
}

/** What a new File object starts from; without it, it is only the link. */
async function fileTemplate(core: Core, store: NoteStore): Promise<{ types?: string; template?: string; now?: ReturnType<typeof localNow> }> {
  try {
    const types = await browserObjectTypes(core, store);
    const type = types.types.find(({ name }) => name === "File");
    const template = type && await readTextFile(store, type.default_template ?? type.template);
    return template ? { types: JSON.stringify(types), template, now: localNow() } : {};
  } catch { return {}; }
}

function objectPlacement(core: Core, path: string, plural?: string): Promise<string> {
  return core.notebook({ op: "placement", kind: "objects", path, plural });
}

function registryKind(word: string | undefined) {
  switch (word) {
    case "text": case "number": case "checkbox": case "date": case "list": return word;
    case "tags": case "aliases": return "list";
    case "datetime": return "date";
    default: return undefined;
  }
}

async function browserObjectTypes(core: Core, store: Pick<NoteStore, "readBytes" | "list">): Promise<ObjectTypes> {
  const notes = await templateNotes(store);
  const set = await core.objectDefinitions(await definitionsOf(notes, core));
  const marked = notes.filter(([, source]) => source.includes("frostflake"));
  for (const type of set.types) {
    const { templates, default: chosen } = await core.notebook<{ templates: string[]; default: string | null }>(
      { op: "further_templates", notes: marked, name: type.name });
    if (templates.length) type.templates = templates;
    if (chosen) type.default_template = chosen;
  }
  if (await notebookKind(core, store) === "folders") return set;
  const source = await readTextFile(store, PROPERTY_TYPES_PATH);
  const registry: Record<string, string> = source === null ? {} : JSON.parse(source);
  return {
    ...set,
    types: await Promise.all(set.types.map(async (type) => ({
      ...type,
      base: await objectPlacement(core, `${type.plural ?? type.folder}.base`),
      properties: type.properties.map((property) => ({
        ...property,
        kind: property.kind === "link" || property.own ? property.kind : registryKind(registry[property.key]) ?? property.kind,
      })),
    }))),
  };
}

type ObjectMutation<P> = { plan: P; changes: FolderChange[] };
/** `companions` are the hidden notes with the properties of canvases, drawings and tables. */
type LockedNotebook = Pick<NoteStore, "readBytes" | "list"> & { companions(): Promise<string[]> };
type NotebookOperation = "schema" | "type" | "bulk";

/** Whether a note is the File object of the attachment. */
function isObjectOf(core: Core, source: string, attachment: string): boolean {
  const fields = new Map(core.properties(source).properties ?? []);
  return fields.get("type") === "File" && fields.get("file") === `[[${attachment}]]`;
}

function mutationReceipt(id: string, changes: FolderChange[]): ObjectOperationReceipt {
  return { id, files: changes.filter(({ before, after }) => !sameValue(before, after)).map(({ path }) => path) };
}

function spliceBytes(core: Core, bytes: Uint8Array, patches: ByteSplice[]): Uint8Array {
  if (!patches.length) return bytes;
  const result = core.applyPatches(bytes, core.revision(bytes), patches.map((patch) => ({
    startByte: patch.start_byte, endByte: patch.end_byte, replacement: patch.replacement,
  })));
  if (!result.ok) throw failed("conflict", "A planned edit could not be applied to its original bytes.");
  return result.bytes;
}

/** The one splice that turns `before` into `after`, on whole characters; null when nothing changes. */
function byteDifference(before: Uint8Array, after: Uint8Array): ByteSplice | null {
  if (sameValue(before, after)) return null;
  const inside = (bytes: Uint8Array, at: number) => at < bytes.length && (bytes[at] & 0xc0) === 0x80;
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  while (inside(before, start) || inside(after, start)) start -= 1;
  let end = before.length;
  let to = after.length;
  while (end > start && to > start && before[end - 1] === after[to - 1]) { end -= 1; to -= 1; }
  while (inside(before, end) || inside(after, to)) { end += 1; to += 1; }
  return { start_byte: start, end_byte: end, replacement: notebookDecoder.decode(after.subarray(start, to)) };
}

async function previewBrowserSchema(
  core: Core, view: LockedNotebook, typeName: string, change: SchemaChange,
): Promise<ObjectMutation<SchemaChangePlan>> {
  const type = (await browserObjectTypes(core, view)).types.find((candidate) => candidate.name === typeName);
  if (!type) throw failed("unknown_type", "Unknown object type.");
  const set = await browserObjectTypes(core, view);
  const others = set.types.filter(({ name }) => name !== typeName);
  const changed = "key" in change ? change.key : "";
  const property = type.properties.find(({ key }) => key === changed);
  if (change.action === "remove_type") {
    const user = others.find((other) => other.properties.some(({ target }) => target === typeName));
    if (user) throw failed("type_in_use", `"${user.name}" links to this type.`);
  } else if (change.action === "rename_type") {
    const plural = change.plural.toLowerCase();
    if (others.some((other) => other.name === change.to || (other.plural ?? other.folder).toLowerCase() === plural)) {
      throw failed("exists", "Another type already has this name.");
    }
  } else if (change.action === "add" ? property : !property) {
    throw failed(property ? "property_exists" : "unknown_property", "The property action does not match the type's schema.");
  }
  if (change.action === "rename" && type.properties.some(({ key }) => key === change.to)) {
    throw failed("property_exists", "This type already declares the destination property.");
  }
  if ((change.action === "add" || change.action === "define") && change.target !== undefined
    && !set.types.some(({ name }) => name === change.target)) {
    throw failed("unknown_type", "The link points at no known type.");
  }
  const registryBytes = await view.readBytes(PROPERTY_TYPES_PATH);
  const registrySource = registryBytes === null ? null : notebookDecoder.decode(registryBytes);
  const registry: Record<string, string> = registrySource === null ? {} : JSON.parse(registrySource);
  if (registry === null || typeof registry !== "object" || Array.isArray(registry)) {
    throw failed("invalid_json", "The property registry must be a JSON object.");
  }
  const registry_revision = registryBytes === null ? null : core.revision(registryBytes);
  let registryAfter = registryBytes;
  /** The kind this type has to say itself, since the rest of the vault means something else by the key. */
  let own: { kind: string | null } | undefined;
  if (change.action === "add" || change.action === "rename" || change.action === "define") {
    const key = change.action === "rename" ? change.to : change.key;
    const says = change.action === "rename" && !property!.own && property!.kind !== "link" && Object.hasOwn(registry, change.key);
    const kind = change.action === "rename" ? property!.kind : change.kind;
    const word = says ? registry[(change as { key: string }).key] : kind === "link" ? "text" : kind;
    const registered = Object.hasOwn(registry, key);
    const shared = others.some((other) => other.properties.some((item) => item.key === key));
    const differs = registered ? registry[key] !== word && registryKind(registry[key]) !== registryKind(word)
      : change.action === "define" && shared && (property!.kind === "link" ? "text" : property!.kind) !== word;
    // A property only this type has takes its kind along.
    own = { kind: differs && (shared || change.action !== "define") && kind !== "link" ? kind : null };
    if (differs ? !shared && change.action === "define" : !registered) {
      registryAfter = notebookEncoder.encode(await core.notebook<string>({ op: "registry", source: registrySource, key, kind, word }));
    }
  }
  const changes: FolderChange[] = [];
  const files: SchemaChangePlan["files"] = [];
  for (const path of await view.list()) {
    if (!/\.md$/i.test(path)) continue;
    const before = await view.readBytes(path);
    if (!before) throw failed("conflict", "A note disappeared while planning the schema change.");
    const source = notebookDecoder.decode(before);
    if (path !== type.template && core.properties(source).properties?.find(([key]) => key === "type")?.[1] !== typeName) {
      if (change.action === "rename_type" && others.some(({ template }) => template === path)) {
        const splice = await core.notebook<ByteSplice | null>({ op: "retarget", source, from: typeName, to: change.to });
        if (splice) {
          files.push({ path, expected_revision: core.revision(before), splice });
          changes.push({ path, before, after: spliceBytes(core, before, [splice]) });
        }
      }
      continue;
    }
    const edit = await core.notebook<{ splice: ByteSplice | null; former_value?: unknown }>({ op: "schema", source, change, template: path === type.template, ...(own ? { own } : {}) });
    const after = spliceBytes(core, before, edit.splice === null ? [] : [edit.splice]);
    if (path === type.template && (change.action === "remove" || change.action === "rename")) {
      const templates = await definitionTemplates(view, core);
      const revised: [string, string][] = templates.map(([candidate, text]) =>
        [candidate, candidate === path ? notebookDecoder.decode(after) : text]);
      const edited = (await core.objectDefinitions(revised)).types.find(({ name }) => name === typeName);
      if (!edited || edited.properties.some(({ key }) => key === change.key)) {
        throw failed("unsupported_frontmatter_layout", "The template still declares the old property.");
      }
    }
    files.push({ path, expected_revision: core.revision(before), ...edit });
    const removed = change.action === "remove_type" && (path === type.template || type.templates?.includes(path));
    changes.push({ path, before, after: removed ? null : after });
  }
  const overview = await view.readBytes(type.base);
  let base_revision: string | null = null;
  if (overview !== null) {
    const next = notebookEncoder.encode(await core.notebook<string>({ op: "overview", source: notebookDecoder.decode(overview), type_name: typeName, change }));
    const to = change.action === "rename_type" ? await objectPlacement(core, `${change.plural}.base`) : type.base;
    // Reviewed like every other file: an edit after the preview makes the plan stale instead of being written over.
    base_revision = core.revision(overview);
    files.push({ path: type.base, expected_revision: base_revision, splice: byteDifference(overview, next), ...(to === type.base ? {} : { to }) });
    if (change.action === "remove_type" && !changes.some(({ after }) => after !== null)) {
      // With no object left it is a list of nothing, and would be in the way of a new type of this name.
      changes.push({ path: type.base, before: overview, after: null });
    } else if (to !== type.base) {
      // The overview is named after the type, so its saved views move along.
      if (await view.readBytes(to) !== null) throw failed("exists", "Another overview already has this name.");
      changes.push({ path: to, before: null, after: next }, { path: type.base, before: overview, after: null });
    } else if (!sameValue(overview, next)) changes.push({ path: type.base, before: overview, after: next });
  }
  if (!files.some(({ path }) => path === type.template)) throw failed("missing_template", "The type's template is unavailable.");
  changes.push({ path: PROPERTY_TYPES_PATH, before: registryBytes, after: registryAfter });
  const digest = await sha256(notebookEncoder.encode(JSON.stringify([typeName, change, files, base_revision, registry_revision])));
  return { plan: { id: `schema-${digest}`, files, base_revision, registry_revision }, changes };
}

function planPinnedMove(core: Core, text: string | null, from: string, to: string | null) {
  if (text === null) return null;
  let paths: string[];
  try {
    paths = pinnedPaths(text);
  } catch {
    throw failed("invalid_pinned", "pinned.json is not valid JSON.");
  }
  if (!paths.includes(from)) return null;
  if (to !== null && paths.includes(to)) {
    throw failed("already_pinned", `${to} is already pinned.`);
  }
  // Plan through the core: unpin + pin at the old index (a move), or unpin
  // (a delete). The core validates the whole file first, so a malformed
  // file is refused before anything is written.
  let planned: string | null;
  try {
    const index = paths.indexOf(from);
    const removed = core.pinnedPlan(text, "unpin", from);
    if (removed === null) return null;
    planned = to === null ? removed : core.pinnedPlan(removed, "pin", to, index);
  } catch (error) {
    throw shapedObject(error);
  }
  if (planned === null) return null;
  return { text: planned, revision: core.revision(new TextEncoder().encode(text)) };
}

async function previewBrowserType(
  core: Core, view: LockedNotebook, path: string, newType: string, mode: TypeChangeMode,
): Promise<ObjectMutation<TypeChangePlan>> {
  if (!/\.md$/i.test(path) || path.split("/").some((part) => !part || part.startsWith("."))) {
    throw failed("invalid_object", "Choose a typed Markdown note.");
  }
  const set = await browserObjectTypes(core, view);
  if (set.types.some((candidate) => candidate.template === path || candidate.templates?.includes(path))) throw failed("invalid_object", "A template is a type definition.");
  const destination = set.types.find((candidate) => candidate.name === newType);
  if (!destination) throw failed("unknown_type", "Unknown object type.");
  const to = await objectPlacement(core, path, destination.plural ?? destination.folder);
  const paths = await view.list();
  const beside = await view.companions();
  if (to !== path && paths.some((candidate) => sameNameKey(candidate) === sameNameKey(to))) {
    throw failed("exists", "The destination already exists.");
  }
  const notes: { path: string; source: string }[] = [];
  const canvases: { path: string; source: string }[] = [];
  const contents = new Map<string, Uint8Array>();
  for (const candidate of [...paths, ...beside]) {
    if (!/\.(md|canvas)$/i.test(candidate)) continue;
    const value = await view.readBytes(candidate);
    if (!value) throw failed("conflict", "A file disappeared while planning the move.");
    const source = notebookDecoder.decode(value);
    (/\.canvas$/i.test(candidate) ? canvases : notes).push({ path: candidate, source });
    contents.set(candidate, value);
  }
  const bytes = contents.get(path);
  if (!bytes) throw failed("not_found", "The note is unavailable.");
  const linkPlan: ReturnType<Core["planFolderLinks"]> = to === path ? { edits: [], problems: [] } : core.planFolderLinks(notes, paths, path, to);
  if (linkPlan.problems.length) throw failed("link_problems", "Moving the note would change existing link targets.");
  if (to !== path) {
    // The existing canvas resolver reports the file cards that resolve to
    // either spelling. Only cards that pointed at this note may follow it.
    const cards = core.planBrokenLinks([], [], path, canvases, paths);
    const relocatedPaths = paths.map((candidate) => candidate === path ? to : candidate);
    const resolvedAfter = core.planBrokenLinks([], [], to, canvases, relocatedPaths);
    const cardKey = (card: BrokenLink) => JSON.stringify([card.path, card.start_byte, card.end_byte]);
    const oldKeys = new Set(cards.map(cardKey));
    if (resolvedAfter.some((card) => !oldKeys.has(cardKey(card)))) {
      throw failed("link_problems", "Moving the note would change the target of an existing canvas card.");
    }
    for (const card of cards) {
      linkPlan.edits.push({
        path: card.path, start_byte: card.start_byte, end_byte: card.end_byte,
        removed: card.link, inserted: JSON.stringify(to),
      });
    }
  }
  const patches = new Map<string, ByteSplice[]>();
  for (const link of linkPlan.edits) {
    const at = link.path === to ? path : link.path;
    const list = patches.get(at) ?? [];
    list.push({ start_byte: link.start_byte, end_byte: link.end_byte, replacement: link.inserted });
    patches.set(at, list);
  }
  const linked = spliceBytes(core, bytes, patches.get(path) ?? []);
  const request = { op: "type", destination: coreType(destination), mode };
  const { kept, ...frontmatter } = await core.notebook<ByteSplice & { kept: string[] }>({ ...request, source: notebookDecoder.decode(bytes) });
  const relocated = await core.notebook<ByteSplice>({ ...request, source: notebookDecoder.decode(linked) });
  frontmatter.replacement = relocated.replacement;
  const updated = spliceBytes(core, linked, [relocated]);
  const changes: FolderChange[] = to === path
    ? [{ path, before: bytes, after: updated }]
    : [{ path, before: bytes, after: null }, { path: to, before: null, after: updated }];
  for (const [at, edits] of patches) {
    if (at === path) continue;
    const before = contents.get(at);
    if (!before) throw failed("conflict", "A linked note disappeared while planning the move.");
    changes.push({ path: at, before, after: spliceBytes(core, before, edits) });
  }
  if (to !== path) {
    const before = await view.readBytes(PINNED_PATH);
    const text = before === null ? null : notebookDecoder.decode(before);
    const planned = planPinnedMove(core, text, path, to);
    if (planned !== null) {
      changes.push({ path: PINNED_PATH, before, after: notebookEncoder.encode(planned.text) });
    }
  }
  const revisions = changes.map(({ path, before, after }) => [
    path, before instanceof Uint8Array ? core.revision(before) : null,
    after instanceof Uint8Array ? core.revision(after) : null,
  ]);
  const digest = await sha256(notebookEncoder.encode(JSON.stringify([newType, mode, revisions])));
  return {
    plan: { id: `type-${digest}`, from: path, to, expected_revision: core.revision(bytes), frontmatter, kept, links: linkPlan.edits,
      ...(linkPlan.unwritten?.length ? { unwritten: linkPlan.unwritten } : {}) },
    changes,
  };
}

/** The same plan as the native hosts make, from the whole notebook. */
/** Changes that leave every file where it is, so no canvas can mention them. */
const NO_CANVASES = new Set<BulkChange["action"]>(["add_dates", "rename_property", "change_kind", "default_template", "fill_property"]);

async function previewBrowserBulk(
  core: Core, session: FolderSession, view: LockedNotebook, change: BulkChange,
): Promise<ObjectMutation<BulkPlan>> {
  const paths = await view.list();
  const beside = await view.companions();
  const sources = new Map<string, Uint8Array>();
  const read = async (path: string): Promise<string | null> => {
    const bytes = await view.readBytes(path);
    if (bytes === null) return null;
    sources.set(path, bytes);
    return notebookDecoder.decode(bytes);
  };
  const all = async (extension: RegExp, among = paths): Promise<[string, string][]> => {
    const found: [string, string][] = [];
    for (const path of among) {
      if (!extension.test(path)) continue;
      // A note that is no text stays out; the plan names it.
      const text = await read(path).catch(() => null);
      if (text !== null) found.push([path, text]);
    }
    return found;
  };
  const merge = change.action === "merge_objects";
  const answer = await core.notebook<{ plan: BulkPlan } | { refused: { code: string; at: string | null } }>({
    op: "bulk", change,
    vault: {
      // The properties of canvases, drawings and tables link to notes; no link leads to them.
      notes: await all(/\.md$/i, [...paths, ...beside]), paths,
      canvases: NO_CANVASES.has(change.action) ? [] : await all(/\.canvas$/i),
      bases: await all(/\.base$/i),
      templates: await templatesFolder(view),
      registry: await read(PROPERTY_TYPES_PATH),
      pinned: await read(".frostflake/pinned.json"),
      trash: merge ? (await session.inventory()).map(({ path }) => path).filter((path) => path.startsWith(".trash/")) : [],
      now: noteTime(), now_ms: Date.now(),
    },
  });
  if ("refused" in answer) {
    const { code, at } = answer.refused;
    throw Object.assign(failed(code, at ? `The change cannot be made because of ${JSON.stringify(at)}.` : "The change cannot be made."), { related_path: at });
  }
  const changes: FolderChange[] = [];
  for (const file of answer.plan.files) {
    const before = file.expected_revision === null ? null : sources.get(file.path) ?? null;
    if ((before === null ? null : core.revision(before)) !== file.expected_revision
      || (before === null && await session.readBytes(file.path) !== null)) {
      throw failed("conflict", "A file changed while planning.");
    }
    const after = file.splice ? spliceBytes(core, before!, [file.splice]) : file.source === undefined ? before : notebookEncoder.encode(file.source);
    if (file.to) {
      if (await session.readBytes(file.to) !== null) throw failed("conflict", "A file changed while planning.");
      changes.push({ path: file.to, before: null, after });
    }
    changes.push({ path: file.path, before, after: file.to ? null : after });
  }
  return { plan: { ...answer.plan, id: `bulk-${answer.plan.id}` }, changes };
}

function objectNotebookMethods(core: Core, store: NoteStore, onWrite: () => void, changed: () => void): Partial<NoteHost> {
  // A folder the user picked has no journal: it takes edits of files, no more.
  const plain = store.withFolders ? null : editSession(store, (bytes) => core.revision(bytes));
  const run = <T>(task: (session: FolderSession, view: LockedNotebook) => Promise<T>, anyNotebook = false) =>
    (plain ? (act: (session: FolderSession) => Promise<T>) => act(plain) : store.withFolders!.bind(store) as (act: (session: FolderSession) => Promise<T>) => Promise<T>)(async (session) => {
      const view: LockedNotebook = {
        readBytes: (path) => session.readBytes(path),
        list: async () => (await session.inventory())
          .filter(({ path, directory }) => !directory && !path.split("/").some((part) => part.startsWith(".")))
          .map(({ path }) => path).sort(),
        companions: async () => (await session.inventory())
          .filter(({ path, directory }) => { const owner = companionOwner(path); return !directory && owner !== null && !hidden(owner); })
          .map(({ path }) => path).sort(),
      };
      if (!anyNotebook && await notebookKind(core, view) !== "objects") throw failed("not_object_notebook", "This operation requires an object notebook.");
      return task(session, view);
    });
  const idFor = (operation: NotebookOperation, id: string) => {
    if (!new RegExp(`^${operation}-[a-f0-9]{64}-[a-f0-9]{32}$`).test(id)) throw failed("invalid_receipt", "Invalid object operation ID.");
    return id;
  };
  const apply = <P extends { id: string }>(
    operation: NotebookOperation, id: string, prepare: (view: LockedNotebook, session: FolderSession) => Promise<ObjectMutation<P>>, anyNotebook = false,
  ) => run(async (session, view) => {
    const existing = await session.receipt(idFor(operation, id));
    if (existing) return mutationReceipt(id, existing.changes);
    const { plan, changes } = await prepare(view, session);
    if (!id.startsWith(`${plan.id}-`)) throw failed("conflict", "The notebook changed. Preview the operation again.");
    await session.commit({ receipt: { id, from: "", to: "" }, changes });
    changed();
    onWrite();
    return mutationReceipt(id, changes);
  }, anyNotebook);
  const undo = (operation: NotebookOperation, id: string, keep = false) => run(async (session) => {
    const original = await session.receipt(idFor(operation, id));
    if (!original) throw failed("invalid_receipt", "No matching operation receipt.");
    const undoId = `${id}-undo`;
    const existing = await session.receipt(undoId);
    if (existing) return mutationReceipt(undoId, existing.changes);
    const changes = original.changes.map(({ path, before, after }) => ({ path, before: after, after: before }));
    // Only files that were edited where they are can be left out one by one.
    const partial = keep && changes.every(({ before, after }) => before instanceof Uint8Array && after instanceof Uint8Array);
    const kept: string[] = [];
    for (const change of changes) {
      if (sameValue(await session.readBytes(change.path), change.before)) continue;
      if (!partial) throw failed("conflict", "A file changed after the notebook operation.");
      kept.push(change.path);
    }
    const back = changes.filter(({ path }) => !kept.includes(path));
    if (!back.length) throw failed("conflict", "Every file changed after the notebook operation.");
    await session.commit({ receipt: { id: undoId, from: "", to: "" }, changes: back });
    changed();
    onWrite();
    return { ...mutationReceipt(undoId, back), ...(kept.length ? { kept } : {}) };
  }, operation === "bulk");
  const newPreview = <P extends { id: string }>(plan: P): P => ({
    ...plan, id: `${plan.id}-${crypto.randomUUID().replaceAll("-", "")}`,
  });
  /** A rename in the notes a base lists needs no types. */
  const listed = (change: BulkChange) => change.action === "rename_property" && !!change.only;
  const bulk: Partial<NoteHost> = {
    previewBulkChange: (change) => run(async (session, view) => newPreview((await previewBrowserBulk(core, session, view, change)).plan), listed(change)),
    applyBulkChange: (change, id) => apply("bulk", id, async (view, session) => {
      const made = await previewBrowserBulk(core, session, view, change);
      if (made.plan.differences.some(({ picked }) => picked === null)) {
        throw failed("undecided", "Choose a value for every property that differs.");
      }
      return made;
    }, listed(change)),
    undoBulkChange: (id, keep) => undo("bulk", id, keep),
  };
  if (plain) return { renameListed: true, ...bulk };
  return {
    renameListed: true,
    previewSchemaChange: (type, change) => run(async (_, view) => newPreview((await previewBrowserSchema(core, view, type, change)).plan)),
    applySchemaChange: (type, change, id) => apply("schema", id, (view) => previewBrowserSchema(core, view, type, change)),
    undoSchemaChange: (id) => undo("schema", id),
    previewTypeChange: (path, type, mode) => run(async (_, view) => newPreview((await previewBrowserType(core, view, path, type, mode)).plan)),
    applyTypeChange: (path, type, mode, id) => apply("type", id, (view) => previewBrowserType(core, view, path, type, mode)),
    undoTypeChange: (id) => undo("type", id),
    ...bulk,
  };
}

function pluralOf(name: string): string {
  const lower = name.toLowerCase();
  if (lower === "person") return "People";
  if (/[^aeiou]y$/i.test(name)) return `${name.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/i.test(name)) return `${name}es`;
  return `${name}s`;
}

function derivedBase(type: { folder: string; name: string }): string {
  if (!type.folder || type.folder.includes("{{")) return `${type.name}.base`;
  return `${type.folder.replace(/\/+$/, "")}/${type.name}.base`;
}

/** The vault's `.frostflake/pinned.json` text, or null when it has none. */
async function pinnedText(store: NoteStore): Promise<string | null> {
  const bytes = await store.readBytes(PINNED_PATH);
  if (bytes === null) return null;
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

/** The pinned paths of a pin file's text, core-validated (the file is small). */
function pinnedPaths(text: string | null): string[] {
  if (text === null) return [];
  const parsed = JSON.parse(text) as { pinned?: unknown };
  if (!Array.isArray(parsed.pinned)) return [];
  return parsed.pinned.filter((path): path is string => typeof path === "string");
}

// Bounds from pkm_core::conventions, applied before bytes reach the core.
const DETECTION_CONFIGS = [
  ".obsidian/daily-notes.json",
  ".obsidian/plugins/periodic-notes/data.json",
  ".obsidian/templates.json",
  ".obsidian/plugins/templater-obsidian/data.json",
];
const DETECTION_NOTES = 500;
const DETECTION_NOTE_BYTES = 8 * 1024;
const DETECTION_CONFIG_BYTES = 64 * 1024;

/**
 * Reads the vault through the same `NoteStore` API the sync settings use.
 * `readBytes` sees hidden paths such as `.obsidian/`, so no store exception is
 * needed: a missing config means the vault has no such setting.
 */
async function detectionRequest(store: NoteStore, rulesOnly = false): Promise<DetectionRequest> {
  const files: [string, string][] = [];
  const noteNames: string[] = [];
  const skipped: { path: string; reason: string }[] = [];
  // ignoreBOM:true keeps a leading BOM as U+FEFF, as Rust's read_to_string
  // does, so serde_json rejects a BOM'd config on both hosts.
  const decode = (bytes: Uint8Array) =>
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  for (const path of DETECTION_CONFIGS) {
    const bytes = await store.readBytes(path);
    if (bytes === null) continue;
    if (bytes.length > DETECTION_CONFIG_BYTES) {
      skipped.push({ path, reason: `too_large: ${bytes.length} bytes` });
      continue;
    }
    try {
      files.push([path, decode(bytes)]);
    } catch {
      skipped.push({ path, reason: "unreadable: invalid utf8" });
    }
  }
  let sampled = 0;
  // The filesystem walk skips dot entries; apply the same scope here.
  for (const path of await store.list()) {
    if (hidden(path)) continue;
    if (/\.base$/i.test(path)) {
      files.push([path, ""]);
    } else if (/\.md$/i.test(path)) {
      noteNames.push(path);
      if (rulesOnly || sampled >= DETECTION_NOTES) continue;
      const bytes = await store.readBytes(path);
      if (bytes === null) {
        skipped.push({ path, reason: "unreadable: missing" });
        continue;
      }
      let head = bytes.subarray(0, DETECTION_NOTE_BYTES);
      if (head.length === DETECTION_NOTE_BYTES) {
        const lastNewline = head.lastIndexOf(10);
        if (lastNewline >= 0) head = head.subarray(0, lastNewline + 1);
      }
      try {
        files.push([path, decode(head)]);
        sampled += 1;
      } catch {
        skipped.push({ path, reason: "unreadable: invalid utf8 prefix" });
      }
    }
  }
  return { files, note_names: noteNames, skipped };
}

async function notesWithType(store: NoteStore, core: Core, typeName: string, templatePath?: string): Promise<string[]> {
  const out: string[] = [];
  for (const path of await store.list()) {
    if (!/\.md$/i.test(path)) continue;
    if (templatePath !== undefined && path === templatePath) continue;
    const text = await readTextFile(store, path).catch(() => null);
    if (text === null) continue;
    const props = core.properties(text) as any;
    const type = (props?.properties ?? []).find(([key]: [string, unknown]) => key === "type")?.[1];
    if (type === typeName) out.push(path);
  }
  out.sort();
  return out;
}

function propertyMismatches(notes: { path: string; source: string }[], core: Core, property: string, kind: string): string[] {
  const out: string[] = [];
  for (const { path, source } of notes) {
    const props = core.properties(source) as any;
    const value = (props?.properties ?? []).find(([key]: [string, unknown]) => key === property)?.[1];
    if (value === undefined) continue;
    const fits = kind === "text" ? typeof value === "string"
      : kind === "number" ? typeof value === "number"
      : kind === "checkbox" ? typeof value === "boolean"
      : kind === "date" ? typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
      : kind === "datetime" ? typeof value === "string" && value.includes("T")
      : Array.isArray(value);
    if (!fits) out.push(path);
  }
  out.sort();
  return out;
}

/** One sentence a person can act on: which file is in the way. */
const nameTaken = (path: string) => failed("exists", `“${fileLabel(path)}” is already in this folder. Use another name or another folder.`);

/** The caret of a new object in bytes; the dates written since are before it. */
const cursorByte = (plan: PlannedObject, source: string): number | undefined =>
  plan.cursor_from_end == null ? undefined : new TextEncoder().encode(source).length - plan.cursor_from_end;

/** A file as the core takes it: no other field. */
const textOf = ({ path, source }: { path: string; source: string }) => ({ path, source });

const fileLabel = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/** The name a link gives a file, whatever its case and Unicode form. */
const linkName = (path: string) => fileLabel(sameNameKey(path));

/** A path key that treats case and Unicode form as one name, as case-insensitive disks do. */
function sameNameKey(path: string): string {
  return path.normalize("NFC").toLowerCase();
}

/** A core `{code, message}` refusal as the host's failed command error. */
function shapedObject(error: unknown): CommandError {
  const shaped = error as { code?: string; message?: string } | null;
  return failed(shaped?.code ?? "object_failed", shaped?.message ?? describe(error));
}

/** The Rust type parser rejects host-only `template_body`; strip it for core calls. */
function coreType(kind: any): any {
  const { template_body: _body, ...clean } = kind;
  return clean;
}

/** A property says its kind itself where the vault has another one by its name, as `Property::settle_kind` does. */
async function settleKinds(store: Pick<NoteStore, "readBytes">, properties: any[]): Promise<{ source: string | null; fresh: any[] }> {
  const source = await readTextFile(store, PROPERTY_TYPES_PATH);
  const registry: Record<string, string> = source === null ? {} : JSON.parse(source);
  for (const property of properties) {
    delete property.own;
    const known = registryKind(registry[property.key]);
    if (property.kind !== "link" && known && known !== property.kind) property.own = true;
  }
  return { source, fresh: properties.filter(({ key, kind }) => kind !== "link" && !Object.hasOwn(registry, key)) };
}

/** Applying a template never copies its namespaced definition into a note. Only properties are looked at: the text may say the same words. */
function stripDefinitionBlock(core: Core, source: string): string {
  const head = sliceBytes(source, 0, textStart(core.blocks(source)));
  let inDefinition = false;
  const kept = head.split(/(?<=\n)/).filter((line) => {
    inDefinition = /^frostflake\s*:/.test(line) || (inDefinition && /^[ \t]/.test(line));
    return !inDefinition;
  });
  return kept.join("") + source.slice(head.length);
}

/**
 * Writes the type's base when it is missing. A base that differs is the
 * user's file: reported as base_modified, never overwritten.
 */
async function writeBase(store: NoteStore, core: Core, path: string, source: string, keepLinks: (path: string) => Promise<void>): Promise<ObjectBase> {
  const bytes = new TextEncoder().encode(source);
  const current = await store.readBytes(path);
  if (current !== null) {
    const same = current.length === bytes.length && current.every((byte, index) => byte === bytes[index]);
    return same ? { status: "unchanged", path } : { status: "base_modified", path };
  }
  try {
    await keepLinks(path);
    await store.writeIf(path, bytes, null);
  } catch (error) {
    return { status: "failed", path, message: describe(error) };
  }
  return { status: "created", path, revision: core.revision(bytes) };
}

/** The file where it is now, with the files whose links to it could not follow. */
const movedSnapshot = (moved: Snapshot, unwritten: { path: string }[] = []): Snapshot =>
  unwritten.length ? { ...moved, unlinked: unwritten.map(({ path }) => path) } : moved;

/** Largest attachment the browser loads into a blob URL, as the desktop does. */
const MAX_ATTACHMENT_BYTES = 64 * 1024 * 1024;
/** Largest text file shown read-only, as the desktop does. */
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
/** How long a download's or a tab's blob URL lives: long enough for the browser to start it. */
const RELEASE_AFTER_MS = 60_000;

/** A note host backed by browser storage and the shared core compiled to WebAssembly. */
export function browserHost(
  core: Core, files: NoteStore, onWrite: () => void = () => {}, attachments: AttachmentSource = {},
  pendingSync?: () => {
    pendingConflicts(): Promise<PendingConflict[]>;
    resolvePending(path: string, choice: string): Promise<boolean>;
    noteVersions(path: string): Promise<NoteVersion[]>;
    readNoteVersion(path: string, revision: string): Promise<{ path: string; revision: string; source: string }>;
  } | null,
  /** The vault id the draft side store is keyed by; null (server mode) keeps no drafts. */
  draftVaultId: string | null = null,
  /** An external folder opened read-only until the user confirms editing. */
  readOnly = false,
  /** Private local history, opened per vault; null in the server session. */
  snapshots: WebSnapshotStore | null = null,
): NoteHost {
  // What is written here must be found by the next search.
  const store = noticing(files, () => desk.stale());
  const desk = noteSearch(files, draftVaultId);
  const texts = longNotes(core);
  const model = draftVaultId === null ? null : searchModel(desk, draftVaultId, {
    runtime: modelRuntime(),
    start: () => new Worker(new URL("./model-worker.ts", import.meta.url), { type: "module" }),
    forget: removeVectors,
    // Each one holds the whole model in memory.
    workers: 1,
  });
  // The vault is read ahead, so that the first search has its answer.
  if (draftVaultId !== null && typeof Worker !== "undefined") setTimeout(() => void desk.search(searchRequest("")).catch(() => undefined), 0);
  // A model that is here reads the notes on its own, once the vault is open.
  if (model) setTimeout(() => void model.status().catch(() => undefined), 3_000);
  /**
   * The persistent draft side store (WEX-01/WEX-02), opened lazily beside
   * the vault store and never inside it. Null in server mode, whose
   * no-trace guard forbids browser storage: the editor then autosaves
   * only, exactly as before.
   */
  let draftsPromise: Promise<DraftStore | null> | undefined;
  if (!readOnly) void recoverConversion(core, store).catch(() => undefined);
  const drafts = (): Promise<DraftStore | null> => {
    draftsPromise ??= draftVaultId === null
      ? Promise.resolve(null)
      : openDraftStore(`${store.kind}:${draftVaultId}`).catch(() => null);
    return draftsPromise;
  };
  /**
   * The device's attachment-folder setting (Settings → Files), read fresh
   * for each import so a change applies at once. An external vault's own
   * `attachmentFolderPath` still wins (the planner reads it first); this
   * names the folder only for our own vaults. Empty means the default.
   * Returned as app.json-shaped text so the one core planner reads both.
   */
  const deviceAttachmentFolderSetting = (): string | null => {
    const folder = attachmentFolder();
    return folder && JSON.stringify({ attachmentFolderPath: folder });
  };
  /** The task settings file's text; empty when there is none. */
  const taskConfig = async (): Promise<string> => {
    const bytes = await store.readBytes(TASKS_PATH);
    return bytes === null ? "" : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  };
  /** The user's own rules file; null when this vault has none, and then nothing about it is loaded. */
  const rulesText = (files: Pick<NoteStore, "readBytes"> = store) => readTextFile(files, RULES_PATH).catch((error) => {
    // Bytes that are no text are rules nobody can read, like a text that is not JSON.
    if (error instanceof TypeError) return "";
    throw error;
  });
  /** One question to the shared core about the rules, refused the way hosts refuse. */
  const ruled = async (text: string | null, request: Record<string, unknown>): Promise<unknown> => {
    try {
      return await core.rules(text, request);
    } catch (error) {
      const shaped = error as { code?: string; message?: string };
      throw failed(shaped.code ?? "invalid_rules", shaped.message ?? describe(error));
    }
  };
  /** What finishing a capture does. Only the vault's own way asks the core. */
  const finishPlan = async (mode: string, folder: string): Promise<{ trash: boolean; folder: string | null; set: Record<string, Json> }> => {
    const flag = { processed: true };
    if (mode === "done") {
      const text = await rulesText();
      return text === null ? { trash: false, folder: null, set: flag }
        : await ruled(text, { op: "finish", mode, folder }) as Awaited<ReturnType<typeof finishPlan>>;
    }
    if (mode === "flag") return { trash: false, folder: null, set: flag };
    if (mode === "replace") return { trash: false, folder: null, set: { inbox: "processed" } };
    if (mode === "move" || mode === "archive") return { trash: false, folder, set: mode === "archive" ? flag : {} };
    throw failed("invalid_mode", `The processing mode ${mode} is not done, flag, replace, move, or archive.`);
  };
  /** The daily notes by the vault's own rule; null without one. */
  const ownDaily = async (settings: DailySettings) => ruledDaily(ruled, await rulesText(), settings, {
    paths: async () => (await store.list()).filter((path) => /\.md$/i.test(path) && !path.split("/").some((part) => part.startsWith("."))),
    templates: () => templatesFolder(store),
    read: async (path) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode((await store.read(path)).bytes),
  });
  const localDay = (): string => {
    const now = localNow();
    return `${now.year}-${String(now.month).padStart(2, "0")}-${String(now.day).padStart(2, "0")}`;
  };
  const allNotes = noteTexts(store);
  // Template files are shapes, not objects: none is a card or a row on any host.
  const bases = baseDesk(store, () => host.detectConventions!({ rulesOnly: true }).then((found) => found.templates_folder ?? "Templates").catch(() => null));
  type NoteTasks = { path: string; revision: string; tasks: VaultTask[]; properties?: Record<string, unknown> };
  /** Tasks by note, read again only when the note or the filter tag changed. */
  const taskCache = new Map<string, NoteTasks & { filter: string }>();
  /**
   * The tasks of every note outside hidden folders and the templates folder. With `current`
   * (the note a query stands in), the frontmatter of the notes with tasks
   * and of that note comes along, for a query that reads properties.
   */
  const vaultTasks = async (filter: string | null, current?: string): Promise<NoteTasks[]> => {
    const found: NoteTasks[] = [];
    const seen = new Set<string>();
    const templates = await templatesFolder(store);
    const notes = await allNotes((at) => !isTemplatePath(at, templates));
    const breathe = breather();
    for (const { path, source, revision } of notes) {
      await breathe();
      seen.add(path);
      let note = taskCache.get(path);
      if (!note || note.revision !== revision || note.filter !== (filter ?? "")) {
        // Most notes have neither a checkbox nor a Task type: do not ask about them.
        const tasks = /\[.\]|^["']?type["']?\s*:/mu.test(source)
          ? await core.tasks(source, { op: "list", path, filter }) as Omit<VaultTask, "revision">[] : [];
        note = { path, revision, filter: filter ?? "", tasks: tasks.map((task) => ({ ...task, revision })) };
        taskCache.set(path, note);
      }
      const wanted = current !== undefined && (note.tasks.length > 0 || path === current);
      const values = wanted ? core.properties(source).properties : null;
      if (note.tasks.length > 0 || wanted) found.push(values ? { ...note, properties: Object.fromEntries(values) } : note);
    }
    for (const path of taskCache.keys()) if (!seen.has(path)) taskCache.delete(path);
    return found;
  };
  /** Download URLs not yet released; all are revoked when the page goes away. */
  const downloads = new Set<string>();
  let listening = false;
  const releaseDownload = (url: string) => {
    if (downloads.delete(url)) (attachments.releaseUrl ?? URL.revokeObjectURL)(url);
  };
  /** A blob URL and its release: idempotent, so a second release is a no-op. */
  const holdUrl = (url: string, release: (url: string) => void): AttachmentUrl => {
    let released = false;
    return {
      url,
      release() {
        if (released) return;
        released = true;
        release(url);
      },
    };
  };
  const revokeUrl = (url: string) => URL.revokeObjectURL(url);
  const notFound = (path: string) => failed("not_found", `${path} is not in this vault.`);
  /**
   * The file an orphan copy's note was probably renamed or moved to. Files
   * with the copy's extension outside hidden folders are read (at most
   * 5,000); the shared core applies the rest of the rule.
   */
  const movedNote = async (copy: string, bytes: Uint8Array, paths: string[]) => {
    const extension = (path: string) => /\.[^./]*$/.exec(path.split("/").pop()!)?.[0].toLowerCase() ?? "";
    const wanted = extension(copy);
    const conflicted = new Set((await core.conflicts(paths)).map((item) => item.copy));
    const candidates: [string, Uint8Array][] = [];
    for (const path of paths) {
      if (candidates.length >= 5000) break;
      if (path === copy || conflicted.has(path) || extension(path) !== wanted
        || path.split("/").some((part) => part.startsWith(".")) || path.startsWith("Conflicts/Resolved/")) continue;
      try {
        candidates.push([path, (await store.read(path)).bytes]);
      } catch {
        // Gone since it was listed.
      }
    }
    return candidates.length ? await core.movedNote(copy, bytes, candidates) : null;
  };
  /**
   * Every note and movable file a move or delete may rewrite links in,
   * with revisions: notes read as text (non-UTF-8 skipped, as the desktop
   * walk skips them), sheets/canvases/bases by path.
   */
  const vaultForMove = async () => {
    const notes: { path: string; source: string; revision: string }[] = [];
    const files: string[] = [];
    const canvases: { path: string; source: string; revision: string }[] = [];
    const allPaths: string[] = [];
    const stored = await store.list();
    const visible = stored.filter((path) => !hidden(path));
    // Properties kept beside a canvas, drawing or table may link to what moves.
    const texts = [...visible.filter((path) => /\.md$/i.test(path)), ...stored.filter((path) => { const owner = companionOwner(path); return owner !== null && !hidden(owner); })];
    // Always the stored bytes, never what is kept in memory: links are rewritten in them.
    for (let from = 0; from < texts.length; from += 256) {
      const paths = texts.slice(from, from + 256);
      const read = store.readMany ? await store.readMany(paths)
        : await Promise.all(paths.map((path) => store.read(path).catch(() => null)));
      read.forEach((stored, index) => {
        if (!stored) return;
        try {
          const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stored.bytes);
          notes.push({ path: paths[index], source, revision: stored.revision });
        } catch {
          // Gone or not UTF-8 since listed: it has no links to rewrite.
        }
      });
    }
    for (const path of visible) {
      allPaths.push(path);
      if (/\.canvas$/i.test(path)) {
        files.push(path);
        try {
          const stored = await store.read(path);
          const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stored.bytes);
          canvases.push({ path, source, revision: stored.revision });
        } catch {
          // Gone or not UTF-8 since listed: it has no file cards to report.
        }
      } else if (/\.(csv|base|excalidraw)$/i.test(path)) {
        files.push(path);
      }
    }
    return { notes, files, canvases, allPaths };
  };
  /**
   * The planned edits of one file, if the text they were planned in has the
   * expected link at each of these places; null otherwise.
   */
  const linkPatches = (source: string, edits: { start_byte: number; end_byte: number; removed: string; inserted: string }[]) => {
    const bytes = notebookEncoder.encode(source);
    return edits.every((edit) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(edit.start_byte, edit.end_byte)) === edit.removed)
      ? edits.map((edit) => ({ startByte: edit.start_byte, endByte: edit.end_byte, replacement: edit.inserted })) : null;
  };
  /**
   * Before a file of any kind is made at `path`: links by name that would then
   * lead to it get the folder of the file they lead to now. Written first, so
   * whatever stops this in between, no link has changed where it leads. Most
   * files have a name of their own, and then nothing is read.
   */
  const keepLinks = async (path: string) => {
    const name = linkName(path);
    if (hidden(path) || !(await store.list()).some((other) => other !== path && !hidden(other) && linkName(other) === name)) return;
    const { notes: every, canvases, allPaths } = await vaultForMove();
    // Properties an earlier file left there go to the Trash.
    const notes = every.filter((note) => note.path !== companionPath(path));
    const plan = core.planMoveLinks(notes.map(textOf), allPaths.filter((at) => !/\.(md|canvas)$/i.test(at)), "", path, canvases.map(textOf));
    const said = fileLabel(path);
    if (plan.problems.length > 0) {
      throw failed("link_problems", `“${said}” was not made: a link in ${companionOwner(plan.problems[0].path) ?? plan.problems[0].path} could not keep the file it leads to.`);
    }
    const texts = new Map([...notes, ...canvases].map((text) => [text.path, text]));
    for (const at of new Set(plan.edits.map((edit) => edit.path))) {
      const { source, revision } = texts.get(at)!;
      const patches = linkPatches(source, plan.edits.filter((edit) => edit.path === at));
      const result = patches && await store.edit({ path: at, expectedRevision: revision, patches });
      if (!result?.ok) throw failed("link_update_failed", `“${said}” was not made: the links in ${companionOwner(at) ?? at} could not be written (${result?.error ?? "conflict"}).`);
    }
  };
  /**
   * Refuses a name the folder already has, in any case or Unicode form, and a
   * folder that is there in another one, as the vault on a disk does. `moved`
   * is the file that leaves its own name for this one.
   */
  const refuseTaken = async (path: string, moved?: string) => {
    const paths = await store.list();
    const wanted = sameNameKey(path);
    const clash = paths.find((other) => other !== moved && sameNameKey(other) === wanted);
    if (clash !== undefined) throw nameTaken(clash);
    for (let end = path.indexOf("/"); end >= 0; end = path.indexOf("/", end + 1)) {
      const folder = path.slice(0, end + 1);
      const key = sameNameKey(folder);
      const other = paths.map((at) => at.split("/").slice(0, folder.split("/").length - 1).join("/") + "/")
        .find((at) => at !== folder && sameNameKey(at) === key);
      if (other !== undefined) throw failed("equivalent_folder_exists", `The folder “${other.slice(0, -1)}” is already here, written differently. Use that one.`);
    }
  };
  /** Reads a trash sidecar's text (hidden paths read through the store). */
  const trashMetaFor = async (trashPath: string): Promise<TrashMeta | null> => {
    const metaPath = trashMetaPath(trashPath);
    if (!metaPath) return null;
    try {
      const bytes = await store.readBytes(metaPath);
      if (!bytes) return null;
      return parseTrashMeta(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      return null;
    }
  };
  /** Resolves one trash entry through its sidecar, else by derivation. */
  const resolveTrash = async (trashPath: string, name: string, deletedAtMs: number) => {
    const meta = await trashMetaFor(trashPath);
    const originalPath = meta?.original_path ?? originalPathFor(trashPath) ?? "";
    return {
      trashPath,
      originalPath,
      originalFolder: originalPath.includes("/") ? originalPath.slice(0, originalPath.lastIndexOf("/")) : "",
      name,
      deletedAtMs: meta?.deleted_at_ms ?? deletedAtMs,
      revision: "",
    };
  };

  /**
   * The pin file after `from` becomes `to` (a move) or is removed (a
   * delete), planned by the shared core: `{text, revision}` of the current
   * file when the list mentions `from`, else null (nothing to write). A
   * malformed pin file refuses the move/delete with its core code, so the
   * pin list is never silently desynced from the note it follows.
   */
  const pinnedAfter = async (from: string, to: string | null) =>
    planPinnedMove(core, await pinnedText(store), from, to);
  /** Writes a planned pin file revision-checked; a stale file is a conflict. */
  const writePinnedFile = async (planned: { text: string; revision: string }) => {
    const bytes = new TextEncoder().encode(planned.text);
    try {
      await store.writeIf(PINNED_PATH, bytes, planned.revision);
    } catch (error) {
      const now = await store.readBytes(PINNED_PATH);
      const current = now === null ? core.revision(new Uint8Array()) : core.revision(now);
      throw { kind: "conflict", current_revision: current };
    }
    onWrite();
  };
  /** The pin entries for `paths`: each marked missing when its note is gone. */
  const pinnedEntries = async (paths: string[]): Promise<PinnedEntry[]> => {
    const present = new Set(await store.list());
    return paths.map((path) => ({ path, missing: !present.has(path) }));
  };
  const dateRules = async (files: Pick<NoteStore, "readBytes" | "list">): Promise<DateRules> => ({
    templates: await templateNotes(files), registry: await readTextFile(files, PROPERTY_TYPES_PATH),
    // Settings nobody can read are none: they must not stop a save.
    // Read through `files`: under the lock of a change, the store itself would wait for it forever.
    rules: await rulesText(files).catch(() => null),
    daily_notes: await readTextFile(files, DETECTION_CONFIGS[0]).catch(() => null),
    periodic_notes: await readTextFile(files, DETECTION_CONFIGS[1]).catch(() => null),
  });
  const sessions = new EditSessions(core, () => dateRules(store));
  const text = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  /**
   * The user's edit of a note, or one made for them: the first save of a
   * session also writes the object's `updated`, in the same write. `at` says
   * where a byte of the text as planned is in the saved note.
   */
  const saveEdit = async (path: string, revision: string, patches: Parameters<NoteStore["edit"]>[0]["patches"], typing?: boolean) => {
    const current = await store.readBytes(path).catch(() => null);
    const edit = current !== null && core.revision(current) === revision
      ? await sessions.stamp(path, text(current), patches)
      : { patches, time: null, at: (byte: number) => byte };
    const result = await store.edit({ path, expectedRevision: revision, patches: edit.patches, typing });
    if (result.ok && result.revision !== revision) sessions.saved(path, edit.time);
    return { result, at: edit.at };
  };
  /** The pins of notes in a folder that moved follow it, each in its place. The folder is there already, so a list that
   *  cannot be written keeps them as missing. In the Trash a note keeps its pin, so Undo needs nothing. */
  const repinFolder = async (from: string, to: string) => {
    if (from.startsWith(".trash/") || to.startsWith(".trash/")) return;
    for (let tries = 0; tries < 3; tries += 1) {
      try {
        const text = await pinnedText(store);
        let next = text;
        for (const path of pinnedPaths(text)) {
          if (path !== from && !path.startsWith(`${from}/`)) continue;
          const now = pinnedPaths(next), there = to + path.slice(from.length);
          next = core.pinnedPlan(next, "unpin", path) ?? next;
          if (!now.includes(there)) next = core.pinnedPlan(next, "pin", there, now.indexOf(path)) ?? next;
        }
        if (text === null || next === null || next === text) return;
        await store.writeIf(PINNED_PATH, new TextEncoder().encode(next), core.revision(new TextEncoder().encode(text)));
        return;
      } catch { /* changed meanwhile, or no pin list at all */ }
    }
  };
  const folders = folderMethods(core, store, onWrite, (from, to) => { sessions.moved(from, to); return repinFolder(from, to); });
  // Nothing may stay in the browser without a vault of its own.
  let recorded: Promise<RecordingStore> | undefined;
  const recordings = () => recorded ??= import("./recordings.ts").then(({ diskRecordings, memoryRecordings }) => {
    const save = (request: ImportAttachmentRequest) => host.importAttachment!(request);
    const largest = store.createFile ? MAX_LONG_FILE : MAX_IMPORT_BYTES;
    return draftVaultId === null ? memoryRecordings(save, largest) : diskRecordings(draftVaultId, save, largest);
  });
  const host: NoteHost = {
    ...(readOnly ? {} : { ...folders, ...objectNotebookMethods(core, store, onWrite, () => sessions.clear()) }),
    notebookKind: () => notebookKind(core, store),
    spelling: browserSpelling(),
    async findFileWrapper(path) {
      if (await notebookKind(core, store) !== "objects") return null;
      const link = `[[${path}]]`;
      const folder = await templatesFolder(store);
      for (const note of await allNotes((at) => !at.startsWith(`${folder}/`))) {
        // Most notes are no File at all; their properties need no reading.
        if (!note.source.includes("File")) continue;
        const values = new Map(core.properties(note.source).properties ?? []);
        if (values.get("type") === "File" && values.get("file") === link) return note.path;
      }
      return null;
    },
    ...(readOnly ? {} : { async giveFileObject(path: string) {
      if (await notebookKind(core, store) !== "objects" || /[[\]|#\\\r\n]/.test(path)) return null;
      if (await store.readBytes(path) === null) throw failed("not_found", `${path} is gone.`);
      // The same bytes as the desktop app writes (object_of_file in notebook.rs).
      const link = `[[${path}]]`;
      const bytes = new TextEncoder().encode(`---\ntype: File\nfile: ${JSON.stringify(link)}\n---\n`);
      const name = `Files/${path.slice(path.lastIndexOf("/") + 1)}`;
      const taken = new Map((await store.list()).map((other) => [other.toLowerCase(), other]));
      for (let number = 1; number < 1000; number += 1) {
        const wanted = `${name}${number === 1 ? "" : ` ${number}`}.md`;
        const there = taken.get(wanted.toLowerCase());
        if (there) {
          const source = new TextDecoder().decode(await store.readBytes(there) ?? new Uint8Array());
          const values = new Map(core.properties(source).properties ?? []);
          if (values.get("type") === "File" && values.get("file") === link) return there;
          continue;
        }
        await store.writeIf(wanted, bytes, null);
        onWrite();
        return wanted;
      }
      return null;
    } }),
    async capabilities() {
      return { write: !readOnly, batch: false, recover: false, search: true };
    },
    // The visual Mermaid editor reads and plans through the same lazy core module.
    mermaidModel: (source, index) => core.mermaidModel(source, index),
    planMermaidEdit: (source, index, operations: MermaidOperation[]) => core.planMermaidEdit(source, index, operations),
    async readNote(path) {
      try {
        const note = await store.read(path);
        return snapshot(path, note.bytes, note.revision);
      } catch (error) {
        // A browser storage failure on an existing note is not a deleted
        // note. Check the store before choosing the words the user sees.
        let exists = false;
        let verified = false;
        try {
          exists = (await store.list()).includes(path);
          if (!exists) exists = (await store.readBytes(path)) !== null;
          verified = true;
        } catch { /* the store itself is unavailable: never claim the note is gone */ }
        const failure = noteReadFailure(path, exists, error, "host.readNote", verified, sessionElapsed());
        // The plain sentence stays the message; the safe detail travels in
        // its own field so the app can show it on demand, copyably.
        throw { ...failed(failure.code, failure.message), ...(failure.detail ? { detail: failure.detail } : {}) };
      }
    },
    async readArtifact(path, selection) {
      if (path.split("/").some((part) => part.startsWith(".")) || (selection.kind === "file" && !/\.html$/i.test(path))) {
        throw failed("invalid_artifact", "The path does not identify a vault artifact.");
      }
      let stored;
      try {
        stored = await store.read(path);
      } catch {
        throw failed("not_found", `${path} is not in this vault.`);
      }
      const note = snapshot(path, stored.bytes, stored.revision);
      return { ...core.artifactSnapshot(note.source, selection), fileRevision: note.revision };
    },
    async writeArtifactState(path, selection, fileRevision, edit) {
      if (!(await this.capabilities()).write) throw failed("read_only", "This vault is read-only.");
      if (path.split("/").some((part) => part.startsWith(".")) || (selection.kind === "file" && !/\.html$/i.test(path))) {
        throw failed("invalid_artifact", "The path does not identify a vault artifact.");
      }
      const note = await this.readNote(path);
      if (note.revision !== fileRevision) throw { kind: "conflict", current_revision: note.revision };
      const patch = core.planArtifactState(note.source, selection, edit);
      const saved = await this.editNote({ path, revision: fileRevision, patches: [patch] });
      return { ...core.artifactSnapshot(saved.source, selection), fileRevision: saved.revision };
    },
    async hearthRead(): Promise<HearthSnapshot | null> {
      const bytes = await store.readBytes(HEARTH_LAYOUT_PATH);
      if (bytes === null) return null;
      if (bytes.byteLength > MAX_HEARTH_LAYOUT_BYTES) throw failed("too_large", "The saved Hearth layout is too large.");
      let source: string;
      try { source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
      catch { throw failed("invalid_hearth_layout", "The saved Hearth layout is not valid UTF-8."); }
      try {
        return { layout: await core.validateHearthLayout(source), revision: core.revision(bytes) };
      } catch (error) {
        const shaped = error as { code?: string; message?: string };
        throw failed(shaped.code ?? "invalid_hearth_layout", shaped.message ?? "The saved Hearth layout is invalid.");
      }
    },
    async hearthWrite(layout: HearthLayout, expectedRevision: string | null): Promise<HearthSnapshot> {
      if (readOnly) throw failed("read_only", "This vault is read-only.");
      let validated: HearthLayout;
      try { validated = await core.validateHearthLayout(JSON.stringify(layout)); }
      catch (error) {
        const shaped = error as { code?: string; message?: string };
        throw failed(shaped.code ?? "invalid_hearth_layout", shaped.message ?? "The Hearth layout is invalid.");
      }
      const bytes = new TextEncoder().encode(await core.serializeHearthLayout(validated));
      if (bytes.byteLength > MAX_HEARTH_LAYOUT_BYTES) throw failed("too_large", "The Hearth layout is too large.");
      const current = await store.readBytes(HEARTH_LAYOUT_PATH);
      const currentRevision = current === null ? null : core.revision(current);
      if (currentRevision !== expectedRevision) {
        throw { kind: "conflict", current_revision: currentRevision ?? core.revision(new Uint8Array()) };
      }
      try { await store.writeIf(HEARTH_LAYOUT_PATH, bytes, expectedRevision); }
      catch {
        const now = await store.readBytes(HEARTH_LAYOUT_PATH);
        throw { kind: "conflict", current_revision: now === null ? core.revision(new Uint8Array()) : core.revision(now) };
      }
      onWrite();
      return { layout: validated, revision: core.revision(bytes) };
    },
    async hearthCardRead(id) {
      const path = await core.hearthCardPath(id);
      const stored = await store.read(path);
      const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stored.bytes);
      core.artifactSnapshot(source, { kind: "file" });
      return snapshot(`hearth:${id}`, stored.bytes, stored.revision);
    },
    async hearthCardWrite(id, source, expectedRevision) {
      if (readOnly) throw failed("read_only", "This vault is read-only.");
      const path = await core.hearthCardPath(id);
      core.artifactSnapshot(source, { kind: "file" });
      const bytes = new TextEncoder().encode(source);
      try { await store.writeIf(path, bytes, expectedRevision); }
      catch {
        const current = await store.readBytes(path);
        throw { kind: "conflict", current_revision: current === null ? core.revision(new Uint8Array()) : core.revision(current) };
      }
      onWrite();
      return snapshot(`hearth:${id}`, bytes, core.revision(bytes));
    },
    async hearthArtifactRead(id) {
      const path = await core.hearthCardPath(id);
      const stored = await store.read(path);
      const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stored.bytes);
      return { ...core.artifactSnapshot(source, { kind: "file" }), fileRevision: stored.revision };
    },
    async hearthArtifactWrite(id, fileRevision, edit) {
      if (readOnly) throw failed("read_only", "This vault is read-only.");
      const path = await core.hearthCardPath(id);
      const stored = await store.read(path);
      if (stored.revision !== fileRevision) throw { kind: "conflict", current_revision: stored.revision };
      const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stored.bytes);
      const patch = core.planArtifactState(source, { kind: "file" }, edit);
      const result = await store.edit({ path, expectedRevision: fileRevision, patches: [patch] });
      if (!result.ok) {
        if (result.error === "conflict") throw { kind: "conflict", current_revision: result.current_revision };
        throw failed(result.error, messages[result.error] ?? "The Hearth artifact could not be updated.");
      }
      onWrite();
      const updated = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.bytes);
      return { ...core.artifactSnapshot(updated, { kind: "file" }), fileRevision: result.revision };
    },
    ...(readOnly ? {} : { recordings: {
      lasting: draftVaultId !== null,
      begin: async (request) => (await recordings()).begin(request),
      add: async (id, piece) => (await recordings()).add(id, piece),
      keep: async (id, request) => (await recordings()).keep(id, request),
      drop: async (id) => (await recordings()).drop(id),
      left: async () => draftVaultId === null ? [] : (await recordings()).left(),
    } satisfies RecordingStore }),
    aiFiles: aiFiles({ store, revision: (bytes) => core.revision(bytes), hash: sha256, writable: () => !readOnly, onWrite }),
    ...(store.kind === "memory" ? {} : {
      async noteTimes() {
        return (await store.files()).flatMap(({ path, modified }) => modified && /\.md$/i.test(path) && !path.startsWith(".") ? [{ path, modified }] : []);
      },
    }),
    async planArtifactDailyAppend(source, line) {
      return core.planArtifactDailyAppend(source, line);
    },
    async detectConventions(want): Promise<Conventions> {
      try {
        return await core.detectConventions(await detectionRequest(store, want?.rulesOnly));
      } catch (error) {
        const shaped = error as { code?: string; message?: string };
        throw failed(shaped.code ?? "invalid_request", shaped.message ?? "The conventions could not be detected.");
      }
    },
    async editNote({ path, revision, patches, typing }) {
      let result;
      try {
        ({ result } = await saveEdit(path, revision, patches, typing));
      } catch (error) {
        // An external folder that has not been approved for editing refuses
        // with a clear code; do not bury it under a generic storage failure.
        if ((error as { code?: string })?.code === "read_only") throw error;
        throw failed("storage_failed", `The browser could not save the note. The draft is kept. ${describe(error)}`);
      }
      if (result.ok) {
        onWrite();
        return snapshot(path, result.bytes, result.revision);
      }
      if (result.error === "conflict") throw { kind: "conflict", current_revision: result.current_revision };
      throw failed(result.error, messages[result.error]);
    },
    async createCompanion(path: string, source: string) {
      const companion = companionPath(path);
      if (!companion || hidden(path)) throw failed("invalid_path", `${path} keeps no properties beside it.`);
      if (await store.readBytes(path) === null) throw notFound(path);
      const bytes = new TextEncoder().encode(source);
      try {
        await store.writeIf(companion, bytes, null);
      } catch (error) {
        if ((error as { code?: string })?.code === "read_only") throw error;
        if (await store.readBytes(companion) !== null) throw failed("exists", "The properties were written meanwhile.");
        throw failed("storage_failed", `The browser could not save the properties. ${describe(error)}`);
      }
      onWrite();
      return snapshot(companion, bytes, core.revision(bytes));
    },
    async putDraft(draft: NoteDraft) {
      const side = await drafts();
      if (!side) throw failed("draft_unavailable", "This session keeps no persistent drafts.");
      await side.put(draft);
    },
    async getDraft(path: string) {
      const side = await drafts();
      return side ? side.get(path) : null;
    },
    async clearDraft(path: string, clearedAt?: number) {
      const side = await drafts();
      if (side) await side.clear(path, clearedAt);
    },
    async draftTombstone(path: string) {
      const side = await drafts();
      return side?.tombstone ? side.tombstone(path) : null;
    },
    async mergeNotes(base: string, ours: string, theirs: string) {
      return core.mergeNotes(base, ours, theirs);
    },
    async writeConfig(path, text) {
      // A picked folder stays read-only until the user confirms editing.
      // Refuse here as editNote does, instead of letting the store's typed
      // refusal surface as a generic storage failure.
      if (!(await this.capabilities()).write) throw failed("read_only", "This vault is read-only.");
      try {
        core.configPath(path);
      } catch {
        throw failed("invalid_config_path", "A vault config path must be under .frostflake/.");
      }
      const bytes = new TextEncoder().encode(text);
      try {
        const current = await store.readBytes(path);
        await store.writeIf(path, bytes, current === null ? null : core.revision(current));
        onWrite();
      } catch (error) {
        if ((error as { code?: string })?.code === "read_only") throw error;
        throw failed("sync_failed", `The config could not be saved. ${describe(error)}`);
      }
    },
    async moveNote(path, revision, newPath) {
      refuseHidden(newPath);
      // The same link plan the desktop batch move applies, planned by the
      // shared core over the store's notes: every inbound link is
      // rewritten in its own style, or nothing is written.
      // A sheet, base, canvas or drawing is no note: it moves as a folder of
      // one file does, with the links and canvas cards that lead to it.
      if (!/\.md$/i.test(path) && folders.planFolder && folders.moveFolder) {
        // The answer is a text; a picture is refused before anything moves, not after.
        await store.read(path);
        await refuseTaken(newPath, path);
        const plan = await folders.planFolder({ kind: "move", path, new_path: newPath });
        const [{ revision: current }] = plan.entries;
        if (current !== revision) throw { kind: "conflict", current_revision: current };
        if (plan.collisions.length > 0) throw nameTaken(newPath);
        if (plan.problems.length > 0) {
          const problem = plan.problems[0];
          throw failed("link_problems", `The file could not be moved: a link in ${problem.path || "a note"} cannot keep its meaning (${problem.reason}).`);
        }
        await folders.moveFolder(plan);
        const done = await store.read(newPath);
        return movedSnapshot(snapshot(newPath, done.bytes, done.revision), plan.unwritten);
      }
      const { notes, files } = await vaultForMove();
      // A store without folder writes renames the file alone.
      if (!notes.some((note) => note.path === path) && files.includes(path)) {
        const current = await store.read(path);
        if (current.revision !== revision) throw { kind: "conflict", current_revision: current.revision };
        await refuseTaken(newPath, path);
        await withCompanion(store, path, newPath, () => store.renameIf(path, newPath, revision));
        sessions.moved(path, newPath);
        onWrite();
        const done = await store.read(newPath);
        return snapshot(newPath, done.bytes, done.revision);
      }
      const moved = notes.find((note) => note.path === path);
      if (!moved) throw failed("not_found", `The note could not be moved: ${path} is not in this vault.`);
      if (newPath !== path) await refuseTaken(newPath, path);
      let plan;
      try {
        plan = core.planMoveLinks(notes.map(({ path: p, source }) => ({ path: p, source })), files, path, newPath);
      } catch (error) {
        throw failed("move_failed", `The note could not be moved: ${describe(error)}`);
      }
      if (plan.problems.length > 0) {
        const problem = plan.problems[0];
        throw failed("link_problems", `The note could not be moved: a link in ${problem.path || "a note"} cannot keep its meaning (${problem.reason}).`);
      }
      // The pin entry follows the note, planned before anything moves: a
      // malformed pin file or a pin already on the target path refuses the
      // move here, before the rename.
      const pinnedUpdate = await pinnedAfter(path, newPath);
      // Preflight: every file the plan rewrites must still be at its
      // planned revision, and the moved note at `revision`; any change
      // aborts before the rename, so no partial silent writes.
      const planned = new Map<string, string>();
      for (const note of notes) planned.set(note.path, note.revision);
      for (const edit of plan.edits) {
        const at = edit.path === newPath ? path : edit.path;
        if (!planned.has(at)) planned.set(at, notes.find((note) => note.path === at)?.revision ?? "");
      }
      for (const [at, expected] of planned) {
        if (at === path && expected !== revision) {
          throw { kind: "conflict", current_revision: expected };
        }
        let current: string;
        try {
          current = (await store.read(at)).revision;
        } catch {
          throw failed("move_failed", `The note could not be moved: ${at} changed while the move was planned.`);
        }
        if (current !== expected) throw { kind: "conflict", current_revision: current };
      }
      const updates = [...new Set(plan.edits.map((edit) => edit.path))].map((at) => {
        const text = notes.find((note) => note.path === (at === newPath ? path : at))!;
        const patches = linkPatches(text.source, plan.edits.filter((edit) => edit.path === at));
        if (!patches) throw failed("move_failed", `The note could not be moved: the links in ${at} are not where they were planned.`);
        return { path: at, expectedRevision: text.revision, patches };
      });
      try {
        await store.renameIf(path, newPath, revision);
        sessions.moved(path, newPath);
      } catch (error) {
        throw failed("move_failed", `The note could not be moved: ${describe(error)}`);
      }
      // The rename is done; apply each note's edits atomically. A note
      // changed in between surfaces as a typed conflict naming it — the
      // move itself is not undone, exactly like the desktop move.
      for (const update of updates) {
        const result = await store.edit(update);
        if (!result.ok) {
          throw afterMove(failed("link_update_failed", `The note was moved to ${newPath}, but the links in ${update.path} could not be updated (${result.error}). Fix them by hand.`), newPath);
        }
      }
      // The pin entry, when the moved note was pinned: revision-checked
      // against the planned base; a changed pin file surfaces as a conflict
      // naming it — the move itself is not undone, exactly like the links.
      if (pinnedUpdate !== null) {
        try {
          await writePinnedFile(pinnedUpdate);
        } catch (error) {
          throw afterMove(failed("pin_update_failed", `The note was moved to ${newPath}, but its pin entry could not be updated (${describe(error)}).`), newPath);
        }
      }
      onWrite();
      const done = await store.read(newPath);
      return movedSnapshot(snapshot(newPath, done.bytes, done.revision), plan.unwritten);
    },
    async renameNote(request: RenameNoteRequest) {
      const slash = request.path.lastIndexOf("/");
      const folder = slash >= 0 ? request.path.slice(0, slash + 1) : "";
      const name = request.path.slice(slash + 1);
      const dot = name.lastIndexOf(".");
      const extension = dot > 0 ? name.slice(dot) : ".md";
      let title = request.newTitle.trim();
      // Only the note's own trailing extension is redundant. A dot inside a
      // title ("Version 2.0", "v1.1") is part of the name: stripping it
      // silently renamed the note and rewrote every inbound link.
      if (title.length > extension.length && title.toLowerCase().endsWith(extension.toLowerCase())) {
        title = title.slice(0, -extension.length).trim();
      }
      title = title.replace(/\.+$/, "").trim();
      if (!title || title.startsWith(".") || title.includes("/") || title.includes("\\")) {
        throw failed("invalid_title", "The new title is not a valid note name.");
      }
      const current = await this.readNote(request.path);
      return this.moveNote!(request.path, current.revision, `${folder}${title}${extension}`);
    },
    async planDelete(path) {
      const { notes, files, canvases, allPaths } = await vaultForMove();
      try {
        return core.planBrokenLinks(notes.map(textOf), files, path, canvases.map(textOf), allPaths);
      } catch (error) {
        throw failed("plan_failed", `The broken links could not be planned: ${describe(error)}`);
      }
    },
    async deleteNote(request: { path: string; expectedRevision: string }) {
      const brokenLinks = await this.planDelete!(request.path);
      // The pin entry goes with the note, planned first: a malformed pin
      // file refuses the delete before the note is moved.
      const pinnedUpdate = await pinnedAfter(request.path, null);
      const taken = await store.list();
      const trashPath = trashPathFor(request.path, taken, companionPath);
      try {
        await withCompanion(store, request.path, trashPath, () => store.renameIf(request.path, trashPath, request.expectedRevision));
      } catch (error) {
        throw failed("delete_failed", `The note could not be deleted: ${describe(error)}`);
      }
      // The sidecar records where the file came from and when; a lost
      // sidecar still restores by derivation. Written best-effort so a
      // moved note is never pulled back by a sidecar failure.
      const metaPath = trashMetaPath(trashPath);
      if (metaPath) {
        try {
          await store.put(metaPath, new TextEncoder().encode(trashMetaText({
            original_path: request.path, deleted_at_ms: Date.now(),
          })));
        } catch { /* restorable by derivation */ }
      }
      if (pinnedUpdate !== null) {
        try {
          await writePinnedFile(pinnedUpdate);
        } catch (error) {
          throw afterMove(failed("pin_update_failed", `The note was deleted, but its pin entry could not be removed (${describe(error)}).`), trashPath);
        }
      }
      onWrite();
      return { brokenLinks, trashPath };
    },
    async listTrash() {
      const files = await store.files();
      const modified = new Map(files.map((file) => [file.path, file.modified]));
      const raw = rawTrashEntries(files.map((file) => file.path), modified);
      const out = [];
      for (const entry of raw) {
        const resolved = await resolveTrash(entry.trashPath, entry.name, entry.deletedAtMs);
        if (!resolved.originalPath) continue;
        // By its bytes: a picture has no text the core could read.
        const bytes = await store.readBytes(entry.trashPath).catch(() => null);
        if (!bytes) continue;
        const title = hasCaptureName(resolved.originalPath)
          ? shownTitle(resolved.originalPath, core.properties(new TextDecoder().decode(bytes)).properties ?? []) : undefined;
        out.push({ ...resolved, revision: await sha256(bytes), title });
      }
      return out;
    },
    async restoreFromTrash(trashPath: string) {
      if (!isTrashPath(trashPath)) throw failed("invalid_trash_path", "That file is not in the trash.");
      const bytes = await store.readBytes(trashPath);
      if (!bytes) throw failed("not_found", "That trashed file is gone.");
      const meta = await trashMetaFor(trashPath);
      const originalPath = meta?.original_path ?? originalPathFor(trashPath);
      if (!originalPath) throw failed("invalid_trash_path", "That file is not in the trash.");
      // Folders take a name too; not every store refuses a file in the place of one.
      const nodes = store.withFolders ? await store.withFolders((session) => session.inventory())
        : (await store.list()).map((path) => ({ path, directory: false }));
      const target = restoreTargetFor(originalPath, nodes.map(({ path }) => path));
      const blocked = nodes.find(({ path, directory }) => !directory && target.toLowerCase().startsWith(`${path.toLowerCase()}/`));
      if (blocked) throw failed("restore_failed", `The file could not be restored: ${blocked.path} is in the place of its folder.`);
      const isTaken = target !== originalPath;
      try {
        await withCompanion(store, trashPath, target, async () => store.renameIf(trashPath, target, await sha256(bytes)));
      } catch (error) {
        throw failed("restore_failed", `The note could not be restored: ${describe(error)}`);
      }
      const metaPath = trashMetaPath(trashPath);
      if (metaPath) {
        try { await store.remove(metaPath); } catch { /* the sidecar is residue, not data */ }
      }
      onWrite();
      return { path: target, originalPath, taken: isTaken };
    },
    async deleteForever(trashPath: string) {
      if (!isTrashPath(trashPath)) throw failed("invalid_trash_path", "That file is not in the trash.");
      const bytes = await store.readBytes(trashPath);
      if (!bytes) throw failed("not_found", "That trashed file is gone.");
      try {
        await store.removeIf(trashPath, await sha256(bytes));
        await removeCompanion(store, trashPath);
      } catch (error) {
        throw failed("delete_failed", `The note could not be deleted forever: ${describe(error)}`);
      }
      const metaPath = trashMetaPath(trashPath);
      if (metaPath) {
        try { await store.remove(metaPath); } catch { /* the sidecar is residue, not data */ }
      }
      onWrite();
    },
    async blocks(source) {
      return texts.blocks(source);
    },
    async planTransaction(source, steps) {
      return core.planTransaction(source, steps);
    },
    async planBlock(source, plan) {
      return core.planBlock(source, plan);
    },
    syntax(source, start, end, maxBytes) {
      syntaxReader ??= new SyntaxWorker();
      return syntaxReader.parse(source, start, end, maxBytes);
    },
    async listPaths() {
      return (await store.list())
        .filter((path) => /\.(md|base|csv|canvas|excalidraw|artifact\.html)$/i.test(path) && !path.split("/").some((part) => part.startsWith(".")))
        .sort();
    },
    search: (query, criteria, cursor, recent) => desk.search(searchRequest(query, criteria, cursor, recent)),
    searchChoices: () => desk.choices(),
    ...(model ? { searchModel: model } : {}),
    async tagNotes(tag) {
      const notes = (await allNotes()).map(({ path, source }) => ({ path, source }));
      try {
        return await core.tagNotes(notes, tag);
      } catch (error) {
        throw failed("invalid_request", (error as { message?: string }).message ?? describe(error));
      }
    },
    async planTagRename(from, to) {
      if (!(await this.capabilities()).write) throw failed("read_only", "This vault is read-only.");
      const notes: { path: string; source: string; revision: string }[] = [];
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      for (const path of await this.listPaths()) {
        if (!/\.md$/i.test(path)) continue;
        try {
          const stored = await store.read(path);
          notes.push({ path, source: decoder.decode(stored.bytes), revision: stored.revision });
        } catch {
          // Gone or not UTF-8 since listing: the core never sees it.
        }
      }
      let planned: TagRenamePreview;
      try {
        const result = await core.tagRenamePlan(notes, from, to);
        planned = { from, to, batch_id: `web-${result.plan}`,
          plan: result.plan, updates: result.updates, skipped: result.skipped };
      } catch (error) {
        throw failed("invalid_request", (error as { message?: string }).message ?? describe(error));
      }
      // The plan is the journal: a resend of the same preview can only apply
      // these exact byte edits at these exact revisions.
      try { localStorage.setItem(RENAME_KEY(planned.plan), JSON.stringify(planned)); } catch { /* no journal */ }
      return planned;
    },
    async applyTagRename(preview) {
      if (!(await this.capabilities()).write) throw failed("read_only", "This vault is read-only.");
      let recorded: TagRenamePreview | null = null;
      try {
        const text = localStorage.getItem(RENAME_KEY(preview.plan));
        if (text) recorded = JSON.parse(text) as TagRenamePreview;
      } catch { /* no journal: refuse rather than apply an unrecorded plan */ }
      if (!recorded || recorded.plan !== preview.plan || recorded.batch_id !== preview.batch_id
        || JSON.stringify(recorded.updates) !== JSON.stringify(preview.updates)) {
        throw failed("tags_changed", "The preview is no longer available. Preview the rename again.");
      }
      const byPath = new Map<string, TagRenamePreview["updates"]>();
      for (const update of recorded.updates) {
        byPath.set(update.path, [...(byPath.get(update.path) ?? []), update]);
      }
      const updated: string[] = [];
      const conflicts: string[] = [];
      for (const [path, edits] of byPath) {
        try {
          const first = edits[0];
          const result = await store.edit({ path, expectedRevision: first.expected_revision,
            patches: edits.map((edit) => ({ startByte: edit.start_byte,
              endByte: edit.end_byte, replacement: edit.replacement })) });
          if (result.ok) { updated.push(path); onWrite(); }
          else if (result.error === "conflict") conflicts.push(path);
          else throw failed(result.error, messages[result.error] ?? "The note could not be saved.");
        } catch (error) {
          if ((error as { kind?: string }).kind === "conflict") conflicts.push(path);
          else if ((error as { kind?: string }).kind === "failed") throw error;
          else conflicts.push(path);
        }
      }
      return { batch_id: recorded.batch_id, updated, conflicts } satisfies TagRenameReceipt;
    },
    async tagTree() {
      const notes = (await allNotes()).map(({ path, source }) => ({ path, source }));
      try {
        return withoutTaskTag(await core.tagTree(notes), await this.taskFilter!().catch(() => GLOBAL_FILTER));
      } catch (error) {
        throw failed("invalid_request", (error as { message?: string }).message ?? describe(error));
      }
    },
    async listFolder(folder) {
      return folderPage(await store.list(), folder);
    },
    async fileKind(path) {
      // Its first bytes say what it is; a long video is not read for them.
      const file = await store.readFile?.(path);
      if (file) return core.fileKind(path, new Uint8Array(await file.slice(0, 512).arrayBuffer()));
      const bytes = await store.readBytes(path);
      // A lazy attachment has no bytes yet; its name still classifies it, and
      // attachmentUrl will materialize it when a view opens it.
      return core.fileKind(path, bytes ? bytes.subarray(0, 512) : new Uint8Array());
    },
    async attachmentBacklinks(path) {
      // Every visible file names a link target; every note outside hidden
      // folders is searched, as the graph does.
      const paths = (await store.list()).filter((file) => !file.split("/").some((part) => part.startsWith(".")));
      const notes = [];
      for (const file of paths) {
        if (!/\.md$/i.test(file)) continue;
        try {
          const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode((await store.read(file)).bytes);
          notes.push({ path: file, text });
        } catch {
          continue; // Removed meanwhile, or not UTF-8: not a note.
        }
      }
      try {
        return await core.fileBacklinks(path, paths, notes, 200);
      } catch (error) {
        throw failed("invalid_request", (error as { message?: string }).message ?? describe(error));
      }
    },
    async fileInfo(path) {
      const entry = (await store.files()).find((file) => file.path === path);
      if (!entry) throw failed("not_found", "The file is gone.");
      // A lazy file (listed, bytes not fetched yet) reports no size or time.
      if (entry.size === 0 && entry.modified === null && (await store.readBytes(path)) === null) {
        throw failed("not_found", "The file has not been downloaded yet.");
      }
      // The in-memory store counts writes, not time: no modified date there.
      const modified = store.kind === "memory" ? null : entry.modified;
      return modified === null ? { size: entry.size } : { size: entry.size, modified };
    },
    async attachmentUrl(path, mime) {
      if (attachments.objectUrl) {
        const url = await attachments.objectUrl(path, mime);
        if (!url) throw notFound(path);
        return holdUrl(url, attachments.releaseUrl ?? revokeUrl);
      }
      if (/^(audio|video)\//.test(mime) && store.readFile) {
        // The browser reads the file on the disk as far as it plays, whatever its size.
        const file = await store.readFile(path);
        if (!file) throw notFound(path);
        return holdUrl(URL.createObjectURL(file.slice(0, file.size, mime)), revokeUrl);
      }
      const bytes = await store.readBytes(path);
      if (!bytes) throw notFound(path);
      if (bytes.length > MAX_ATTACHMENT_BYTES) {
        throw failed("too_large", "This file is larger than 64 MiB, so it is not shown.");
      }
      const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }));
      return holdUrl(url, revokeUrl);
    },
    // Browsers show only the images they decode natively.
    async convertImage() {
      return null;
    },
    async readText(path) {
      const bytes = await store.readBytes(path);
      if (!bytes) throw notFound(path);
      if (bytes.length > MAX_TEXT_BYTES) throw failed("too_large", "This file is larger than 2 MiB, so it is not shown.");
      if (bytes.includes(0)) throw failed("not_text", "This file is not text.");
      try {
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        throw failed("not_text", "This file is not UTF-8 text.");
      }
    },
    async openExternal(path) {
      const bytes = await store.readBytes(path);
      if (!bytes) throw notFound(path);
      const kind: FileKind = core.fileKind(path, bytes.subarray(0, 512));
      // Only images, PDFs, and media keep their type; everything else downloads as bytes.
      const type = kind.kind === "pdf" ? "application/pdf"
        : kind.kind === "image" || kind.kind === "media" ? kind.mime : "application/octet-stream";
      // In server mode the session makes the URL, so a wipe revokes it too.
      const url = attachments.objectUrl
        ? await attachments.objectUrl(path, type)
        : URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
      if (!url) throw notFound(path);
      if (!listening) {
        listening = true;
        window.addEventListener("pagehide", () => {
          for (const pending of downloads) (attachments.releaseUrl ?? URL.revokeObjectURL)(pending);
          downloads.clear();
        });
      }
      downloads.add(url);
      const link = document.createElement("a");
      link.href = url;
      link.download = path.split("/").pop() ?? "download";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => releaseDownload(url), RELEASE_AFTER_MS);
      return "downloaded";
    },
    openExternalLabel: "Download",
    async openUrl(url) {
      // Only web addresses: the URL is parsed first, so a relative or odd string fails here.
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw failed("bad_url", "Only web addresses open in the browser.");
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw failed("bad_url", "Only web addresses open in the browser.");
      }
      window.open(parsed.href, "_blank", "noopener,noreferrer");
    },
    canOpenInTab: true,
    revealInFolder: null,
    async properties(source) {
      return core.properties(source);
    },
    async sheet(source) {
      const sheets = await loadTables();
      const [status, bytes] = sheets.call("pkm_sheet", [new TextEncoder().encode(source)]);
      const text = new TextDecoder().decode(bytes);
      if (status !== 0) return { error: text || "The sheet is not valid UTF-8." };
      return JSON.parse(text) as SheetGrid;
    },
    async sheetFormulas(source) {
      const sheets = await loadTables();
      const [status, bytes] = sheets.call("pkm_sheet_formulas", [new TextEncoder().encode(source)]);
      const text = new TextDecoder().decode(bytes);
      if (status !== 0) return { error: text || "The sheet is not valid UTF-8." };
      return JSON.parse(text) as SheetFormulas;
    },
    async checkCell(value) {
      const [status, bytes] = (await loadTables()).call("pkm_check_cell", [new TextEncoder().encode(value)]);
      return status === 0 ? JSON.parse(new TextDecoder().decode(bytes)) as string | null : null;
    },
    async workbookFormulas(workbook) {
      const sheets = await loadTables();
      const [status, bytes] = sheets.call("pkm_workbook_formulas", [new TextEncoder().encode(JSON.stringify(workbook))]);
      const text = new TextDecoder().decode(bytes);
      if (status !== 0) throw new Error(text);
      return JSON.parse(text);
    },
    async csvBlock(source, index) {
      return await callTables("pkm_csv_block", source, { index }) as CsvBlockData;
    },
    async planCsvBlockEdit(source, index, edit, beside) {
      const plan = await callTables("pkm_csv_block_edit", source, { index, edit, beside });
      return plan && { ...toPatch(plan)!, files: plan.files?.map((file: { name: string } & Parameters<typeof toPatch>[0]) => ({ name: file.name, ...toPatch(file)! })) };
    },
    async tableToCsvBlock(source, start, end, info) {
      return toPatch(await callTables("pkm_table_to_csv_block", source, { start, end, info }));
    },
    async csvBlockToTable(source, index) {
      return toPatch(await callTables("pkm_csv_block_to_table", source, { index }));
    },
    async csvToMarkdownTable(csv, delimiter, sheets) {
      return (await callTables("pkm_csv_to_markdown_table", csv, { delimiter: delimiter ?? null, sheets })).markdown as string;
    },
    async sheetExchange(request) {
      const [status, bytes] = (await loadTables()).call("pkm_sheet_exchange", [new TextEncoder().encode(JSON.stringify(request))]);
      const text = new TextDecoder().decode(bytes);
      if (status !== 0) throw { message: text };
      return JSON.parse(text);
    },
    async planBaseViewEdit(source, edit) {
      const sheets = await loadSheets();
      const request = new TextEncoder().encode(JSON.stringify({ source, edit }));
      const [status, bytes] = sheets.call("pkm_base_view_edit", [request]);
      const output = JSON.parse(new TextDecoder().decode(bytes));
      if (status !== 0 || output?.error) throw { message: output?.error ?? "The view could not be changed." };
      return (output.patches ?? []).map((patch: { start_byte: number; end_byte: number; replacement: string }) => ({
        startByte: patch.start_byte, endByte: patch.end_byte, replacement: patch.replacement,
      }));
    },
    async templateFromFields(typeName, properties) {
      const sheets = await loadSheets();
      const request = new TextEncoder().encode(JSON.stringify({ type_name: typeName, properties }));
      const [status, bytes] = sheets.call("pkm_template_from_fields", [request]);
      const output = JSON.parse(new TextDecoder().decode(bytes));
      if (status !== 0 || typeof output !== "string") throw { message: output?.error ?? "The template could not be rendered." };
      return output;
    },
    async planCellEdit(source, row, column, value) {
      const sheets = await loadTables();
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(JSON.stringify({ row, column, value }))];
      const [status, bytes] = sheets.call("pkm_cell_edit", inputs);
      const output = JSON.parse(new TextDecoder().decode(bytes));
      if (status !== 0 || output?.error) throw { message: output?.error ?? "The cell could not be changed." };
      return output ? { startByte: output.start_byte, endByte: output.end_byte, replacement: output.replacement } : null;
    },
    async resolveLink(source, target) {
      // A wikilink may name any visible file: notes, bases, sheets,
      // canvases, and attachments such as docx, PDF, PNG, and CSV.
      const paths = (await store.list()).filter((path) => !path.split("/").some((part) => part.startsWith(".")));
      return core.resolveLink(paths, source, target);
    },
    async listPendingConflicts() {
      const sync = pendingSync?.();
      if (!sync) return [];
      return sync.pendingConflicts();
    },
    async listNoteVersions(path) {
      const sync = pendingSync?.();
      if (!sync) {
        throw failed("no_history", "This vault keeps no version history.");
      }
      return sync.noteVersions(path);
    },
    async readNoteVersion(path, revision) {
      const sync = pendingSync?.();
      if (!sync) {
        throw failed("no_history", "This vault keeps no version history.");
      }
      const version = await sync.readNoteVersion(path, revision);
      return { path: version.path, source: version.source, revision: version.revision };
    },
    listLocalVersions(path) {
      if (!snapshots) return Promise.resolve([]);
      return snapshots.list(path).then((rows) => rows.map((row) => ({
        revision: row.hash,
        time: row.time,
        device: "Local",
        size: row.size,
        kind: row.kind,
        deleted: row.deleted,
      })));
    },
    async readLocalVersion(path, revision) {
      if (!snapshots) throw failed("no_history", "This vault keeps no local history.");
      const row = (await snapshots.list(path)).find((item) => item.hash === revision);
      if (!row) throw failed("version_not_found", "That local version is not retained.");
      const bytes = await snapshots.bytes(row);
      try {
        return { path, source: new TextDecoder("utf-8", { fatal: true }).decode(bytes), revision };
      } catch {
        throw failed("not_text", "This version is not UTF-8 text.");
      }
    },
    async listRecentlyDeleted() {
      if (!snapshots) return [];
      return (await snapshots.recentlyDeleted()).map((row) => ({
        id: row.hash,
        path: row.path,
        time: row.time,
        size: row.size,
        source: "snapshot" as const,
      }));
    },
    async restoreDeleted(path, id) {
      if (!snapshots) throw failed("no_history", "This vault keeps no local history.");
      const row = (await snapshots.list(path)).find((item) => item.hash === id && item.deleted);
      if (!row) throw failed("version_not_found", "That deleted file is not retained.");
      const bytes = await snapshots.bytes(row);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const taken = await store.list();
      const target = restoreTargetFor(path, taken);
      await store.put(target, new TextEncoder().encode(text));
      onWrite();
      return { path: target, originalPath: path, taken: target !== path };
    },
    trimSnapshots: snapshots ? async (retention) => {
      const report = await snapshots.prune(retention, Date.now());
      return { removed: report.recordsRemoved };
    } : undefined,
    async storageUse() {
      const use: StorageUse = {
        files: {}, trash: { files: 0, bytes: 0 }, hidden: { files: 0, bytes: 0 },
        versions: await snapshots?.storageUsed() ?? 0, index: null, sync: null,
      };
      for (const { path, size } of await store.files()) {
        const place = storagePlace(path);
        const share = typeof place === "string" ? use[place] : use.files[place.extension] ??= { files: 0, bytes: 0 };
        share.files += 1;
        share.bytes += size;
      }
      return use;
    },
    exportVault: async (request) => (await import("./vault-export.ts")).exportVault(store, request),
    async backupStatus(): Promise<BackupStatus> {
      const prefs = webBackupPrefs(store.name);
      return {
        enabled: true, folder: "Browser downloads", keep: prefs.keep,
        includeTrash: prefs.includeTrash, lastAt: prefs.lastAt, lastResult: prefs.lastResult,
        sizeBytes: 0, files: [],
      };
    },
    async backupConfigure(settings: SafetySettings): Promise<BackupStatus> {
      const prefs = webBackupPrefs(store.name);
      prefs.keep = Math.max(1, settings.keep);
      prefs.includeTrash = settings.includeTrash;
      saveWebBackupPrefs(store.name, prefs);
      return {
        enabled: true, folder: "Browser downloads", keep: prefs.keep,
        includeTrash: prefs.includeTrash, lastAt: prefs.lastAt, lastResult: prefs.lastResult,
        sizeBytes: 0, files: [],
      };
    },
    async backupNow() {
      const prefs = webBackupPrefs(store.name);
      const backup = await buildBackup(store, { includeTrash: prefs.includeTrash });
      downloadBackup(backup.bytes, backup.name);
      prefs.lastAt = backup.manifest.created_at;
      prefs.lastResult = "Verified";
      saveWebBackupPrefs(store.name, prefs);
      return backup.report;
    },
    async resolvePendingConflict(path, choice) {
      const sync = pendingSync?.();
      if (!sync) return false;
      const done = await sync.resolvePending(path, choice);
      if (done) onWrite();
      return done;
    },
    async mergeConflict(base, ours, theirs) { return core.mergeNotes(base, ours, theirs); },
    async recordConflictWorking(vaultKey, path, source, revision) {
      for (const key of new Set([vaultKey, "", store.name])) workingStore(key).set(path, { source, revision });
    },
    async conflictWorking(vaultKey, path) {
      for (const key of new Set([vaultKey, "", store.name])) {
        const found = workingStore(key).get(path);
        if (found) return found;
      }
      return null;
    },
    async listConflicts() {
      const paths = await store.list();
      const copies = await core.conflicts(paths);
      for (const copy of copies.filter((item) => !item.note_exists)) {
        const moved = await movedNote(copy.copy, (await store.read(copy.copy)).bytes, paths);
        if (moved) copy.moved_to = moved;
      }
      return copies;
    },
    async compareConflict(copy) {
      const path = (await core.conflicts([copy]))[0]?.note;
      if (!path) throw failed("not_a_conflict_copy", "This file is not a conflict copy.");
      const copied = await store.read(copy);
      const note = (await store.list()).includes(path) ? await store.read(path) : null;
      const text = (bytes: Uint8Array) => {
        try {
          return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        } catch {
          return null;
        }
      };
      const [noteText, copyText] = [note ? text(note.bytes) : "", text(copied.bytes)];
      const comparable = noteText !== null && copyText !== null;
      const compared = comparable ? await core.compare(noteText, copyText) : null;
      return {
        copy_revision: copied.revision,
        note_revision: note?.revision ?? null,
        text: comparable,
        lines: compared?.lines ?? null,
        unrelated: note ? (await core.kinship(note.bytes, copied.bytes)) === "unrelated" : false,
      };
    },
    async resolveConflict(copy, copyRevision, keep, noteRevision) {
      // Each step is revision checked; the version not kept is written to
      // Conflicts/Resolved/ (visible, synced) before anything is removed.
      const path = (await core.conflicts([copy]))[0]?.note;
      if (!path) throw failed("not_a_conflict_copy", "This file is not a conflict copy.");
      const stale = (current: string) => ({ kind: "conflict", current_revision: current });
      const copied = await store.read(copy);
      if (copied.revision !== copyRevision) throw stale(copied.revision);
      const paths = new Set(await store.list());
      const note = paths.has(path) ? await store.read(path) : null;
      const guard = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (error) {
          throw failed("storage_failed", `The conflict could not be resolved: ${describe(error)}`);
        }
      };
      if (keep === "restore") {
        if (note) throw failed("note_exists", "The note exists; keep it or use the copy instead.");
        const moved = await movedNote(copy, copied.bytes, [...paths]);
        if (moved) {
          throw failed("conflict_note_moved", `The note seems to be at ${moved} now, renamed or moved; restoring the copy would duplicate it, so nothing was written.`);
        }
        await guard(() => store.renameIf(copy, path, copyRevision));
        onWrite();
        return { note_revision: copyRevision };
      }
      if (keep === "copy" && !note) {
        throw failed("not_found", "The note no longer exists; restore the copy as the note instead.");
      }
      if (note && (keep === "copy" || noteRevision !== undefined) && note.revision !== noteRevision) {
        throw stale(note.revision);
      }
      if (keep === "copy" && (await core.kinship(note!.bytes, copied.bytes)) === "unrelated") {
        throw failed("conflict_note_replaced", "The note at this path shares almost no text with the copy, so it may be a different note; nothing was written.");
      }
      const name = copy.split("/").pop()!;
      const dot = name.lastIndexOf(".");
      const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
      let resolved = `Conflicts/Resolved/${name}`;
      for (let number = 2; paths.has(resolved); number += 1) resolved = `Conflicts/Resolved/${stem} (${number})${extension}`;
      if (keep === "note") {
        await guard(() => store.renameIf(copy, resolved, copyRevision));
        onWrite();
        return { resolved_to: resolved, note_revision: note?.revision ?? "" };
      }
      await guard(() => store.writeIf(resolved, note!.bytes, null));
      await guard(() => store.writeIf(path, copied.bytes, note!.revision));
      await guard(() => store.removeIf(copy, copyRevision));
      onWrite();
      return { resolved_to: resolved, note_revision: copyRevision };
    },
    async planCanvasEdit(source, edit) {
      return core.planCanvasEdit(source, edit);
    },
    async planCanvasChanges(source, changes) {
      return core.planCanvasChanges(source, changes);
    },
    async readDrawing(path, source) {
      return core.drawingRead(path, source);
    },
    async planDrawingSave(path, source, scene) {
      return core.drawingSave(path, source, scene);
    },
    async drawingElements(request) {
      return core.drawingElements(request);
    },
    async createDrawing(path, scene = "") {
      refuseHidden(path);
      if (await notebookKind(core, store) === "objects") path = await objectPlacement(core, path);
      // The text from the core, then the create the object path uses: the file must not exist.
      const text = core.drawingNew(path, scene);
      await refuseTaken(path);
      await keepLinks(path);
      const bytes = new TextEncoder().encode(text);
      try {
        await clearLeftover(store, path);
        await store.writeIf(path, bytes, null);
      } catch (error) {
        throw failed("storage_failed", `The browser could not save the drawing. ${describe(error)}`);
      }
      onWrite();
      return { path, source: text, revision: core.revision(bytes) };
    },
    async planTableCellEdit(source, unit, row, column, value) {
      return core.planTableCellEdit(source, unit.start, unit.end, row, column, value);
    },
    async planTableEdit(source, unit, edit) {
      return core.planTableEdit(source, unit.start, unit.end, edit);
    },
    async planPropertyEdit(source, edit) {
      // The core checks declared kinds against this vault's types text before
      // it plans a patch; the shared UI calls this same host method on both apps.
      return core.planPropertyEdit(source, edit, JSON.stringify(await this.objectTypes!()));
    },
    ...taskMethods(texts.tasks),
    async listTasks(filter) {
      const tasks = (await vaultTasks(filter.globalFilter)).flatMap((note) => note.tasks);
      // The vault query's order: due date, path, position.
      return tasks.sort((left, right) => (left.due ?? "~").localeCompare(right.due ?? "~")
        || left.path.localeCompare(right.path) || left.start_byte - right.start_byte);
    },
    taskSettings: async () => readTaskSettings(core.tasks, await taskConfig()),
    taskFilter: async () => (await readTaskSettings(core.tasks, await taskConfig())).filter,
    async queryTasks(source, today, path) {
      // The whole stored vault as the index, then the core filters, sorts,
      // limits and groups it.
      const settings = await taskConfig();
      const { filter } = await readTaskSettings(core.tasks, settings);
      const needs = await core.tasks(source, { op: "query_needs", settings, path: path ?? null }) as { properties: boolean };
      const notes = await vaultTasks(filter, needs.properties ? path ?? "" : undefined);
      const answer = await core.tasks(source, {
        op: "query", today: today ?? localDay(), settings, path: path ?? null,
        tasks: notes.flatMap((note) => note.tasks.map(({ revision: _revision, ...task }) => task)),
        properties: Object.fromEntries(notes.flatMap((note) => note.properties ? [[note.path, note.properties]] : [])),
      });
      return queryResult(answer, new Map(notes.map((note) => [note.path, note.revision])));
    },
    async addTask(text, target, dailySettings, details) {
      const today = localDay();
      const path = target ?? (await this.dailyNote!(today, dailySettings)).path;
      const stored = await store.read(path);
      const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stored.bytes);
      const patch = await planNewTask(core.tasks, source, text, details, await this.taskFilter!(), today);
      const saved = await this.editNote({ path, revision: stored.revision, patches: [patch] });
      // The save may also have written the note's date, before the new line.
      const length = (value: string) => notebookEncoder.encode(value).length;
      const moved = length(saved.source) - (stored.bytes.length + length(patch.replacement) - (patch.endByte - patch.startByte));
      return { path, revision: saved.revision, start_byte: patch.startByte + moved, end_byte: patch.startByte + moved + length(patch.replacement) };
    },
    async addTaskNote(text, details) {
      const type = (await this.objectTypes!()).types.find(({ name }) => name === "Task");
      const filter = await this.taskFilter!();
      const line = await this.newTaskLine!(text, { ...details, under: undefined }, filter, localDay());
      const now = localNow();
      const pad = (value: number) => String(value).padStart(2, "0");
      const plan = await core.tasks(line, { op: "convert", request: {
        start_byte: 0, end_byte: notebookEncoder.encode(line).length, filter, under: details?.under ?? "",
        type: type ? coreType(type) : null, template: type ? await readTextFile(store, type.template) : null,
        paths: await store.list(), now: `${localDay()}T${pad(now.hour)}:${pad(now.minute)}`,
      } }) as { path: string; source: string };
      const bytes = notebookEncoder.encode(await sessions.fill(plan.source));
      const slash = plan.path.lastIndexOf("/");
      const name = plan.path.slice(slash + 1).replace(/\.md$/i, "");
      for (let number = 1; number <= 999; number += 1) {
        const path = capturePath(plan.path.slice(0, Math.max(0, slash)), name, number);
        const taken = async () => (await store.list()).some((stored) => sameNameKey(stored) === sameNameKey(path));
        if (await taken()) continue;
        await keepLinks(path);
        try {
          await store.writeIf(path, bytes, null);
        } catch (error) {
          if (await taken()) continue;
          throw failed("storage_failed", `The browser could not save the task. ${describe(error)}`);
        }
        onWrite();
        return { path, revision: core.revision(bytes) };
      }
      throw nameTaken(plan.path);
    },
    async convertTask(task, id) {
      const type = (await this.objectTypes!()).types.find(({ name }) => name === "Task");
      const template = type ? await readTextFile(store, type.default_template ?? type.template) : null;
      const filter = await this.taskFilter!();
      const now = localNow();
      const pad = (value: number) => String(value).padStart(2, "0");
      let time: string | null = null;
      const made = await convertLine(core, store, {
        id, path: task.path, revision: task.revision, start: task.start_byte, end: Math.max(task.end_byte, task.detail_end ?? 0),
        async plan(source, vault) {
          const paths = await vault.list();
          const plan = await core.tasks(source, { op: "convert", request: {
            start_byte: task.start_byte, end_byte: task.end_byte, filter,
            type: type ? coreType(type) : null, template, paths,
            now: `${localDay()}T${pad(now.hour)}:${pad(now.minute)}`,
          } }) as { path: string; source: string; patch: unknown };
          const wanted = sameNameKey(plan.path);
          if (paths.some((path) => sameNameKey(path) === wanted)) throw nameTaken(plan.path);
          // Taking the task out is an edit of its note.
          const patch = taskPatch(plan.patch)!;
          // As they are under the conversion's lock: another tab may just have changed them.
          const rules = await dateRules(vault);
          const edit = await sessions.stamp(task.path, source, [patch], rules);
          time = edit.time;
          return { path: plan.path, source: await sessions.fill(plan.source, rules), patches: edit.patches };
        },
      });
      sessions.saved(task.path, time);
      onWrite();
      return made;
    },
    async listComments(source) {
      return texts.comments(source);
    },
    async planCommentAdd(source, start, end, text) {
      return core.planCommentAdd(source, start, end, text);
    },
    async planCommentEdit(source: string, comment: Comment, text: string) {
      return core.planCommentEdit(source, comment, text);
    },
    async planCommentRemove(source: string, comment: Comment) {
      return core.planCommentRemove(source, comment);
    },
    async graph(center, depth) {
      const notes = (await allNotes()).map(({ path, source }) => ({ path, text: source }));
      try {
        return await core.graph(notes, center, Math.min(3, Math.max(1, depth)));
      } catch (error) {
        throw failed("invalid_request", (error as { message?: string }).message ?? describe(error));
      }
    },
    similar: (path, limit) => desk.similar(path, limit),
    async similarPairs(perNote, maxPairs) {
      const near = await desk.near(perNote, maxPairs).catch(() => null);
      if (near) return near;
      const notes = (await allNotes()).map(({ path, source }) => ({ path, text: source }));
      try {
        return await core.similarPairs(notes, perNote, maxPairs);
      } catch (error) {
        throw failed("invalid_request", (error as { message?: string }).message ?? describe(error));
      }
    },
    async dailyNote(date, chosen) {
      const own = await ownDaily(chosen ?? DEFAULT_DAILY);
      const settings = own?.settings ?? chosen ?? DEFAULT_DAILY;
      const shape = (error: unknown): CommandError => {
        const shaped = error as { code?: string; message?: string } | null;
        return failed(shaped?.code ?? "daily_failed", shaped?.message ?? describe(error));
      };
      let path: string;
      try {
        path = await core.dailyPath(date, settings);
      } catch (error) {
        throw shape(error);
      }
      try {
        await store.read(path);
        return { path, created: false };
      } catch {
        // Not there yet: the template and the earlier notes follow.
      }
      // With a rule of the vault's own the day may have its note somewhere else.
      const [found] = await own?.days((day) => day === date) ?? [];
      if (found) return { path: found.path, created: false };
      let template: string | null = null;
      if (settings.template !== null) {
        try {
          template = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
            .decode((await store.read(settings.template)).bytes);
        } catch {
          const folder = settings.template.split("/").slice(0, -1).join("/");
          const folder_exists = folder === ""
            || (await store.list()).some((stored) => stored.startsWith(`${folder}/`));
          throw failed(
            folder_exists ? "template_missing" : "template_folder_missing",
            folder_exists
              ? `The template note ${settings.template} is not in this vault.`
              : `The template folder ${folder} is not in this vault.`,
          );
        }
      }
      let earlier: { path: string; source: string }[] = [];
      if (settings.carryOver) {
        const paths = (await store.list()).filter((stored) =>
          /\.md$/i.test(stored) && !stored.split("/").some((part) => part.startsWith(".")));
        const before = (own ? await own.days((day) => day < date) : await core.dailyDates(settings, paths))
          .filter((note) => note.date < date)
          .sort((a, b) => (a.date === b.date
            ? (a.path < b.path ? 1 : a.path > b.path ? -1 : 0)
            : (a.date < b.date ? 1 : -1)));
        for (const entry of before) {
          const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
            .decode((await store.read(entry.path)).bytes);
          // The planner knows a day by its place under the settings.
          earlier.push({ path: own ? await core.dailyPath(entry.date, settings) : entry.path, source });
        }
      }
      const now = new Date();
      const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      if (template === null && await notebookKind(core, store) === "objects") {
        // The template of the type Daily; one that cannot be used must not keep the user from today's note.
        try {
          const types = await browserObjectTypes(core, store);
          const type = types.types.find(({ name }) => name === "Daily");
          const text = type && await readTextFile(store, type.default_template ?? type.template);
          const [year, month, day] = date.split("-").map(Number);
          if (type && text) template = (await core.createObject({ types: JSON.stringify(types), type: type.name, template: text, properties: {},
            title: path.split("/").pop()!.replace(/\.md$/i, ""), now: { ...localNow(), year, month, day } })).source;
        } catch { /* as without a template */ }
      }
      let plan: { path: string; source: string; carried: number };
      try {
        plan = await core.dailyPlan({ date, time, settings, template, earlier });
        if (own) plan.source = await core.rules(await rulesText(), { op: "daily_stamp", source: plan.source, day: date }) as string;
        if (await notebookKind(core, store) === "objects") plan.source = await core.notebook<string>({ op: "daily", source: plan.source });
      } catch (error) {
        throw shape(error);
      }
      await refuseTaken(plan.path);
      await keepLinks(plan.path);
      try {
        // The store's create: the file must not exist, as the sync import writes.
        await store.writeIf(plan.path, new TextEncoder().encode(await sessions.fill(plan.source)), null);
      } catch (error) {
        try {
          await store.read(plan.path);
          return { path: plan.path, created: false };
        } catch {
          throw failed("storage_failed", `The browser could not save the daily note. ${describe(error)}`);
        }
      }
      onWrite();
      return { path: plan.path, created: true };
    },
    async captureNote(request: CaptureNoteRequest) {
      if (!(await this.capabilities()).write) throw failed("read_only", "This vault is read-only, so the capture was not written.");
      const source = request.source;
      if (!source || !/^[A-Za-z0-9-]+$/.test(source)) {
        throw failed("invalid_source", "The capture source is one word of letters, digits, and `-`.");
      }
      const title = captureTitle(request.title);
      if (!title) throw failed("empty_title", "The title is empty.");
      const created = noteTime();
      const name = captureFileName(created)!;
      const rendered = renderCapture(title, request.body, source, created, request.tags ?? []);
      const objects = await notebookKind(core, store) === "objects";
      const rules = await rulesText();
      const usual = async () => ({
        folder: objects ? "Inbox" : (request.folder ?? "Inbox").trim().replace(/^\/+|\/+$/g, ""),
        source: objects ? await core.notebook<string>({ op: "capture", source: rendered }) : rendered,
      });
      // Rules nobody can read must not cost the user a thought: it is kept as in a vault without any.
      const plan = rules === null ? await usual() : await ruled(rules, {
        op: "capture", objects, folder: request.folder ?? null, title, body: request.body, source, created, tags: request.tags ?? [],
      }).catch(usual) as { folder: string; source: string };
      const folder = plan.folder;
      const bytes = new TextEncoder().encode(await sessions.fill(plan.source));
      for (let number = 1; number <= 999; number += 1) {
        const path = capturePath(folder, name, number);
        const taken = async () => (await store.list()).some((stored) => sameNameKey(stored) === sameNameKey(path));
        if (await taken()) continue;
        await keepLinks(path);
        try {
          await store.writeIf(path, bytes, null);
        } catch {
          if (await taken()) continue;
          throw failed("storage_failed", "The browser could not save the capture.");
        }
        onWrite();
        return { path, revision: core.revision(bytes) };
      }
      throw failed("storage_failed", "The browser could not save the capture.");
    },
    async listInbox(): Promise<HostInboxGroup[]> {
      const text = await rulesText();
      if (text !== null) {
        const rules = await ruled(text, { op: "read" }) as VaultRules;
        const notes = inboxCandidates(rules, await allNotes());
        return notes.length === 0 ? [] : await ruled(text, { op: "inbox", templates: await templatesFolder(store), notes: pairs(notes) }) as HostInboxGroup[];
      }
      const candidates = [], sources = new Map<string, string>();
      for (const { path, source } of await allNotes()) {
        // Without the word in it a note outside the folder has no inbox property.
        if (!path.startsWith("Inbox/") && !/inbox/i.test(source)) continue;
        try {
          const fields = (await this.properties(source)).properties ?? [];
          const type = fields.find(([name]) => name === "type")?.[1];
          const origin = fields.find(([name]) => name === "source")?.[1];
          const indexed = type === "Inbox item" && path.startsWith("Inbox/")
            ? [...fields, ["inbox", typeof origin === "string" ? origin : "capture"] as [string, string]]
            : fields;
          candidates.push({ path, properties: indexed });
          sources.set(path, source);
        } catch { /* properties this app cannot read */ }
      }
      return Promise.all(inboxGroups(candidates).map(async (group) => ({
        source: group.source,
        notes: await Promise.all(group.notes.map(async (note) => ({ path: note.path, title: note.title, source: note.source, created: note.created, preview: await taskLineOf(this, sources.get(note.path)!) }))),
      })));
    },
    async processInboxNote(path, revision, mode, folder) {
      const note = await this.readNote(path);
      if (note.revision !== revision) throw { kind: "conflict", current_revision: note.revision };
      const plan = await finishPlan(mode, folder ?? "");
      // Planned before anything is written: a note whose properties cannot be edited stays where it is.
      const edit = Object.keys(plan.set).length ? { set: plan.set } as PropertyEdit : null;
      if (edit) await this.planPropertyEdit(note.source, edit);
      const title = shownTitle(path, (await this.properties(note.source)).properties ?? []);
      const newPath = plan.trash ? path : finishedPath(path, title, plan.folder, (await store.list()).filter((other) => !hidden(other)));
      let current: Snapshot = note;
      if (newPath !== path) {
        const clash = (await store.list()).find((stored) => sameNameKey(stored) === sameNameKey(newPath));
        if (clash !== undefined) throw failed("exists", `${newPath} is already in this vault.`);
        current = await this.moveNote!(path, note.revision, newPath);
      }
      const patch = edit && await this.planPropertyEdit(current.source, edit);
      if (patch) current = await this.editNote({ path: newPath, revision: current.revision, patches: [patch] });
      const processed = mode === "done" || edit !== null || plan.trash;
      if (!plan.trash) return { path: newPath, revision: current.revision, processed };
      try {
        const gone = await this.deleteNote!({ path: newPath, expectedRevision: current.revision });
        return { path: newPath, revision: current.revision, processed, trash_path: gone.trashPath };
      } catch (error) {
        // Not in the Trash: then not marked as dealt with either.
        if (patch) await this.editNote({ path: newPath, revision: current.revision, patches: [restorePatch(current.source, note.source)] }).catch(() => undefined);
        throw error;
      }
    },
    async planLinks(from, to) {
      const { notes, files } = await vaultForMove();
      // A note already at `to` was made from the one at `from`: the links lead to it.
      return core.planMoveLinks(notes.filter(({ path }) => path === from || path !== to).map(({ path, source }) => ({ path, source })), files, from, to);
    },
    async vaultRules() {
      const text = await rulesText();
      return text === null ? { version: 1 } : await ruled(text, { op: "read" }) as VaultRules;
    },
    async saveVaultRules(change) {
      const objects = await notebookKind(core, store) === "objects";
      const templates = await templatesFolder(store);
      const save = (text: string | null) => ruled(text, { op: "save", objects, change, templates }) as Promise<{ text: string }>;
      // Rules nobody can read are replaced.
      const { text } = await save(await rulesText()).catch((error) => {
        if (error?.code === "invalid_rules") return save(null);
        throw error;
      });
      await this.writeConfig(RULES_PATH, text);
      return JSON.parse(text) as VaultRules;
    },
    async previewVaultRule(change, settings, day) {
      return await ruled(null, {
        op: "preview", objects: await notebookKind(core, store) === "objects", change, settings, day,
        templates: await templatesFolder(store), notes: pairs(previewCandidates(change, await allNotes())),
      }) as RulePreview;
    },
    async saveTaskFilter(filter) {
      const text = await taskConfig();
      const next = await ruled(text || null, { op: "task_filter", filter }) as { text: string };
      await this.writeConfig(TASKS_PATH, next.text);
    },
    async listDailyNotes(cursor, limit = 100, chosen) {
      const settings = chosen ?? DEFAULT_DAILY;
      const own = await ownDaily(settings);
      const paths = own ? [] : (await store.list()).filter((stored) =>
        /\.md$/i.test(stored) && !stored.split("/").some((part) => part.startsWith(".")));
      const notes = (own ? await own.days() : await core.dailyDates(settings, paths)).sort((a, b) => (a.date === b.date
        ? (a.path < b.path ? 1 : a.path > b.path ? -1 : 0)
        : (a.date < b.date ? 1 : -1)));
      let start = 0;
      if (cursor !== undefined) {
        const [date, path] = cursor.split("\t");
        const index = notes.findIndex((note) => note.date === date && note.path === path);
        if (index < 0) throw failed("invalid_cursor", "The daily notes have changed. List them again.");
        start = index + 1;
      }
      const page = notes.slice(start, start + Math.max(1, Math.min(100, limit)));
      const last = page[page.length - 1];
      const next = last !== undefined && start + page.length < notes.length
        ? `${last.date}\t${last.path}`
        : undefined;
      return next === undefined ? { notes: page } : { notes: page, next };
    },
    async objectTypes() {
      try {
        return await browserObjectTypes(core, store);
      } catch (error) {
        throw shapedObject(error);
      }
    },
    async objectTemplateFile(path: string) {
      const bytes = await store.readBytes(path);
      if (bytes === null) throw failed("missing_template", `The template note ${path} is not in this vault.`);
      let source: string;
      try {
        source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        throw failed("invalid_template", "The template is not UTF-8 text");
      }
      return { source, revision: core.revision(bytes) };
    },
    async createObjectType(request: any) {
      if (readOnly) throw failed("read_only", "This vault is open read-only.");
      const dryRun = request.dry_run === true;
      const set = await this.objectTypes!();
      const name = String(request.name ?? "");
      if (set.types.some((candidate) => candidate.name === name)) {
        throw failed("invalid_type", `a type called ${JSON.stringify(name)} already exists`);
      }
      const plural = String(request.plural ?? "") || pluralOf(name);
      const objects = await notebookKind(core, store) === "objects";
      const folder = objects ? plural : String(request.folder ?? "") || plural;
      const kind: any = {
        name,
        icon: String(request.icon ?? "file"),
        ...(request.color ? { color: String(request.color) } : {}),
        plural,
        folder,
        file_name: String(request.file_name ?? "{{title}}"),
        template: String(request.template ?? "") || `${(await templatesFolder(store))}/${name}.md`,
        base: objects ? await objectPlacement(core, `${plural}.base`) : String(request.base ?? "") || derivedBase({ folder, name }),
        properties: (request.properties ?? []).map((property: any) => {
          const out: any = { key: String(property.key ?? ""), kind: String(property.kind ?? "text") };
          if (property.target) out.target = String(property.target);
          if (property.many && out.kind === "link") out.many = true;
          if (property.preset !== undefined) out.default = property.preset;
          else if (property.default !== undefined) out.default = property.default;
          if (Array.isArray(property.choices)) out.choices = property.choices.map(String);
          if (property.stars) out.stars = Number(property.stars);
          if (property.auto === true) out.auto = true;
          return out;
        }),
        view: request.view ?? { kind: "table", columns: [], sort: [{ property: "file.name", descending: false }] },
        template_body: request.body ?? null,
      };
      // The dates the app keeps: both unless the request says otherwise.
      for (const key of ["created", "updated"]) {
        if (Array.isArray(request.dates) && !request.dates.includes(key)) continue;
        const own = kind.properties.find((property: any) => property.key === key);
        if (!own) kind.properties.push({ key, kind: "date", auto: true });
        else if (own.kind === "date") { own.auto = true; delete own.default; }
      }
      if (kind.view.columns.length === 0) kind.view.columns = kind.properties.map((property: any) => property.key);
      const kinds = objects ? await settleKinds(store, kind.properties) : null;
      // Validate the whole set with the core before writing anything.
      try {
        // `template_body` is host-only state; the strict type parser has no
        // such field, so validate without it and keep it for generation.
        const { template_body: _body, ...validated } = kind;
        await core.objectTypes(JSON.stringify({ version: 1, types: [...set.types, validated] }));
      } catch (error) {
        throw shapedObject(error);
      }
      const receipt: any = {
        name, template_path: kind.template, template: dryRun ? "would_create" : "created",
        base: kind.base, notes_updated: 0, notes_skipped: [], warnings: [],
      };
      if (dryRun) return receipt;
      if (kinds?.fresh.length) {
        let { source } = kinds;
        for (const { key, kind: word } of kinds.fresh) source = await core.notebook<string>({ op: "registry", source, key, kind: word, word });
        await store.put(PROPERTY_TYPES_PATH, new TextEncoder().encode(source!));
      }
      const text = await core.generatedTemplate(kind);
      const bytes = new TextEncoder().encode(text);
      const existing = await store.readBytes(kind.template);
      if (existing === null) {
        await keepLinks(kind.template);
        await store.writeIf(kind.template, bytes, null).catch(() => undefined);
      } else {
        receipt.template = "kept";
        receipt.warnings.push(`the template ${kind.template} already exists, so it was left as it is`);
      }
      // writeBase takes the base *text*; pre-encoding it would store the
      // comma-joined byte values as the file's contents.
      const baseText = await core.plannedBase(coreType(kind));
      const base = await writeBase(store, core, kind.base, baseText as any, keepLinks);
      if (base.status === "base_modified") receipt.warnings.push(`the base ${kind.base} was edited by hand, so it was left as it is`);
      else if (base.status === "failed") receipt.warnings.push(`the base could not be written: ${base.message ?? "unknown error"}`);
      onWrite();
      return receipt;
    },
    async updateObjectType(request: any) {
      if (readOnly) throw failed("read_only", "This vault is open read-only.");
      const dryRun = request.dry_run === true;
      const set = await this.objectTypes!();
      const original = String(request.type ?? "");
      const before = set.types.find((candidate) => candidate.name === original);
      if (!before) throw failed("unknown_type", `no object type is called ${JSON.stringify(original)}`);
      const file = await this.objectTemplateFile!(before.template);
      if (String(request.expected_revision ?? "") !== file.revision) {
        throw { kind: "conflict", current_revision: file.revision };
      }
      const next: any = {
        ...before,
        name: String(request.name ?? before.name),
        plural: String(request.plural ?? before.plural),
        icon: String(request.icon ?? before.icon),
        color: request.color === undefined ? before.color : request.color ?? undefined,
        folder: String(request.folder ?? before.folder),
        file_name: String(request.file_name ?? before.file_name),
        template: String(request.template ?? before.template),
        base: String(request.base ?? before.base),
        properties: request.properties ? request.properties.map((property: any) => {
          const out: any = { key: String(property.key ?? ""), kind: String(property.kind ?? "text") };
          if (property.target) out.target = String(property.target);
          if (property.many && out.kind === "link") out.many = true;
          if (property.preset !== undefined) out.default = property.preset;
          else if (property.default !== undefined) out.default = property.default;
          const known = before.properties.find(({ key }) => key === out.key);
          const choices = property.choices ?? known?.choices;
          const stars = property.stars ?? known?.stars;
          if (choices && out.kind === "text") out.choices = choices.map(String);
          if (stars && out.kind === "number") out.stars = Number(stars);
          // A listed date the app keeps stays the app's.
          if (known?.auto && out.kind === "date") { out.auto = true; delete out.default; }
          return out;
        }) : before.properties,
        template_body: request.body ?? (before as any).template_body ?? null,
      };
      if (request.properties && await notebookKind(core, store) === "objects") await settleKinds(store, next.properties);
      if (!next.view || !Array.isArray(next.view.columns)) next.view = { kind: "table", columns: [], sort: [{ property: "file.name", descending: false }] };
      try {
        const { template_body: _body, ...validated } = next;
        await core.objectTypes(JSON.stringify({
          version: 1, types: set.types.filter((c) => c.name !== original).concat(validated),
        }));
      } catch (error) {
        throw shapedObject(error);
      }
      const receipt: any = {
        name: next.name, template_path: next.template,
        template: dryRun ? "would_update" : "updated", base: next.base,
        notes_updated: 0, notes_skipped: [], warnings: [],
      };
      if (dryRun) return receipt;
      const resolved = { ...next, view: { ...next.view, columns: next.view.columns.length ? next.view.columns : next.properties.map((p: any) => p.key) } };
      const synced = await core.syncTemplate(file.source, before as any, resolved);
      await store.put(next.template, new TextEncoder().encode(synced));
      // Base columns follow the properties in step: a generated base gains
      // new keys and drops removed ones, while a hand-edited base is left.
      const plannedKind = {
        ...resolved,
        view: { ...resolved.view, columns: next.properties.map((p: any) => p.key) },
      };
      const beforeKind = {
        ...before,
        view: { ...(before as any).view, columns: before.properties.map((p: any) => p.key) },
      };
      const currentBase = await store.readBytes(before.base);
      if (currentBase !== null) {
        const planned = await core.replannedBase(new TextDecoder().decode(currentBase), coreType(beforeKind), coreType(plannedKind));
        if (planned !== null) await store.put(next.base, new TextEncoder().encode(planned));
      } else {
        await writeBase(store, core, next.base, await core.plannedBase(coreType(plannedKind)) as any, keepLinks);
      }
      onWrite();
      return receipt;
    },
    async renameObjectType(request: any) {
      if (readOnly) throw failed("read_only", "This vault is open read-only.");
      const dryRun = request.dry_run === true;
      const from = String(request.type ?? "");
      const to = String(request.new_name ?? "");
      const set = await this.objectTypes!();
      const before = set.types.find((candidate) => candidate.name === from);
      if (!before) throw failed("unknown_type", `no object type is called ${JSON.stringify(from)}`);
      const notes = await notesWithType(store, core, from, before.template);
      const plural = pluralOf(to);
      const folder = before.folder === before.plural ? plural : before.folder;
      const basePath = before.base === derivedBase(before as any)
        ? (folder ? `${folder}/${to}.base` : `${to}.base`)
        : before.base;
      if (dryRun) {
        return { from, to, note_count: notes.length, notes, base_path: basePath };
      }
      const file = await this.objectTemplateFile!(before.template);
      if (String(request.expected_revision ?? "") !== file.revision) {
        throw { kind: "conflict", current_revision: file.revision };
      }
      const next: any = { ...before, name: to, plural, folder, base: basePath };
      next.template = before.template === `${await templatesFolder(store)}/${from}.md`
        ? `${await templatesFolder(store)}/${to}.md`
        : before.template;
      // Rename note type fields (revision-checked per note via the store).
      let updated = 0;
      const skipped: string[] = [];
      for (const path of notes) {
        try {
          const bytes = await store.readBytes(path);
          if (bytes === null) { skipped.push(`${path}: unreadable`); continue; }
          const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
          const patch = await core.planPropertyEdit(source, { set: { type: to } }, JSON.stringify({ version: 1, types: set.types }));
          if (!patch) continue;
          const snapshot = await store.read(path);
          await store.edit({ path, expectedRevision: snapshot.revision, patches: [patch as any] });
          updated += 1;
        } catch (error) {
          skipped.push(`${path}: ${describe(error)}`);
        }
      }
      // Folder move when the folder was the plural.
      if (before.folder === before.plural && folder !== before.folder) {
        for (const path of notes) {
          const slash = path.lastIndexOf("/");
          if (slash < 0 || path.slice(0, slash) !== before.folder) continue;
          const target = `${folder}/${path.slice(slash + 1)}`;
          try {
            const snapshot = await store.read(path);
            await refuseTaken(target, path);
            await store.renameIf(path, target, snapshot.revision);
          } catch (error) {
            skipped.push(`${path}: not moved (${describe(error)})`);
          }
        }
      }
      const synced = await core.syncTemplate(file.source, before as any, { ...next, view: (before as any).view });
      if (next.template !== before.template) {
        if ((await store.readBytes(next.template)) === null) {
          await keepLinks(next.template);
          await store.writeIf(next.template, new TextEncoder().encode(synced), null).catch(() => undefined);
        }
      } else {
        await store.put(next.template, new TextEncoder().encode(synced));
      }
      // Link targets in other definitions follow.
      for (const other of set.types) {
        if (other.name === from) continue;
        if (!other.properties.some((p: any) => p.kind === "link" && p.target === from)) continue;
        const linked: any = { ...other, properties: other.properties.map((p: any) => (p.kind === "link" && p.target === from ? { ...p, target: to } : p)) };
        try {
          const otherFile = await this.objectTemplateFile!(other.template);
          const linkedSynced = await core.syncTemplate(otherFile.source, other as any, linked);
          await store.put(other.template, new TextEncoder().encode(linkedSynced));
        } catch { /* reported by the receipt through notes_skipped below */ }
      }
      // Base filter.
      const currentBaseBytes = await store.readBytes(before.base);
      if (currentBaseBytes !== null) {
        const currentBase = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(currentBaseBytes);
        const needle = `type == "${from}"`;
        if (currentBase.includes(needle)) {
          const patched = currentBase.replace(needle, `type == "${to}"`);
          if (basePath !== before.base) {
            await keepLinks(basePath);
            await store.writeIf(basePath, new TextEncoder().encode(patched), null).catch(() => undefined);
          } else {
            await store.put(before.base, new TextEncoder().encode(patched));
          }
        }
      } else {
        await writeBase(store, core, basePath, await core.plannedBase(coreType(next)) as any, keepLinks);
      }
      onWrite();
      return {
        name: to, template_path: next.template, template: "renamed", base: basePath,
        notes_updated: updated, notes_skipped: skipped, warnings: [],
      };
    },
    async removeObjectType(request: any) {
      if (readOnly) throw failed("read_only", "This vault is open read-only.");
      const dryRun = request.dry_run === true;
      const name = String(request.type ?? "");
      const set = await this.objectTypes!();
      const before = set.types.find((candidate) => candidate.name === name);
      if (!before) throw failed("unknown_type", `no object type is called ${JSON.stringify(name)}`);
      if (set.types.some((c) => c.name !== name && c.properties.some((p: any) => p.kind === "link" && p.target === name))) {
        throw failed("invalid_type", `another type still links to ${JSON.stringify(name)}; change those links first`);
      }
      const file = await this.objectTemplateFile!(before.template);
      if (String(request.expected_revision ?? "") !== file.revision) {
        throw { kind: "conflict", current_revision: file.revision };
      }
      const notes = await notesWithType(store, core, name, before.template);
      const receipt: any = {
        name, template_path: before.template,
        template: dryRun ? "would_remove" : "removed", base: before.base,
        notes_updated: notes.length, notes_skipped: [], warnings: [],
      };
      if (dryRun) return receipt;
      const generated = await core.generatedTemplate(before as any);
      if (file.source === generated) {
        try { await store.removeIf(before.template, file.revision); } catch { /* kept */ }
      } else {
        receipt.template = "kept";
        receipt.warnings.push("the template was edited by hand, so it was kept");
      }
      onWrite();
      return receipt;
    },
    async adoptObjectCandidate(request: any) {
      if (readOnly) throw failed("read_only", "This vault is open read-only.");
      const dryRun = request.dry_run === true;
      const name = String(request.name ?? "");
      const folder = String(request.folder ?? "");
      const found = await this.detectConventions!();
      const candidate = found.object_candidates.find((c: any) => c.name === name && c.folder === folder);
      if (!candidate) throw failed("unknown_type", `no detected candidate called ${JSON.stringify(name)} in ${JSON.stringify(folder)}`);
      return this.createObjectType!({
        name, plural: pluralOf(name), folder: folder || pluralOf(name),
        properties: candidate.common_properties
          .filter((p: any) => p.name !== "type" && p.name !== "category")
          .map((p: any) => ({ key: p.name, kind: p.kind === "checkbox" || p.kind === "date" || p.kind === "number" || p.kind === "list" ? p.kind : "text" })),
        dry_run: dryRun,
      });
    },
    async listPropertyTypes() {
      const bytes = await store.readBytes(PROPERTY_TYPES_PATH);
      if (bytes === null) return { types: {}, revision: null };
      let types: unknown;
      try {
        types = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
      } catch {
        throw failed("invalid_json", ".obsidian/types.json is not valid JSON");
      }
      if (!types || typeof types !== "object" || Array.isArray(types)) {
        throw failed("invalid_json", ".obsidian/types.json must be a JSON object of property types");
      }
      return { types: types as Record<string, string>, revision: core.revision(bytes) };
    },
    async setPropertyType(request: any) {
      if (readOnly) throw failed("read_only", "This vault is open read-only.");
      const dryRun = request.dry_run === true;
      const property = String(request.property ?? "");
      const kind = request.kind ? String(request.kind) : null;
      const kinds = ["text", "list", "number", "checkbox", "date", "datetime", "tags", "aliases"];
      if (kind !== null && !kinds.includes(kind)) {
        throw failed("invalid_type", `${JSON.stringify(kind)} is not a property type`);
      }
      const mismatches = kind ? propertyMismatches(await allNotes(), core, property, kind) : [];
      if (dryRun) return { property, kind, mismatches, dry_run: true };
      const current = await store.readBytes(PROPERTY_TYPES_PATH);
      let map: Record<string, string> = {};
      if (current !== null) {
        try { map = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(current)) ?? {}; }
        catch { throw failed("invalid_json", ".obsidian/types.json is not valid JSON"); }
      }
      const expected = request.expected_revision ?? null;
      const currentRevision = current === null ? null : core.revision(current);
      if (expected === null ? current !== null : currentRevision !== expected) {
        throw { kind: "conflict", current_revision: currentRevision ?? core.revision(new Uint8Array()) };
      }
      if (kind === null) delete map[property];
      else map[property] = kind;
      const bytes = new TextEncoder().encode(`${JSON.stringify(map, null, 2)}\n`);
      try {
        await store.writeIf(PROPERTY_TYPES_PATH, bytes, currentRevision);
      } catch (error) {
        throw failed("storage_failed", `The browser could not save the property types. ${describe(error)}`);
      }
      onWrite();
      return { property, kind, revision: core.revision(bytes), mismatches };
    },
    async listPinned() {
      let text: string | null;
      try {
        text = await pinnedText(store);
      } catch (error) {
        throw failed("invalid_pinned", `The pin list could not be read. ${describe(error)}`);
      }
      // Validate with the core first: a malformed file is an error, never an
      // empty list that a later write would silently replace.
      try {
        core.pinnedPlan(text, "pin", "__validate__.md");
      } catch (error) {
        const shaped = error as { code?: string; message?: string } | null;
        if (shaped?.code !== "already_pinned" && shaped?.code !== "not_pinned") {
          // A pin at a valid path only fails here on the stored file itself
          // (malformed, duplicate, or unpinnable entries); `already_pinned`
          // would mean the file lists the probe path, which it never does
          // unless a user pinned it by hand — then it is valid too.
          if (shaped?.code === "invalid_pinned" || shaped?.code === "invalid_pinned_path") {
            throw shapedObject(error);
          }
        }
      }
      return pinnedEntries(pinnedPaths(text));
    },
    async pin(path, position) {
      const text = await pinnedText(store);
      let planned: string | null;
      try {
        planned = core.pinnedPlan(text, "pin", path, position);
      } catch (error) {
        throw shapedObject(error);
      }
      if (planned === null) return pinnedEntries(pinnedPaths(text));
      // The note must exist, as on the desktop.
      if (!(await store.list()).includes(path)) {
        throw failed("not_found", `${path} is not in this vault.`);
      }
      const bytes = new TextEncoder().encode(planned);
      const expected = text === null ? null : core.revision(new TextEncoder().encode(text));
      try {
        await store.writeIf(PINNED_PATH, bytes, expected);
      } catch (error) {
        const now = await store.readBytes(PINNED_PATH);
        const current = now === null ? core.revision(new Uint8Array()) : core.revision(now);
        if (expected === null ? now !== null : now === null || current !== expected) {
          throw { kind: "conflict", current_revision: current };
        }
        throw failed("storage_failed", `The browser could not save the pin list. ${describe(error)}`);
      }
      onWrite();
      return pinnedEntries(pinnedPaths(planned));
    },
    async unpin(path) {
      const text = await pinnedText(store);
      let planned: string | null;
      try {
        planned = core.pinnedPlan(text, "unpin", path);
      } catch (error) {
        throw shapedObject(error);
      }
      if (planned === null) return pinnedEntries(pinnedPaths(text));
      const bytes = new TextEncoder().encode(planned);
      const expected = text === null ? null : core.revision(new TextEncoder().encode(text));
      try {
        await store.writeIf(PINNED_PATH, bytes, expected);
      } catch (error) {
        const now = await store.readBytes(PINNED_PATH);
        const current = now === null ? core.revision(new Uint8Array()) : core.revision(now);
        if (expected === null ? now !== null : now === null || current !== expected) {
          throw { kind: "conflict", current_revision: current };
        }
        throw failed("storage_failed", `The browser could not save the pin list. ${describe(error)}`);
      }
      onWrite();
      return pinnedEntries(pinnedPaths(planned));
    },
    async movePinned(path, toIndex) {
      const text = await pinnedText(store);
      let planned: string | null;
      try {
        planned = core.pinnedPlan(text, "move", path, toIndex);
      } catch (error) {
        throw shapedObject(error);
      }
      if (planned === null) return pinnedEntries(pinnedPaths(text));
      const bytes = new TextEncoder().encode(planned);
      const expected = text === null ? null : core.revision(new TextEncoder().encode(text));
      try {
        await store.writeIf(PINNED_PATH, bytes, expected);
      } catch (error) {
        const now = await store.readBytes(PINNED_PATH);
        const current = now === null ? core.revision(new Uint8Array()) : core.revision(now);
        if (expected === null ? now !== null : now === null || current !== expected) {
          throw { kind: "conflict", current_revision: current };
        }
        throw failed("storage_failed", `The browser could not save the pin list. ${describe(error)}`);
      }
      onWrite();
      return pinnedEntries(pinnedPaths(planned));
    },
    async createTypeTemplate(typeName: string, name: string) {
      if (readOnly) throw failed("read_only", "This vault is open read-only.");
      const type = (await this.objectTypes!()).types.find((candidate) => candidate.name === typeName);
      if (!type) throw failed("unknown_type", `This vault has no object type called ${typeName}.`);
      const source = await readTextFile(store, type.template);
      if (source === null) throw failed("missing_template", "The type's template is unavailable.");
      const made = await core.notebook<{ file: string; source: string }>({ op: "new_template", source, name });
      const folder = await templatesFolder(store);
      const path = folder ? `${folder}/${made.file}` : made.file;
      if ((await store.list()).some((stored) => sameNameKey(stored) === sameNameKey(path))) {
        throw failed("exists", "A template with this name exists.");
      }
      await keepLinks(path);
      await store.writeIf(path, notebookEncoder.encode(made.source), null);
      onWrite();
      return path;
    },
    async ensureObjectBase(typeName) {
      const set = await this.objectTypes!();
      const type = set.types.find((candidate) => candidate.name === typeName);
      if (type === undefined) {
        throw failed("unknown_type", `This vault has no object type called ${typeName}.`);
      }
      const planned = await core.plannedBase(coreType(type));
      const base = await writeBase(store, core, type.base, planned as any, keepLinks);
      onWrite();
      return base;
    },
    async createObject(request) {
      const set = await this.objectTypes!();
      const type = set.types.find((candidate) => candidate.name === request.type);
      if (type === undefined) {
        throw failed("unknown_type", `This vault has no object type called ${request.type}.`);
      }
      const chosen = request.template ?? type.default_template ?? type.template;
      if (chosen !== type.template && !type.templates?.includes(chosen)) {
        throw failed("missing_template", "This template does not belong to the type.");
      }
      const template = await store.readBytes(chosen);
      if (template === null) {
        throw failed("missing_template", `The template note ${chosen} is not in this vault.`);
      }
      const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(template);
      const typesJson = JSON.stringify(set);
      let plan: PlannedObject;
      try {
        plan = await core.createObject({
          types: typesJson,
          type: type.name,
          title: request.title,
          properties: request.properties ?? {},
          template: source,
          now: localNow(),
        });
      } catch (error) {
        throw shapedObject(error);
      }
      await refuseTaken(plan.path);
      await keepLinks(plan.path);
      const made = await sessions.fill(plan.source);
      const bytes = new TextEncoder().encode(made);
      try {
        await store.writeIf(plan.path, bytes, null);
      } catch (error) {
        throw failed("storage_failed", `The browser could not save the object. ${describe(error)}`);
      }
      const base = await writeBase(store, core, plan.base.path, plan.base.source, keepLinks);
      onWrite();
      return { path: plan.path, revision: core.revision(bytes), base, cursor_byte: cursorByte(plan, made) };
    },
    async createNote(request: CreateNoteRequest) {
      const objects = await notebookKind(core, store) === "objects";
      if (objects && request.templatePath === undefined) {
        const types = await browserObjectTypes(core, store);
        const type = types.types.find(({ name }) => name === "Note");
        if (!type) throw failed("unknown_type", "This notebook has no Note type.");
        const template = await readTextFile(store, type.default_template ?? type.template);
        if (template === null) throw failed("missing_template", "The Note template is unavailable.");
        const plan = await core.createObject({ types: JSON.stringify(types), type: type.name, title: request.title,
          properties: {}, template, now: localNow() });
        const made = await sessions.fill(plan.source);
        const bytes = notebookEncoder.encode(request.body ? `${made}\n\n${request.body}` : made);
        await refuseTaken(plan.path);
        await keepLinks(plan.path);
        await store.writeIf(plan.path, bytes, null);
        onWrite();
        return { path: plan.path, revision: core.revision(bytes), cursor_byte: cursorByte(plan, made) };
      }
      let plan: { path: string; source: string; cursor_byte?: number };
      if (request.templatePath !== undefined) {
        const bytes = await store.readBytes(request.templatePath);
        if (bytes === null) {
          const folder = request.templatePath.split("/").slice(0, -1).join("/");
          const folderExists = folder === ""
            || (await store.list()).some((stored) => stored.startsWith(`${folder}/`));
          throw failed(
            folderExists ? "template_missing" : "template_folder_missing",
            folderExists
              ? `The template note ${request.templatePath} is not in this vault.`
              : `The template folder ${folder} is not in this vault.`,
          );
        }
        let template: string;
        try {
          template = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        } catch {
          throw failed("template_missing", `The template note ${request.templatePath} is not text.`);
        }
        try {
          plan = await core.planNote({
            title: request.title, folder: request.folder ?? null, body: request.body ?? "",
            template, now: localNow(),
          });
        } catch (error) {
          throw shapedObject(error);
        }
        plan.source = stripDefinitionBlock(core, plan.source);
      } else {
        let made: { ok: true; note: { path: string; source: string; missing_required: string[] } } | { ok: false; error: { code: string; message: string } };
        try {
          made = await core.newNote({
            profile: null, type: "Note", title: request.title, now: localNow(),
            body: request.body ?? "",
          }) as typeof made;
        } catch (error) {
          throw failed("invalid_request", describe(error));
        }
        if (!made.ok) throw failed(made.error.code, made.error.message);
        if (made.note.missing_required.length) {
          throw failed("missing_required", `the Note type requires ${made.note.missing_required.join(", ")}`);
        }
        plan = { path: made.note.path, source: made.note.source };
        if (request.folder !== undefined) {
          const folder = request.folder.replace(/^\/+|\/+$/g, "");
          if (folder !== "") {
            if (folder.split("/").some((seg) => seg === "" || seg === "." || seg === ".." || seg.startsWith("."))) {
              throw failed("unsafe_path", `${request.folder} is not a folder in the vault.`);
            }
            const name = plan.path.split("/").pop()!;
            plan = { path: `${folder}/${name}`, source: plan.source };
          }
        }
      }
      if (objects) {
        const value = core.properties(plan.source).properties?.find(([key]) => key === "type")?.[1];
        const name = typeof value === "string" ? value : "Note";
        const type = (await browserObjectTypes(core, store)).types.find((candidate) => candidate.name === name);
        if (!type) throw failed("unknown_type", "The template names an unknown object type.");
        plan.path = await objectPlacement(core, plan.path, type.plural ?? type.folder);
        const patch = typeof value === "string" ? null
          : core.planPropertyEdit(plan.source, { set: { type: type.name } });
        if (patch) {
          const bytes = notebookEncoder.encode(plan.source);
          const updated = core.applyPatches(bytes, core.revision(bytes), [patch]);
          if (!updated.ok) throw failed("invalid_template", "The template's type could not be set.");
          if (plan.cursor_byte !== undefined && patch.endByte <= plan.cursor_byte) {
            plan.cursor_byte += updated.bytes.length - bytes.length;
          }
          plan.source = notebookDecoder.decode(updated.bytes);
        }
      }
      await refuseTaken(plan.path);
      await keepLinks(plan.path);
      const bytes = new TextEncoder().encode(await sessions.fill(plan.source));
      // The dates go into the frontmatter, before any cursor.
      if (plan.cursor_byte !== undefined) plan.cursor_byte += bytes.length - notebookEncoder.encode(plan.source).length;
      try {
        await store.writeIf(plan.path, bytes, null);
      } catch (error) {
        throw failed("storage_failed", `The browser could not save the note. ${describe(error)}`);
      }
      onWrite();
      return { path: plan.path, revision: core.revision(bytes), cursor_byte: plan.cursor_byte };
    },
    async listTemplates() {
      // The same convention as the native vault: the detected folder, else
      // a root Templates/ when one exists. Detection reads the folder
      // scope-free (its core configs are global); the notes listed here
      // come from the store, which the scope already filtered.
      let folder: string | null = null;
      try {
        folder = (await this.detectConventions({ rulesOnly: true })).templates_folder;
      } catch { /* fall through to the root fallback below */ }
      const listed = folder ?? "Templates";
      const paths = (await store.list()).filter((path) =>
        path.startsWith(`${listed}/`) && /\.md$/i.test(path)
        && !path.slice(listed.length + 1).includes("/"));
      const templates = paths
        .map((path) => ({ path, name: path.slice(listed.length + 1).replace(/\.md$/i, "") }))
        .sort((a, b) => a.path.localeCompare(b.path));
      return { templates_folder: folder, templates };
    },
    async insertTemplate(request) {
      if (!(await this.capabilities()).write) throw failed("read_only", "This vault is read-only.");
      let targetBytes: Uint8Array | null;
      try {
        targetBytes = await store.readBytes(request.path);
      } catch { targetBytes = null; }
      if (targetBytes === null) throw failed("not_found", `The note ${request.path} is not in this vault.`);
      let target: string;
      try {
        target = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(targetBytes);
      } catch { throw failed("not_found", `The note ${request.path} is not text.`); }
      if (core.revision(targetBytes) !== request.revision) {
        throw { kind: "conflict", current_revision: core.revision(targetBytes) };
      }
      const templateBytes = await store.readBytes(request.templatePath);
      if (templateBytes === null) {
        const tfolder = request.templatePath.split("/").slice(0, -1).join("/");
        const folderExists = tfolder === ""
          || (await store.list()).some((stored) => stored.startsWith(`${tfolder}/`));
        throw failed(
          folderExists ? "template_missing" : "template_folder_missing",
          folderExists
            ? `The template note ${request.templatePath} is not in this vault.`
            : `The template folder ${tfolder} is not in this vault.`,
        );
      }
      let template: string;
      try {
        template = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(templateBytes);
      } catch { throw failed("template_missing", `The template note ${request.templatePath} is not text.`); }
      const now = localNow();
      const pad = (n: number) => String(n).padStart(2, "0");
      let plan: { patches: { start_byte: number; end_byte: number; replacement: string }[]; cursor_byte: number };
      try {
        // What the native host reads with `pkm_retrieval::template_names`.
        const kind = core.properties(target).properties?.find(([key]) => key === "type")?.[1];
        plan = await core.planTemplateInsert({
          target, template,
          title: titleHeading(core.blocks(target)) || request.path.split("/").pop()?.replace(/\.md$/i, "") || "",
          kind: typeof kind === "string" ? kind : "",
          date: `${now.year}-${pad(now.month)}-${pad(now.day)}`,
          time: `${pad(now.hour)}:${pad(now.minute)}`,
          at_byte: request.atByte, replace_len: request.replaceLen ?? 0,
        });
      } catch (error) { throw shapedObject(error); }
      const saved = await this.editNote({
        path: request.path, revision: request.revision,
        patches: plan.patches.map((patch) => ({
          startByte: patch.start_byte, endByte: patch.end_byte, replacement: patch.replacement,
        })),
      });
      // The save may also have written the note's date, before the cursor.
      const expected = plan.patches.reduce((size, patch) =>
        size + notebookEncoder.encode(patch.replacement).length - (patch.end_byte - patch.start_byte), targetBytes.length);
      const moved = notebookEncoder.encode(saved.source).length - expected;
      return { path: saved.path, revision: saved.revision, cursor_byte: plan.cursor_byte + moved };
    },
    async importAttachment(request) {
      checkImportName(request.name);
      const given = request.bytes;
      const long = given instanceof Blob && given.size > MAX_IMPORT_BYTES ? given : null;
      const size = given instanceof Blob ? given.size : given.length;
      const limit = long && store.createFile ? MAX_LONG_FILE : MAX_IMPORT_BYTES;
      if (size > limit) throw failed("too_large", `The file is ${size} bytes, more than the ${limit}-byte limit.`);
      const bytes = long ? null : given instanceof Blob ? new Uint8Array(await given.arrayBuffer()) : given;
      const appBytes = await store.readBytes(APP_JSON_PATH);
      const appText = appBytes === null ? null
        : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(appBytes);
      // The vault's own setting (an external Obsidian vault's
      // attachmentFolderPath) wins; ours stands in only when the vault
      // names none. The core planner refuses a setting that would escape
      // the vault the same way on every host. A malformed app.json names
      // no folder on any host, so the device setting applies.
      let vaultSetting: string | null = null;
      if (appText !== null) {
        try {
          if ((JSON.parse(appText) as { attachmentFolderPath?: unknown })?.attachmentFolderPath !== undefined) {
            vaultSetting = appText;
          }
        } catch { /* not JSON: no vault setting */ }
      }
      const appJson = vaultSetting ?? deviceAttachmentFolderSetting();
      const objects = await notebookKind(core, store) === "objects";
      const explicitFolder = objects ? (await objectPlacement(core, request.folder === "Templates" ? `Templates/${request.name}` : request.name)).split("/")[0] : request.folder;
      // The folder and name come from the shared core planner, so the web,
      // desktop and MCP agree on where a file goes (including refusing an
      // external vault setting that would escape the vault).
      const folderOf = (path: string) => {
        const index = path.lastIndexOf("/");
        return index < 0 ? "" : path.slice(0, index);
      };
      const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const paths = await store.list();
        let plan: { path: string; embed: string };
        try {
          // A first plan names the folder; the taken names follow from it,
          // exactly as the vault layer lists the target folder.
          const probe = await core.planAttachment({
            name: request.name, size, limit,
            appJson, folder: explicitFolder, notePath: request.notePath, taken: [],
          });
          const folder = folderOf(probe.path);
          const taken = paths
            .filter((path) => folderOf(path) === folder)
            .map(nameOf);
          plan = await core.planAttachment({
            name: request.name, size, limit,
            appJson, folder: explicitFolder, notePath: request.notePath, taken,
          });
        } catch (error) {
          const code = (error as { code?: string })?.code;
          if (code === "invalid_attachment_name" || code === "too_large") {
            throw failed(code, (error as { message?: string }).message
              ?? "The file name must be one plain name: no path, no separators, not hidden.");
          }
          lastError = error;
          continue;
        }
        await keepLinks(plan.path);
        let copied = "";
        try {
          await clearLeftover(store, plan.path);
          if (objects && explicitFolder === "Attachments") {
            if (!store.withFolders) throw failed("object_unavailable", "This store cannot create a journaled File object.");
            const [wrapper, undated] = await core.notebook<[string, string]>({ op: "wrapper", path: plan.path, ...await fileTemplate(core, store) });
            const text = await sessions.fill(undated);
            // The object of a file that was deleted: it has the file back.
            const kept = await store.readBytes(wrapper);
            const again = kept !== null && isObjectOf(core, notebookDecoder.decode(kept), plan.path);
            if (!again) await keepLinks(wrapper);
            const made = again ? [] : [wrapper];
            if (long) { await store.createFile!(plan.path, long); copied = plan.path; }
            await store.withFolders(async (session) => {
              const files = await session.inventory();
              if (files.some(({ path }) => (long ? made : [plan.path, ...made]).some((target) => sameNameKey(target) === sameNameKey(path)))) {
                throw failed("exists", "The File object path is already taken.");
              }
              await session.commit({
                receipt: { id: `file-${crypto.randomUUID()}`, from: "", to: "" },
                changes: [
                  // A long one is there already: the journal would hold it whole.
                  ...(bytes ? [{ path: plan.path, before: null, after: bytes }] : []),
                  { path: wrapper, before: again ? kept : null, after: again ? kept : notebookEncoder.encode(text) },
                ],
              });
            });
          } else {
            if (long) await store.createFile!(plan.path, long);
            else await store.writeIf(plan.path, bytes!, null);
          }
        } catch (error) {
          // Its File object was not made: the copy goes too, and the next try makes both.
          if (copied) await store.remove(copied).catch(() => undefined);
          lastError = error;
          // No room for a long file: another try would copy it all again for nothing.
          if (long && (error as { name?: string })?.name === "QuotaExceededError") {
            throw failed("storage_full", "This browser has no room for the file.");
          }
          continue;
        }
        onWrite();
        return { path: plan.path, embed: plan.embed };
      }
      throw failed("storage_failed", `The browser could not save the file. ${describe(lastError)}`);
    },
    async readAttachment(path, options) {
      let bytes = await store.readBytes(path);
      if (bytes === null && !options?.localOnly && attachments.objectUrl) {
        // A file listed by the server but not fetched yet: showing it brings its bytes.
        const url = await attachments.objectUrl(path, "application/octet-stream");
        if (url) attachments.releaseUrl?.(url);
        bytes = await store.readBytes(path);
      }
      if (bytes === null) throw failed("not_found", "The file is gone.");
      if (bytes.length > MAX_ATTACHMENT_BYTES) {
        throw failed("too_large", `The file is ${bytes.length} bytes, more than the ${MAX_ATTACHMENT_BYTES}-byte limit.`);
      }
      // A copy: the caller may hand the bytes to a worker, which takes them away.
      return { bytes: new Uint8Array(bytes), revision: await sha256(bytes) };
    },
    // Only where versions are kept: a picked folder and a server's vault have none.
    ...(snapshots ? {
      async attachmentVersions(path: string) {
        const now = await store.readBytes(path);
        return (await snapshots.lineage(path, now ? await sha256(now) : "")).map((row) => ({
          revision: row.hash, time: row.time, device: "Local", size: row.size, kind: row.kind, deleted: row.deleted,
        }));
      },
      async readAttachmentVersion(path: string, revision: string) {
        const now = await store.readBytes(path);
        const row = (await snapshots.lineage(path, now ? await sha256(now) : "")).find(({ hash }) => hash === revision);
        if (!row) throw failed("version_not_found", "That version is not kept on this device.");
        return new Uint8Array(await snapshots.bytes(row));
      },
    } : {}),
    async replaceAttachment({ path, bytes, expectedRevision, ownCopy }) {
      if (!(await this.capabilities()).write) throw failed("read_only", "This vault is read-only.");
      refuseHidden(path);
      if (bytes.length > MAX_ATTACHMENT_BYTES) {
        throw failed("too_large", `The file is ${bytes.length} bytes, more than the ${MAX_ATTACHMENT_BYTES}-byte limit.`);
      }
      const kindOf = async (of: Uint8Array) => (await core.fileKind(path, of.subarray(0, 512))).kind;
      const kind = await kindOf(bytes);
      const refused = () => failed("not_replaceable", "Only a picture is replaced by a picture, and a PDF by a PDF.");
      if (kind !== "image" && kind !== "pdf") throw refused();
      const conflict = async () => {
        const now = await store.readBytes(path);
        // The core's own revision is only for notes: it takes no bytes that are not text.
        const revision = await sha256(now ?? new Uint8Array());
        // A note, or a file of the other kind, stays as it is even at the right revision.
        if (now !== null && await kindOf(now) !== kind) throw refused();
        return now !== null && revision === expectedRevision ? null : { kind: "conflict", current_revision: revision };
      };
      const before = await conflict();
      if (before) throw before;
      const at = Date.now();
      const time = new Date(at).toISOString();
      const now = await store.readBytes(path);
      if (now === null || await sha256(now) !== expectedRevision) throw await conflict() ?? failed("not_found", "The file is gone.");
      // A marked copy is written over also where that cannot be kept: its original is another file.
      if (ownCopy) await snapshots?.record(path, now, "edit", at, time, false).catch(() => undefined);
      else {
        // A gate, unlike the versions of notes: there is no other copy of the original.
        const notKept = (why: unknown) => failed("original_not_kept", `The file as it is could not be stored first. ${describe(why)}`);
        if (!snapshots) throw notKept("This vault keeps no versions here.");
        await snapshots.keep(path, now, await sha256(bytes), at, time).catch((error) => { throw notKept(error); });
      }
      try {
        await store.writeIf(path, bytes, expectedRevision, true);
      } catch (error) {
        throw await conflict() ?? error;
      }
      onWrite();
      return sha256(bytes);
    },
    async importFolder(chosen) {
      // The properties of a canvas, drawing or table are written after their
      // file, beside wherever it went; without it they are a hidden file.
      const given = new Set(chosen.map(([path]) => path));
      const goesAlong = (path: string) => given.has(companionOwner(path) ?? "");
      const files = chosen.filter(([path]) => !goesAlong(path));
      const written = new Map<string, string>();
      const taken = await store.list();
      const plan = await core.planFolderImport(taken, files.map(([path]) => path));
      const skipped = [...plan.skipped], refused = [...plan.skipped];
      const copied: string[] = [];
      // Looked at once: a folder may have thousands of files.
      const names = new Set(taken.filter((path) => !hidden(path)).map(linkName));
      /** Whether no link changes where it leads when `target` is made. */
      const placed = async (target: string) => {
        const name = linkName(target);
        if (names.has(name)) {
          try { await keepLinks(target); } catch { return false; }
        }
        names.add(name);
        return true;
      };
      let next = 0;
      for (const [source, bytes] of files) {
        // Once each: it stays in what the user is told.
        const left = refused.findIndex(([path]) => path === source);
        if (left >= 0) {
          refused.splice(left, 1);
          continue;
        }
        const target = plan.copied[next];
        next += 1;
        if (target === undefined) continue;
        if (bytes.length > MAX_IMPORT_BYTES) {
          skipped.push([source, "too_large"]);
          continue;
        }
        if (!await placed(target)) {
          skipped.push([source, "link_problems"]);
          continue;
        }
        try {
          await clearLeftover(store, target);
          await store.writeIf(target, bytes, null);
        } catch {
          // Taken between the listing and the write: retry once under the
          // next free name, as importAttachment does.
          const folder = target.includes("/") ? target.slice(0, target.lastIndexOf("/")) : "";
          const face = folder === "" ? "" : `${folder}/`;
          const nowTaken = (await store.list())
            .filter((path) => path.startsWith(face) && !path.slice(face.length).includes("/"))
            .map((path) => path.slice(face.length));
          const retry = `${face}${uniqueImportName(target.slice(face.length), nowTaken)}`;
          try {
            await keepLinks(retry);
            await clearLeftover(store, retry);
            await store.writeIf(retry, bytes, null);
            copied.push(retry);
            written.set(source, retry);
          } catch {
            skipped.push([source, "storage_failed"]);
          }
          continue;
        }
        copied.push(target);
        written.set(source, target);
      }
      for (const [source, bytes] of chosen.filter(([path]) => goesAlong(path))) {
        const target = companionPath(written.get(companionOwner(source)!) ?? "");
        if (!target) { skipped.push([source, "hidden"]); continue; }
        try { await store.writeIf(target, bytes, null); } catch { skipped.push([source, "storage_failed"]); }
      }
      onWrite();
      return { copied, skipped };
    },
    async askBase(base, ask, options) {
      let source: string | null = options?.source ?? null;
      if (source === null && base !== null) {
        try {
          const bytes = await store.readBytes(base);
          source = bytes === null ? null : new TextDecoder().decode(bytes);
        } catch (error) {
          throw failed("note_not_found", `The base ${base} could not be read: ${describe(error)}`);
        }
      }
      // `this` is the note the base is embedded in, else the base itself; dates are local wall-clock time.
      const path = options?.thisPath ?? base ?? undefined;
      try {
        return await bases.ask({ base: source, path, ask, now_ms: Date.now() - new Date().getTimezoneOffset() * 60_000 }, options?.changed ?? null, options?.signal);
      } catch (error) {
        const said = error as { code?: string; message?: string } | null;
        throw said?.code === "stopped" ? said : failed("invalid_base", said?.message ?? describe(error));
      }
    },
    basePage: (id, ask) => bases.page(id, ask),
    async createBaseFile({ path, view, source }) {
      if (!(await this.capabilities()).write) throw failed("read_only", "This vault is read-only.");
      if (!/\.base$/i.test(path) || path.split("/").some((part) => part === "" || part === "." || part === ".." || part.startsWith("."))) {
        throw failed("invalid_base_path", "A base file is a vault path ending in .base.");
      }
      if (await notebookKind(core, store) === "objects") path = await objectPlacement(core, path);
      await refuseTaken(path);
      let text = source;
      if (text === undefined) {
        // From the same notes the automatic view shows.
        try {
          text = await bases.source(view ?? 0);
        } catch (error) {
          throw failed("invalid_base", (error as { message?: string }).message ?? "This automatic view cannot be saved as a file.");
        }
      } else {
        // Text that is not a base is refused before anything is written.
        try {
          await core.checkBase(text, path);
        } catch (error) {
          throw failed("invalid_base", (error as { message?: string }).message ?? describe(error));
        }
      }
      const outcome = await writeBase(store, core, path, text, keepLinks);
      if (outcome.status === "failed") {
        throw failed("storage_failed", outcome.message ?? "The browser could not save the base file.");
      }
      if (outcome.status === "base_modified") {
        throw failed("exists", `${path} differs from the automatic view; it was left unchanged.`);
      }
      onWrite();
      const written = outcome.status === "created" ? outcome.revision : core.revision(new TextEncoder().encode(text));
      return { path, revision: written ?? core.revision(new TextEncoder().encode(text)) };
    },
  };
  Object.assign(host, {
    async resolveConflictExit(path: string, exit: ConflictExit, merged: string | null, taken: string[]) {
      const sync = pendingSync?.() ?? null;
      const records = sync ? await sync.pendingConflicts() : [];
      const record = records.find((item) => item.path === path);
      if (!record) return { ok: false, cleared: false, snapshotToken: "", siblingPath: null };
      return runConflictExit(host, record, exit, merged, draftVaultId ?? store.name, taken);
    },
  });
  return shapeHost(host);
}
