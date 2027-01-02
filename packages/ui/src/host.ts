// The note host connects the shared editor to its platform: Tauri commands on
// desktop and mobile, browser storage on the web.

import type { OwnSyncHost } from "./own-sync.ts";
import type { ShareHost } from "./share-host.ts";
import { t } from "./i18n.ts";
import { workerFailedMessage } from "./worker-failed.ts";

import type { FileKind, FolderPage } from "./tree.ts";
import type { ArtifactSelection, ArtifactSnapshot, ArtifactStateEdit } from "./artifact-types";
import type { HearthLayout, HearthSnapshot } from "./hearth-types";
import type { ExportReport, ExportRequest } from "./vault-export-model";
import type { ReminderHost } from "./reminders";
import type { BackupReportRow, BackupStatus, SafetySettings, SnapshotRetention } from "./safety-backup-model";
import type { StorageUse } from "./storage-use";
import type { Patch, Step, Unit } from "./units";
import type { ConflictExit } from "./conflict-exits";
import type { TagRenamePreview, TagRenameReceipt } from "./tag-actions";

export type { TagRenamePreview, TagRenameReceipt } from "./tag-actions";
export type { ConflictExit } from "./conflict-exits";

export type { FileKind, FolderEntry, FolderPage } from "./tree.ts";
export { folderPage, kindFromName } from "./tree.ts";

export type { Patch, Step, Unit, UnitKind } from "./units";

/** One block a host asks about: its exact byte range and content hash,
 * the way the editor already identifies a unit. A stale id is refused. */
export type BlockId = { start: number; end: number; hash: string };

/** What a block becomes. Heading levels are 1 to 6. */
export type BlockKindTarget =
  | { heading: number }
  | "paragraph"
  | "bulletList"
  | "numberedList"
  | "task"
  | "quote"
  | "codeFence";

/** A block-handle operation, planned by the shared core as `Step[]`. */
export type BlockPlan =
  | { op: "move"; units: BlockId[]; before: BlockId | null }
  | { op: "duplicate"; units: BlockId[] }
  | { op: "delete"; units: BlockId[] }
  | { op: "transform"; unit: BlockId; kind: BlockKindTarget };

/** A property value as the core reads it from YAML. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** The note's properties, typed and in source order; null properties: not a valid mapping. */
export type Properties = { present: boolean; properties: [string, Json][] | null; error: string | null };

/** Keys to set (to JSON values) and keys to remove. */
export type PropertyEdit = { set?: Record<string, Json>; remove?: string[] };

export type Snapshot = {
  path: string; source: string; revision: string; recovery_id?: string;
  /** After a move: the files in which a link to it could not be updated. */
  unlinked?: string[];
};

/** Renames a note within its folder: the new file name without its extension. */
export type RenameNoteRequest = { path: string; newTitle: string };

/** Deletes a note still at `expectedRevision` (the revision `readNote` returned). */
export type DeleteNoteRequest = { path: string; expectedRevision: string };

/** One inbound link a delete broke (or would break): its note, the link as written, its target's file part, and its byte range. */
export type BrokenLink = { path: string; link: string; target: string; start_byte: number; end_byte: number };

/** What a delete reports: the inbound links it broke, and where the
 * file waits in the trash (older hosts omit it). */
export type DeleteNoteResult = { brokenLinks: BrokenLink[]; trashPath?: string };

/** One file waiting in the trash: its name, where it came from, when. */
export type TrashEntry = {
  trashPath: string;
  originalPath: string;
  originalFolder: string;
  name: string;
  deletedAtMs: number;
  revision: string;
  /** A capture still named by its time: what it is called. */
  title?: string;
};

/** What a restore reports: where the file landed, and whether the
 * original path was taken (so it landed at a numbered name). */
/** What became of one of many files. One that is `unconfirmed` was changed and
 * can be undone, but its folder could not be synced to the disk. */
export type Answer<T> = { done: T; unconfirmed?: boolean } | { problem: unknown };
/** The properties to change in one of many notes. */
export type PropertyChange = { path: string; edit: PropertyEdit };
/** A note as a change left it, and the patch that takes the change back. */
export type ChangedNote = { path: string; revision: string; patch: Patch };
export type RestoreResult = { path: string; originalPath: string; taken: boolean };

/** Applies every patch or none, against the revision the editor read. */
export type EditRequest = {
  path: string;
  revision: string;
  patches: Patch[];
  /**
   * An editor's own save while someone types. Only of these the version
   * history skips those of one writing session; what any other edit replaces
   * (a restore, an agent's edit) is always a version.
   */
  typing?: boolean;
};

/**
 * One unsaved editor draft, kept outside the vault by the host
 * (WEX-01/WEX-02): the full note text plus the base it was typed against,
 * so a reopened note can restore it or merge it after a crash or reload.
 */
export type NoteDraft = {
  path: string;
  /** The revision the draft was typed against. */
  baseRevision: string;
  /** The base note's full text, for a three-way merge after the note moved. */
  baseText: string;
  /** The full note text held by the editor when the draft was written. */
  text: string;
  /** When the draft was written, ms since the epoch. */
  time: number;
  /** Source-view replacement, stored under `sourceDraftKey` (see draft-store.ts). */
  source?: {
    start: number;
    end: number;
    replacement: string;
    baseRevision: string;
  };
};

export type Capabilities = {
  write: boolean; batch: boolean; recover: boolean; search: boolean;
  /** Writes only the text of files that are there: nothing is made, moved or deleted. */
  textOnly?: boolean;
};

/** How much of the vault something has read, in files or notes. */
export type Reading = { done: number; total: number };

/**
 * One note a search found, and why. `excerpt` is the passage that matched in
 * reading form, `marks` the parts of it that match as UTF-16 ranges, and
 * `start_byte` where its line begins in the saved note; a note found by its
 * `name` has no passage.
 */
export type SearchHit = {
  path: string;
  title: string;
  excerpt: string;
  by: "words" | "meaning";
  place: "name" | "heading" | "property" | "text";
  marks: [number, number][];
  start_byte: number;
  headings: string[];
  /** Further lines of the note that match. */
  more: number;
  note_type: string | null;
  /** The day it last changed. */
  updated: string | null;
};
export type SearchPage = {
  hits: SearchHit[];
  /** Notes on all pages. */
  total: number;
  next_cursor?: string | null;
  /** No note holds every word; these hold some of them. */
  partial: boolean;
  /** Not every note is read yet, or some changed: asked again soon, the search finds more. */
  reading?: Reading | null;
};

/** One value a search filter can take, and how many notes have it. */
export type SearchChoice = { name: string; notes: number };
export type SearchChoices = { types: SearchChoice[]; tags: SearchChoice[]; folders: SearchChoice[] };

/** The model behind search by meaning, as this device has it. */
export type SearchModelStatus = {
  /** `off`: this device cannot use one. `missing`: it can be downloaded. */
  state: "off" | "missing" | "downloading" | "opening" | "ready";
  /** Size of the download, and how much of it is here. */
  bytes: number;
  done: number;
  /** The server it comes from. */
  from: string;
  /** How many notes of this vault it has read. */
  read: Reading | null;
  /** Why the last download did not finish. */
  error: "network" | "wrong_file" | "disk" | null;
};

/** What search keeps of the notes on this device, so that a start need not read them all again. */
export type SearchIndex = {
  /** Its size, and how far reading the notes is (null: all are read); null when nothing is kept. */
  status(): Promise<{ bytes: number; reading: Reading | null } | null>;
  /** Deletes it and reads every note again, in the background. */
  rebuild(): Promise<void>;
};

/**
 * Search by meaning on this device. Notes and questions never leave it; the
 * only thing fetched is the model, once, after the user asked for it.
 */
export type SearchModel = {
  status(): Promise<SearchModelStatus>;
  /** Starts the download and returns; `status` says how far it is. */
  download(): Promise<void>;
  cancel(): Promise<void>;
  /** Deletes the model and everything computed with it. */
  remove(): Promise<void>;
  /** Notes near the query in meaning, without those its words find unless `alone`; null without a model. */
  find(query: string, criteria: SearchCriteria | null, alone: boolean): Promise<{ hits: SearchHit[]; read: Reading } | null>;
};

export type VaultTag = { name: string; segment: string; direct_notes: number; total_notes: number; children: VaultTag[] };
export type VaultTags = { tags: VaultTag[]; tagged_notes: number };

/** Full search criteria, the same on desktop, web, server and MCP. */
export type SearchCriteria = {
  folder?: string | null;
  tags?: string[];
  tagMatch?: "descendants" | "exact";
  noteType?: string | null;
  properties?: { key: string; value: string }[];
  updatedFrom?: string | null;
  updatedTo?: string | null;
  createdFrom?: string | null;
  createdTo?: string | null;
};

/** A daily note: its vault path, and whether this call created it. */
export type DailyNote = { path: string; created: boolean };
/** One daily note of a page: the day it stands for and its vault path. */
export type DailyNoteEntry = { date: string; path: string };
/** Daily notes, newest first; `next` continues after the last note. */
export type DailyNotePage = { notes: DailyNoteEntry[]; next?: string };

/** One declared property of an object type: text, number, date, checkbox, list, or a link to another type. */
export type ObjectProperty = {
  key: string;
  kind: "text" | "number" | "date" | "checkbox" | "list" | "link";
  /** The type a `link` property points at; without one, any note. */
  target?: string;
  /** The type says this kind itself: elsewhere in the vault the key is something else. */
  own?: boolean;
  /** A `link` property that holds several links; a note keeps them as a list. */
  many?: boolean;
  /** The value a property takes when the caller and the template set none. */
  default?: Json;
  /** The options a text property offers. */
  choices?: string[];
  /** The highest rating a number property shows as stars. */
  stars?: number;
  /** `created` or `updated`, when the app writes it. */
  auto?: boolean;
};

/** The base view a type's `.base` file starts with. */
export type ObjectBaseView = {
  kind: "table" | "list" | "cards" | "board" | "calendar" | "timeline" | "pinboard" | "gallery";
  name?: string;
  columns: string[];
  sort: { property: string; descending: boolean }[];
};

/** One object type from `.frostflake/types.json`. */
export type ObjectType = {
  name: string;
  /** The plural/folder word ("Books"); derived by the core when absent. */
  plural?: string;
  icon: string;
  /** The colour of the icon; the app picks one when it is left out. */
  color?: string;
  /** The vault folder the type's notes go in (a pattern with variables). */
  folder: string;
  /** The file name pattern, rendered and made safe on every platform. */
  file_name: string;
  /** The vault-relative template note (its path is derived, not asked). */
  template: string;
  /** Further templates a new object can start from: vault paths. */
  templates?: string[];
  /** The one of `templates` new objects start from; absent when that is the type's own. */
  default_template?: string;
  /** The definition template's vault path, as the host reports it. */
  template_path?: string;
  /** The definition template's revision, for revision-checked updates. */
  template_revision?: string;
  /** The vault-relative `.base` view the type writes. */
  base: string;
  properties: ObjectProperty[];
  view: ObjectBaseView;
};

/** `.frostflake/types.json` as stored: its text and revision, or nulls when missing. */
export type ObjectTypesFile = { source: string | null; revision: string | null };

/** The vault's object types; `types` is empty when the vault declares none. */
export type ObjectTypes = { version: number; types: ObjectType[] };

/**
 * What happened to the type's base when an object was created: written,
 * already identical, left alone because the user edited it (`base_modified`),
 * or failed with a message (the object itself was still created).
 */
export type ObjectBaseStatus = "created" | "unchanged" | "base_modified" | "failed";
export type ObjectBase = { status: ObjectBaseStatus; path: string; revision?: string; message?: string };

/** A created object: its vault path, its revision, and what happened to the type's base. */
export type ObjectReceipt = {
  path: string; revision: string; base: ObjectBase;
  /** Where the template says to start writing, when it says so. */
  cursor_byte?: number | null;
};

/** What `createObject` asks for: the type, the title, and declared property values as text. */
export type CreateObjectRequest = { type: string; title: string; properties?: Record<string, string>; template?: string };

/** A type creation through the shared core. */
export type CreateObjectTypeRequest = {
  /** The dates the app keeps for its objects; both when left out. */
  dates?: string[];
  name: string;
  plural?: string;
  icon?: string;
  color?: string;
  folder?: string;
  template?: string;
  base?: string;
  properties?: ObjectProperty[];
  body?: string;
  /** How its files are named; the title when left out. */
  file_name?: string;
  view?: ObjectBaseView;
  dry_run?: boolean;
};

/** A type update through the shared core. */
export type UpdateObjectTypeRequest = {
  type: string;
  folder?: string;
  file_name?: string;
  template?: string;
  base?: string;
  view?: ObjectBaseView;
  body?: string;
  name?: string;
  plural?: string;
  icon?: string;
  /** Null: the app picks it again. */
  color?: string | null;
  properties?: ObjectProperty[];
  expected_revision: string;
  dry_run?: boolean;
};

/** A type rename through the shared core. */
export type RenameObjectTypeRequest = {
  type: string;
  new_name: string;
  expected_revision: string;
  batch_id?: string;
  dry_run?: boolean;
};

/** A type removal through the shared core. */
export type RemoveObjectTypeRequest = {
  type: string;
  expected_revision: string;
  dry_run?: boolean;
};

/** Turning a detected candidate into a type. */
export type AdoptCandidateRequest = { name: string; folder: string; dry_run?: boolean };

/** What a type operation reports. */
export type TypeReceipt = {
  name: string;
  template_path: string;
  template: string;
  base: string;
  notes_updated: number;
  notes_skipped: string[];
  warnings: string[];
};

/** What a rename preview reports. */
export type RenamePreview = {
  from: string;
  to: string;
  note_count: number;
  notes: string[];
  base_path: string;
};

/** The vault-wide property types and the registry revision. */
export type PropertyTypesResult = { types: Record<string, string>; revision: string | null };

/** Setting one vault-wide property type. */
export type SetPropertyTypeRequest = {
  property: string;
  kind?: string | null;
  expected_revision?: string | null;
  dry_run?: boolean;
};

/** What setting a property type reports (mismatched notes are named, untouched). */
export type SetPropertyTypeResult = {
  property: string;
  kind: string | null;
  revision?: string;
  mismatches: string[];
  dry_run?: boolean;
};

/** What `createNote` asks for: the title, an optional vault folder ("" or absent: the type's folder), an optional body, and an optional template note to render. */
export type CreateNoteRequest = { title: string; folder?: string; body?: string; templatePath?: string };

/** A created plain note: its vault path, revision, and the `{{cursor}}` byte offset when its template wrote one. */
export type NoteReceipt = { path: string; revision?: string; cursor_byte?: number };

/** One template note of the vault's templates folder. */
export type TemplateEntry = { path: string; name: string };

/** The vault's templates: the detected folder (null when none is configured) and its notes. */
export type TemplateList = { templates_folder: string | null; templates: TemplateEntry[] };

/** What inserting a template into the open note writes, at the caret/selection. */
export type InsertTemplateRequest = {
  path: string;
  revision: string;
  /** UTF-8 byte offset in the note where the template body lands. */
  atByte: number;
  /** Bytes to replace from `atByte` (the current selection, usually 0). */
  replaceLen?: number;
  templatePath: string;
};

/** What an insert reports: the new revision and the final caret byte. */
export type InsertTemplateReceipt = { path: string; revision: string; cursor_byte: number };

/** What `captureNote` asks for: the capture's folder, title, body, source, and tags. */
export type CaptureNoteRequest = { folder?: string; title: string; body: string; source: string; tags?: string[] };

/** What one processed capture came back as: where it is now, and whether it is processed. */
export type ProcessedReceipt = {
  path: string; revision: string; processed: boolean;
  /** Where it waits when it went to the Trash. */
  trash_path?: string;
};

/** One thing a note can have, in the user's own rules: a place, a property (any value without one), or a tag. */
export type RuleCondition = { folder: string } | { property: string; value?: string } | { tag: string };
/** `new`: with `any`, the condition that new notes get. */
export type VaultRule = { match: "all" | "any"; conditions: RuleCondition[]; new?: number };
/** What finishing a capture does: where it goes, and a property it gets. */
export type InboxDone = { to: "stay" | "trash" | "folder"; folder?: string; set?: { property: string; value: string } };
export type InboxRules = { rule?: VaultRule; done?: InboxDone };
export type DailyRule = { rule: VaultRule; format: string };
/** The vault's `.frostflake/rules.json`. What is missing works as in a vault without rules. */
export type VaultRules = { version: 1; inbox?: InboxRules; daily?: DailyRule };
/** The part of the rules one settings page saves; `daily: null` takes the rule away. */
export type RuleChange = { inbox: InboxRules } | { daily: DailyRule | null };
/** What a rule finds: notes, those that match but are finished, those that match but name no day, and the next daily note's path. */
export type RulePreview = { count: number; finished: number; undated: number; paths: string[]; next: string | null };

/** One capture of the Inbox listing, as `listInbox` returns it. */
export type InboxEntry = { path: string; source: string; created: string; preview: string; /** Its `title` property, else its file name. */ title?: string };

/** Edits a move of a note needs in the notes that link to it, and the links that cannot follow (`path` is empty where this app may not look). */
export type LinkEdits = { edits: { path: string; start_byte: number; end_byte: number; inserted: string }[]; problems?: { path: string }[]; unwritten?: { path: string }[] };

/** The captures grouped by source, newest first, as `listInbox` returns them. */
export type InboxGroup = { source: string; notes: InboxEntry[] };

/** What `importAttachment` asks for: the file's exact bytes (a Blob is copied piece by piece, for one too long for memory) and plain name, an optional explicit vault folder (an explorer drop target), and the note the file goes into when imported inside one. */
export type ImportAttachmentRequest = { bytes: Uint8Array | Blob; name: string; folder?: string; notePath?: string };

/** A whole file's bytes, and the revision (their hash) a replacement of it must name. */
export type AttachmentBytes = { bytes: Uint8Array<ArrayBuffer>; revision: string };
/**
 * A picture or PDF written over the file its bytes were made from. The file as
 * it was is stored first; `{kind: "failed", code: "original_not_kept"}` when it
 * cannot be, and nothing is written.
 */
export type ReplaceAttachmentRequest = {
  path: string; bytes: Uint8Array; expectedRevision: string;
  /** A marked copy, whose original is another file: it may be written over where no versions are kept. */
  ownCopy?: boolean;
};

/** An imported attachment: its vault path and the text a note inserts for it. */
export type ImportedAttachment = { path: string; embed: string };

/** A recording that is on this device and not in the vault yet: its app or tab ended before it was saved. */
export type LeftRecording = { id: string; /** When it began, in milliseconds. */ started: number; /** The note it was made in. */ note: string | null };

/** The app's own microphone, where the web view has none that works (Linux). It writes to the disk itself. */
export type DeviceRecording = {
  id: string;
  /** How loud it is now, 0 to 1. Rejects with a `CommandError` once the microphone or the disk is gone. */
  level(): Promise<number>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  /** Ends it; the file on the disk is whole then. */
  stop(): Promise<void>;
};

/**
 * Where a recording is written while it goes on: a private place of the app,
 * outside the vault. What `add` has resolved for survives the app's end.
 */
export interface RecordingStore {
  /** False where nothing may stay on the device: a recording is in memory until it is saved. */
  lasting: boolean;
  /** `microphone_missing`, `microphone_refused`, or `microphone_failed` when it cannot start. */
  record?(request: { started: number; note: string | null }): Promise<DeviceRecording>;
  begin(request: { started: number; note: string | null; extension: "ogg" | "m4a" }): Promise<string>;
  /** `recording_long` for the piece with which the vault would not take the file any more: what came before can be saved. */
  add(id: string, piece: Uint8Array): Promise<void>;
  /** Brings it into the vault, where attachments go, and only then lets go of it here. `name` has no extension. */
  keep(id: string, request: { name: string; notePath?: string }): Promise<ImportedAttachment>;
  drop(id: string): Promise<void>;
  /** What an earlier run of the app left for this vault, oldest first. Ends whatever this window still records. */
  left(): Promise<LeftRecording[]>;
}

/** Daily-notes settings: the folder, a moment-style path format (YYYY, MM, DD,
 * ddd, dddd, MMM, MMMM), a template note path, and carry-over of unfinished
 * tasks.
 */
export type DailySettings = { folder: string; format: string; template: string | null; carryOver: boolean };

/** Errors are thrown with the same shape on every host. */
export type CommandError =
  | { kind: "conflict"; current_revision: string }
  | { kind: "recovery_required"; recovery_id: string }
  | { kind: "failed"; code: string; message: string }
  | { kind: "worker_failed"; code: "worker_failed"; step?: string; message: string };

/**
 * What a vault already uses, exactly as `pkm_core::conventions::Conventions`
 * serialises it: snake_case fields, `null` for missing Rust `Option`s. Used by
 * the setup UI to propose conventions for a vault the app did not create.
 */
export type Conventions = {
  daily: DetectedDaily | null;
  templates_folder: string | null;
  tasks: DetectedTaskCounts;
  object_candidates: DetectedObjectCandidate[];
  bases: string[];
  read_files: string[];
  skipped_files: DetectedSkippedFile[];
};

export type DetectedDaily = {
  folder: string;
  date_format: string;
  template: string | null;
  confidence: "configured" | "inferred";
  matched_notes: number;
  sampled_notes: number;
  match_share: number;
};

export type DetectedTaskCounts = {
  checkboxes: number;
  tasks_plugin: number;
  dataview: number;
  plain: number;
};

export type DetectedPropertyHint = {
  name: string;
  kind: "text" | "number" | "date" | "checkbox" | "list";
  notes: number;
};

export type DetectedObjectCandidate = {
  name: string;
  folder: string;
  common_properties: DetectedPropertyHint[];
  template: string | null;
  note_count: number;
};

export type DetectedSkippedFile = { path: string; reason: string };

/** How a base view is drawn. */
export type BaseLayout = "table" | "cards" | "list" | "gallery" | "board" | "calendar" | "timeline";
/** A filter: an expression, or a group of filters. */
export type BaseFilter = string | { and: BaseFilter[] } | { or: BaseFilter[] } | { not: BaseFilter[] };
/** A property the base's notes have, with what most of them hold. */
export type BaseProperty = {
  id: string;
  name: string;
  kind: "text" | "number" | "checkbox" | "date" | "datetime" | "list" | "tags" | "link";
  count: number;
  distinct: number;
  /** The values used, most used first (text, link, list and tag kinds). */
  values: string[];
};
/** The settings of the evaluated view, as the file has them. */
export type BaseDefinition = {
  baseFilters: BaseFilter | null;
  filters: BaseFilter | null;
  /** `[column id, ascending]` */
  sort: [string, boolean][];
  limit: number | null;
  groupBy: string | null;
  groupAscending: boolean;
  /** The groups shown, in order; null shows all of them. */
  groupOrder: Json[] | null;
  dateField: string | null;
  endField: string | null;
  coverImage: string | null;
  imageFit: string | null;
  columnSize: Record<string, number>;
  formulas: Record<string, string>;
  customSummaries: string[];
};

/** `fields`: the dates and image the layout uses and no column shows, by column id. */
export type BaseRow = { path: string; cells: Json[]; fields?: Record<string, Json> };
/** A group: how many rows it has, and those that were asked for, from its first. */
export type BaseGroup = { key: Json; count: number; rows: BaseRow[] };
export type BaseSpan = { from: number; count: number };
export type BaseWindow = { group: number; from: number; count: number };

/** Which paths are asked for; everything that is said must hold. Case and accents make no difference in `words` and `names`. */
export type PathAsk = {
  /** Each of these words is somewhere in the path. */
  words?: string;
  /** The file has one of these names or lies at one of these paths, with or without its ending. */
  names?: string[];
  endings?: string[];
  without?: string[];
  /** Below this folder, or with `direct` right in it. */
  folder?: string;
  direct?: boolean;
  outside?: string;
  /** Only notes still named by the time they were captured. */
  captured?: boolean;
  /** Asks for the folders of these files, and the ones above them. */
  folders?: boolean;
  /** All other files too; where the host has no `findPaths` only what `listPaths` gives. */
  every?: boolean;
  /** When there are more than `limit`: some from all over the vault, others for another number, not the first. */
  spread?: number;
  /** 2,000 when it is not said, 50,000 at most. */
  limit?: number;
};
/** The first paths in order, and how many there are in all. */
export type PathsFound = { paths: string[]; total: number };

/** What a window asks of a view; the core counts, sorts and searches, and gives the rows that are drawn. */
export type BaseAsk = {
  view?: number;
  /** Only what the base says of itself, or how many notes match besides: no rows. */
  only?: "views" | "count";
  /** Rows with this in their path or in a cell. */
  search?: string;
  /** How many rows to give: the first ones, over all groups. */
  rows?: number;
  /** The first rows of each group, for a board. */
  each?: number;
  /** How many groups to give; the usual number when left out. */
  groups?: number;
  /** More rows: those that were on the screen before it was asked again. */
  windows?: BaseWindow[];
  /** The properties of the notes the base covers. */
  properties?: boolean;
};

export type BaseOptions = {
  /** Evaluated in place of the file's text; nothing is written. */
  source?: string;
  /** The note the base is embedded in. */
  thisPath?: string;
  /** The files that changed since the last question, when the caller knows them all: no other is looked at in a large vault. */
  changed?: string[];
  /** Nobody waits for the answer any more. */
  signal?: AbortSignal;
};

/** More of an answer; only what is named is given. The core has a limit for each: ask on from where it stopped. */
export type BasePageAsk = {
  windows?: BaseWindow[];
  /** Rows by their place in the whole view, over its groups. */
  rows?: BaseSpan;
  groups?: BaseSpan;
  /** The rows of these days, at most `each` of one. */
  days?: { from: string; to: string; each: number };
  /** The rows with a date and those without, for a timeline. */
  dated?: BaseSpan;
  undated?: BaseSpan;
  /** The paths of all rows, for what is done to every one. */
  paths?: BaseSpan;
  /** The row of this file. */
  row?: string;
  /** The folders the rows are in, and those above them. */
  folders?: boolean;
  /** How many rows have each column filled in, and how often each value is used. */
  uses?: boolean;
};
export type BasePage = {
  windows?: (BaseWindow & { rows: BaseRow[] })[];
  rows?: { group: number; from: number; key: Json; rows: BaseRow[] }[];
  groups?: BaseGroup[];
  days?: { day: string; count: number; rows: BaseRow[] }[];
  dated?: BaseRow[];
  undated?: BaseRow[];
  paths?: string[];
  row?: { group: number; at: number; row: BaseRow };
  folders?: string[];
  uses?: { column: string; filled: number; values: [string, number][] }[];
};

/** A base's evaluated view, from the shared core (the same as MCP's `query_base`), with the rows that were asked for. */
export type BaseResult = {
  /** Names this answer in `basePage`; null when no rows were asked for. */
  id: string | null;
  views: { name: string; type: string; layout: BaseLayout }[];
  /** The current view's `groupBy` property (column id), or null when ungrouped. */
  groupBy?: string | null;
  view: number;
  columns: { id: string; name: string }[];
  /** The first groups; `groupCount` is how many there are. */
  groups: BaseGroup[];
  groupCount: number;
  windows?: (BaseWindow & { rows: BaseRow[] })[];
  /** A column's summary over the rows shown. */
  summaries: { column: string; name: string; value: Json }[];
  /** Notes that match, before the view's own limit. */
  total: number;
  /** Rows in the view: within its limit, and with what was searched for. */
  /** A note that stands in several groups counts in each. */
  shown: number;
  /** The notes and files among those rows, each counted once. */
  notes: number;
  /** Another one when other rows are shown or in another order. */
  order: string;
  /** Files may have changed since these rows were read: ask again without `changed`. */
  old: boolean;
  /** What each formula column gives. */
  kinds: Record<string, BaseProperty["kind"]>;
  /** No row is another file than a note. */
  notesOnly: boolean;
  /** For a view with dates: how many rows have one, the first and last day, and the day to open on. */
  dates?: { dated: number; undated: number; first: string | null; last: string | null; nearest: string | null };
  /** Parts of the base that are not supported yet, in words. */
  unsupported: string[];
  definition: BaseDefinition;
  /** The properties of the notes the base covers, most used first. */
  properties: BaseProperty[];
};

/** What a structural table edit does; rows count as planTableCellEdit (row 0 is the header for set_cell, body rows from 1 for the row operations). */
export type TableEdit =
  | { op: "set_cell"; row: number; column: number; value: string }
  | { op: "insert_row"; row: number; values?: string[] }
  | { op: "delete_row"; row: number }
  | { op: "move_row"; from: number; to: number }
  | { op: "insert_column"; column: number; header?: string; values?: string[] }
  | { op: "delete_column"; column: number }
  | { op: "move_column"; from: number; to: number }
  | { op: "sort"; column: number; direction?: "ascending" | "descending"; keep_last?: number }
  | { op: "fill_down"; column: number; from_row: number; to_row: number }
  | { op: "duplicate_row"; row: number }
  | { op: "duplicate_column"; column: number }
  | { op: "set_alignment"; column: number; alignment: "left" | "center" | "right" | "none" };

/** A sheet (CSV file) as a grid of text cells, or why it cannot be shown. */
export type SheetGrid = { delimiter: string; rows: string[][] } | { error: string };
/** Computed display values for a sheet's cells; `null` for a plain cell. */
/** A cell as an XLSX file has it: a number, a truth value, an error or a text; its number format and its formula without `=`. */
export type FileCell = { t?: "n" | "b" | "e" | "s"; v?: string | number | boolean; z?: string; f?: string };
export type FileSheet = { name: string; cells: FileCell[][] };
/** What does not survive in a cell; the names are the core's (`sheet_exchange.rs`). */
export type SheetLoss = "formula_text" | "long_number" | "column_names" | "lookup" | "separators" | "joined" | "formula_value" | "look" | "text_number" | "text_formula";
export type SheetIssue = { kind: SheetLoss; sheet: number; cell: string };
export type SheetExchangeRequest = { op: "export"; sheets: WorkbookFormulaSheet[] } | { op: "import"; sheets: FileSheet[] };
export type SheetExchangeAnswer = { sheets: (FileSheet & { rows: string[][] })[]; issues: SheetIssue[] };
export type WorkbookFormulaSheet = { name: string; rows: string[][]; formulas: boolean };
export type WorkbookFormulas = { values: (string | null)[][][] };
export type SheetFormulas = { values: (string | null)[][] } | { error: string };
/** Cells dragged `rows` down and `columns` to the right; the first row and column are 0. */
export type DraggedCells = { top: number; left: number; bottom: number; right: number; rows: number; columns: number };
/** The patch of an edit in a CSV file, and what the files beside it need so that their formulas follow the cells that moved. */
export type CsvEditPatch = Patch & { files?: (Patch & { name: string })[] };
/** The CSV files in the folder of the CSV file `name`; `source` is null for one that could not be read. */
export type CsvBeside = { name: string; files: { name: string; source: string | null }[] };
/** One edit of a CSV/TSV block in a note, or of a CSV file. References in formulas follow the cells it moves. */
export type CsvBlockEdit =
  | { op: "set_cell"; row: number; column: number; value: string }
  | { op: "insert_row"; row: number; values: string[] }
  | { op: "delete_row"; row: number }
  /** `moved`: the cells were dragged from there; formulas of other tables that read them follow. */
  | { op: "set_cells"; cells: { row: number; column: number; value: string }[]; moved?: DraggedCells }
  | { op: "insert_column"; column: number; header?: string; values?: string[] }
  | { op: "delete_column"; column: number }
  | { op: "move_row"; from: number; to: number }
  | { op: "move_column"; from: number; to: number }
  /** By what the column shows; `keep_last` rows at the end stay, such as a total. */
  | { op: "sort"; column: number; descending?: boolean; keep_last?: number }
  /** The old index of each row in its new place; row 0 stays. */
  | { op: "sort_rows"; order: number[] };
/** A CSV/TSV fence: its grid, display values and byte range in the note. */
export type CsvBlockData = {
  start_byte: number; end_byte: number; info: string; delimiter: string;
  grid: SheetGrid; values: (string | null)[][];
};
/**
 * One edit of a saved base; omitted fields are left alone, and `null`
 * removes the key. Everything the edit does not name keeps its bytes.
 */
export type BaseViewEdit = {
  view: number;
  /** What happens to the view itself, before its fields are set. */
  op?: "add" | "duplicate" | "delete" | "move";
  /** The target position of a move. */
  to?: number;
  kind?: BaseLayout;
  name?: string;
  filters?: BaseFilter | null;
  order?: string[];
  groupBy?: { property: string; ascending: boolean } | null;
  groupOrder?: Json[] | null;
  sort?: [string, boolean][];
  limit?: number | null;
  dateField?: string | null;
  endField?: string | null;
  coverImage?: string | null;
  imageFit?: string | null;
  /** Summary name by column id. */
  summaries?: Record<string, string | null>;
  columnSize?: Record<string, number | null>;
  /** Filters every view of the base shares. */
  baseFilters?: BaseFilter | null;
  formulas?: Record<string, string | null>;
  displayNames?: Record<string, string | null>;
};

/** One similar-note pair from the shared core: `a` before `b` by path,
 * `score` in 0.30..=1.00 (TF-IDF cosine over the indexed text). */
export type SimilarPair = { a: string; b: string; score: number };

/** The note graph from explicit links, from the shared core. One edge per
 * link, so a note pair linked twice appears twice. */
export type GraphData = {
  nodes: { id: string; name: string; ghost: boolean; tags: string[]; degree: number }[];
  edges: { source: number; target: number; context: BacklinkContext }[];
  /** Nodes before the limit. */
  total: number;
};

/** One link from a note to a vault file, from the shared core. */
export type FileBacklink = {
  /** The note that links here. */
  path: string;
  kind: "wikilink" | "embed" | "markdown";
  /** `![[…]]` or `![…](…)`: the file is shown inside the note. */
  embed: boolean;
  start_byte: number;
  end_byte: number;
  context: BacklinkContext;
};
/** The links to one file, sorted by note path and position; `total` counts links before the limit. */
export type FileBacklinks = { links: FileBacklink[]; total: number };
/** A file's size and, when known, modification time (ms since the epoch). */
export type FileInfo = { size: number; modified?: number | null };

/** The block around a link, trimmed for display (item #11). */
export type BacklinkContext = {
  /** The block text around the link (about 280 chars max, `…` where cut). */
  context: string;
  /** Where the link sits inside `context`: UTF-16 code units and bytes. */
  highlight: { utf16_start: number; utf16_end: number; byte_start: number; byte_end: number };
  /** The block's byte range in the source note. */
  block_start_byte: number;
  block_end_byte: number;
};

/**
 * A range-scoped syntax tree export: versioned JSON, or why it was refused.
 * `superseded` means a newer request replaced this one before it ran.
 */
export type SyntaxResult =
  | { ok: true; json: string }
  | { ok: false; error: "too_large" | "invalid_range" | "superseded" | "failed" };

/** One pinned note as hosts report it: its vault path, and whether the note is gone. */
export type PinnedEntry = { path: string; missing: boolean };

/** A URL the webview can load (a blob: URL) and its release; release is idempotent. */
export type AttachmentUrl = { url: string; release: () => void };

/** A task's status; custom statuses of other vaults arrive as other strings. */
export type TaskStatus = "open" | "in_progress" | "done" | "cancelled" | string;
export type TaskPriority = "highest" | "high" | "medium" | "low" | "lowest";

/** A checkbox task found in a note by the shared core (see docs/ui-spec.md, "Tasks contract"). */
export type VaultTask = {
  /** The note and its revision when read. */
  path: string; revision: string;
  line: number; start_byte: number; end_byte: number;
  status: TaskStatus;
  /** Display text: fields, the filter tag, and the checkbox removed. An object's text is its note's name. */
  text: string;
  /** The words of `text` as a reader sees them, when it holds Markdown. */
  title?: string;
  /** Normalized, the global filter excluded. */
  tags: string[];
  /** YYYY-MM-DD. */
  due?: string; scheduled?: string; start?: string;
  /** HH:MM on the day of those dates. */
  time?: string;
  created?: string; completion?: string; cancelled?: string;
  priority?: TaskPriority;
  repeat?: string;
  /** Its name for tasks that wait for it, and the ids it waits for. */
  id?: string; depends_on?: string[];
  /** `keep` or `delete`: what happens to the line when it is done. */
  on_completion?: string;
  /** Date fields whose written value is not a real date, by name. */
  invalid_dates?: string[];
  indent?: number;
  /** The note itself is the task (an object of type Task); the byte range is empty. */
  object?: boolean;
  /** Another task of the note says exactly the same; only its place in this revision tells them apart. */
  twin?: boolean;
  /** The text indented under the line, without its indentation; how an object's note starts. */
  detail?: string;
  /** Where that text ends in the note. */
  detail_end?: number;
  /** The nearest heading above it. */
  heading?: string;
};

/** Where a task stands in its note, for the core's planners. */
export type TaskPlace = { start_byte: number; end_byte: number; object?: boolean };

/** A field of a task, by the name it has in the note. */
export type TaskFieldName = "due" | "scheduled" | "start" | "time" | "created" | "completion" | "cancelled"
  | "priority" | "repeat" | "id" | "dependsOn" | "onCompletion";

/** Values by field; null removes the field. */
export type TaskFields = Partial<Record<TaskFieldName, string | null>>;

/** A status besides the four every vault has, from the vault's task settings. */
export type CustomTaskStatus = { symbol: string; name: string; type: string; next?: string };

/** The vault's task settings (`.frostflake/tasks.json`, or the defaults). */
export type VaultTaskSettings = {
  /** The tag that makes a checkbox a task. Never shown. */
  filter: string;
  statuses: CustomTaskStatus[];
  presets: Record<string, string>;
  globalQuery: string;
};

/** What quickly typed words say. */
export type QuickTask = { text: string; fields: TaskFields; tags: string[] };

/** What a new task has besides its words. Dates may be words (`tomorrow`). */
export type NewTaskDetails = {
  fields?: TaskFields; tags?: string[]; status?: string;
  /** More text, kept under the task: indented below its line, or in the note of a task that has one. */
  under?: string;
};

/** What turning a task into an object wrote: the object, and the note that now links to it. */
export type ConvertedTask = {
  path: string; revision: string;
  note: string; note_revision: string;
  /** The link's place in the note. */
  start_byte: number; end_byte: number;
};

/** `globalFilter: null` lists every checkbox. */
export type TaskFilter = { globalFilter: string | null };

/** Which tasks a view needs; every part that is there must fit. */
export type TaskAsk = {
  global_filter: string | null;
  /** Only of these notes. */
  paths?: string[];
  /** In this folder or below it. */
  folder?: string;
  /** In the task or its note's name. */
  words?: string;
  tag?: string;
  /** `none` for tasks without one. */
  priority?: string;
  /** Inclusive; a task without a due date is outside. */
  due_from?: string; due_to?: string;
  columns?: ("todo" | "in_progress" | "done" | "cancelled")[];
  /** YYYY-MM-DD: what was due before is overdue. */
  today: string;
  most?: number;
};
/** How many there are; `columns` and the due dates asked for do not count here. */
export type TaskTally = { todo: number; in_progress: number; done: number; cancelled: number; overdue: number; notes: number };
/** Of very many tasks only some: from each column what is due first, or was done last. `total` is how many fit. */
export type TasksFound = { tasks: VaultTask[]; total: number; counts: TaskTally };

/** One `group by` bucket of a tasks query result. */
export type TasksQueryGroup = { key: string; keys?: string[]; tasks: VaultTask[] };

/** The outcome of one `tasks` query block, from the shared core. */
export type TasksQueryResult = {
  tasks: VaultTask[];
  groups?: TasksQueryGroup[];
  /** `hide` line arguments, in block order. */
  hide?: string[];
  /** `show` line arguments, in block order. */
  show?: string[];
  /** The names of the levels in each group's `keys`. */
  group_by?: string[];
  /** The block asks for a one-line layout. */
  short?: boolean;
  /** How many tasks matched before a limit. */
  total?: number;
  /** The query in words, when it says `explain`. */
  explain?: string[];
};

/**
 * A planned completion: the byte patch for the completed line, plus
 * `nextLine` - the next occurrence's line, when a recurring task spawns
 * one after the completed line.
 */
export type TaskPatchWire = Patch & {
  nextLine?: string | null;
  /** Reopening found the next occurrence changed or moved, so it was left where it is. */
  nextKept?: boolean;
};

/** What to change on one task; the core plans it as a byte patch. */
export type TaskEdit =
  | { kind: "status"; status: TaskStatus; today: string }
  | { kind: "field"; field: TaskFieldName; value: string | null }
  /** One save of the edit window; `text` without its closing tags. Done on a repeating task adds the next one. */
  | { kind: "update"; status?: TaskStatus; text?: string; tags?: string[]; fields?: TaskFields; detail?: string; today: string; filter: string }
  /** A task back to an ordinary checkbox, and the other way. */
  | { kind: "check"; done: boolean }
  | { kind: "make_plain"; filter: string }
  | { kind: "make_task"; filter: string };

/**
 * One Obsidian comment (`%%…%%`) of a note, as the shared core reports it:
 * its text, its byte range, the annotated range (`anchor_start_byte` /
 * `anchor_end_byte`, or null for a block comment), how it anchors, the
 * range marker's range when it has one, and the containing block's range.
 * Offsets are UTF-8 bytes.
 */
export type Comment = {
  text: string;
  start_byte: number;
  end_byte: number;
  marker_start_byte: number | null;
  marker_end_byte: number | null;
  anchor_start_byte: number | null;
  anchor_end_byte: number | null;
  kind: "range" | "word" | "block";
  block_start_byte: number;
  block_end_byte: number;
};

/** A drawing read by the shared core: its file form and its scene (Excalidraw JSON, as text). */
export type DrawingData = { kind: "markdown" | "json"; compressed: boolean; scene: string };

/** Element changes in the compact form MCP's drawing tools take, applied to `scene` (a blank one without it). */
export type DrawingElementsRequest = { scene?: string; ops?: Json[]; seed?: string };
export type DrawingElements = { scene: string; elements: Json[] };

/** Complete vault-relative destination for a move or rename. */
export type FolderAction =
  | { kind: "move"; path: string; new_path: string }
  | { kind: "delete"; path: string };

export type FolderPlanEntry = { path: string; revision: string | null };
export type FolderLinkProblem = { path: string; start_byte: number; end_byte: number; reason: string };
export type FolderLinkEdit = { path: string; start_byte: number; end_byte: number; removed: string; inserted: string };
export type FolderPlan = {
  action: FolderAction;
  from: string;
  to: string;
  entries: FolderPlanEntry[];
  links: FolderLinkEdit[];
  problems: FolderLinkProblem[];
  /** Links in properties that stay as they are; they do not refuse the move. */
  unwritten?: FolderLinkProblem[];
  collisions: string[];
  revision: string;
};
export type NotebookKind = "folders" | "objects";
export type NotebookPropertyKind = "text" | "number" | "date" | "checkbox" | "list" | "link";
export type SchemaChange =
  | { action: "add"; key: string; kind: NotebookPropertyKind; preset?: unknown; target?: string; many?: boolean; choices?: string[]; stars?: number; /** `created` or `updated`, kept by the app. */ auto?: true }
  | { action: "remove"; key: string }
  | { action: "rename"; key: string; to: string }
  /** Restates what the property is; objects keep their values. An empty preset clears it. */
  | { action: "define"; key: string; kind: NotebookPropertyKind; preset?: unknown; target?: string; many?: boolean; choices?: string[]; stars?: number }
  | { action: "rename_choice"; key: string; from: string; to: string; /** The two options trade names in one step. */ swap?: true }
  /** Puts a property before another one, or last. */
  | { action: "move"; key: string; before?: string }
  /** Renames the type; its objects keep their places. */
  | { action: "rename_type"; to: string; plural: string }
  /** Removes the type; its objects stay. */
  | { action: "remove_type" };
export type ByteSplice = { start_byte: number; end_byte: number; replacement: string };
export type SchemaChangePlan = {
  id: string;
  /** The type's templates, its objects and its overview; `to` is where a renamed file goes. */
  files: { path: string; expected_revision: string; splice: ByteSplice | null; former_value?: unknown; to?: string }[];
  /** Null when the type has no overview. */
  base_revision: string | null;
  registry_revision: string | null;
};
export type TypeChangeMode = { mode: "map"; mapping: Record<string, string | null> } | { mode: "template" };
export type TypeChangePlan = {
  id: string;
  from: string;
  to: string;
  expected_revision: string;
  frontmatter: ByteSplice;
  /** Properties the new type does not have: they stay in the note. */
  kept: string[];
  links: FolderLinkEdit[];
  /** Links in properties that cannot be written and stay as they are. */
  unwritten?: FolderLinkProblem[];
};
export type BulkPick = "keep" | "other" | "both";
/** Which objects of a type a split takes. */
export type BulkSelection =
  | { by: "paths"; paths: string[] }
  | { by: "tag"; tag: string }
  | { by: "property"; key: string; value?: unknown }
  | { by: "folder"; folder: string };
/** The notes a property is renamed in: those a base lists. */
export type RenameScope = {
  /** The base, or the note it is written in; then `fence` is its text. */
  base: string;
  fence?: string;
  notes: string[];
  /** Notes that changed since the person agreed. */
  skip?: string[];
  /** What other bases list that read the property too. */
  listed?: { path: string; fence?: string; notes: string[] }[];
};
export type BulkChange =
  | { action: "add_dates"; types: string[]; keys: string[] }
  | { action: "split_type"; from: string; name: string; plural: string; select: BulkSelection }
  | { action: "merge_types"; from: string; into: string; mapping: Record<string, string>; add: string[] }
  | { action: "merge_objects"; keep: string; other: string; choices: Record<string, BulkPick> }
  /** In every note, template and saved view. */
  | { action: "rename_property"; key: string; to: string; only?: RenameScope }
  /** Values that do not fit stay as written and are named in the notices. */
  | { action: "change_kind"; key: string; kind: NotebookPropertyKind; target?: string; many?: boolean }
  /** What new objects of the type start from; null is the type's own template. */
  | { action: "default_template"; name: string; template: string | null }
  /** The template and the objects without a value, or with the template's one, get this; null takes it away again. */
  | { action: "fill_property"; name: string; key: string; value: string | null };
export type BulkDifference = { key: string; keep: unknown; other: unknown; both: boolean; picked: BulkPick | null };
export type BulkPlan = {
  id: string;
  files: { path: string; expected_revision: string | null; splice?: ByteSplice; source?: string; to?: string }[];
  /** The objects that change. */
  objects: string[];
  /** The links that follow a merged object. */
  links: number;
  differences: BulkDifference[];
  /** What stays as it is, or needs the person's eye. */
  notices: { code: string; path?: string; name?: string }[];
};
/** `kept`: files an undo left as they are, because they changed since. */
export type ObjectOperationReceipt = { id: string; files: string[]; kept?: string[] };

export type FolderReceipt = { id: string; from: string; to: string };

/** The AI workspace's files (docs/design/ai-workspace.md). Every other path is refused by the host. */
export type AiFiles = {
  /** Paths in one of the folders, sorted; an absent folder is empty. */
  list(folder: string): Promise<string[]>;
  /** Several files at once; null for one that is gone, too large or not text: `list` still names the last two. */
  read(paths: string[]): Promise<({ text: string; revision: string } | null)[]>;
  /** Creates (`expected` null) or replaces one file and returns its revision. */
  write(path: string, text: string, expected: string | null): Promise<string>;
  /** Moves one file to the vault's trash and returns where it went. `expected` null: one that `read` cannot read; any other is a conflict. */
  trash(path: string, expected: string | null): Promise<string>;
};

/** What the user's own agent starts on this computer; the vault's folder goes after `command`. */
export type AgentProgram = {
  command: string[];
  /** The vault's folder, as the agent knows it: a sandbox has it by another name. */
  folder: string;
  /** It sets up a service that starts the agents, because this app cannot (a Flatpak). */
  keeps: boolean;
};

/** An agent connected on this computer. Its program and folder are kept on this computer only. */
export type LocalAgent = {
  name: string; label: string; program: string; args: string[]; folder: string;
  /** Whether it may use the vault, whether messages start it, and whether it may write. */
  on: boolean; auto: boolean; write: boolean;
  seen: number;
};
export type LocalAgentList = {
  place: string; runner: string;
  /** False in a sandbox that cannot start the computer's programs (Flatpak). */
  starts: boolean;
  agents: LocalAgent[];
  /** The devices whose messages start agents here, by ID. */
  devices: Record<string, { name: string }>;
};

export type LocalAgents = {
  read(): Promise<LocalAgentList>;
  /** Changes what starts an agent and where. False when the user said no in the system's own question. */
  add(agent: Pick<LocalAgent, "name" | "label" | "program" | "args" | "folder">, place: string): Promise<boolean>;
  set(name: string, change: { on?: boolean; auto?: boolean }): Promise<void>;
  remove(name: string): Promise<void>;
  /** Lets messages signed with this public key start agents here. */
  knowDevice(key: string, name: string): Promise<string>;
  forgetDevice(id: string): Promise<void>;
  pickFolder(title: string): Promise<string | null>;
};

export interface NoteHost {
  /** True for the in-memory note behind a canvas text card: no vault file may be written through it. */
  cardOnly?: boolean;
  capabilities(): Promise<Capabilities>;
  readNote(path: string): Promise<Snapshot>;
  planArtifactDailyAppend?(source: string, line: string): Promise<Patch>;
  readArtifact?(path: string, selection: ArtifactSelection): Promise<ArtifactSnapshot>;
  writeArtifactState?(path: string, selection: ArtifactSelection, fileRevision: string,
    edit: ArtifactStateEdit): Promise<ArtifactSnapshot>;
  /** Hearth persistence is a dedicated, ID-only API; no generic hidden path is exposed. */
  hearthRead?(): Promise<HearthSnapshot | null>;
  hearthWrite?(layout: HearthLayout, expectedRevision: string | null): Promise<HearthSnapshot>;
  hearthCardRead?(id: string): Promise<Snapshot>;
  hearthCardWrite?(id: string, source: string, expectedRevision: string | null): Promise<Snapshot>;
  hearthArtifactRead?(id: string): Promise<ArtifactSnapshot>;
  hearthArtifactWrite?(id: string, fileRevision: string, edit: ArtifactStateEdit): Promise<ArtifactSnapshot>;
  /** Skills, agent cards and agent conversations: only the three AI folders under `.frostflake/`. */
  aiFiles?: AiFiles;
  /** The agents this computer runs; absent where the app cannot start programs. */
  localAgents?: LocalAgents;
  /** Links that let somebody in for a time; absent where the app cannot give any, as in a guest's own tab. */
  share?: ShareHost;
  /** Reads one public web page as HTML, without cookies or scripts; absent where the browser forbids it. */
  fetchPage?(url: string): Promise<{ url: string; html: string }>;
  /**
   * The start of a public web page, and whether the site lets the app show it
   * in a frame (`null` when nobody can tell); absent where the browser forbids it.
   */
  pageCard?(url: string): Promise<{ url: string; frames: boolean | null; html: string }>;
  /** The address a frame loads to play a YouTube embed; absent where that is the embed itself. */
  videoFrame?(src: string): Promise<string | null>;
  /** When each note last changed, in ms; absent where files carry no time. */
  noteTimes?(): Promise<{ path: string; modified: number }[]>;
  /**
   * The conventions the open vault already uses, detected by the shared core.
   * Read-only: this never creates, changes, or deletes a vault file, and it
   * never asks the user for write access.
   */
  detectConventions(want?: { /** Only the daily rule and the templates folder, which need no note to be read. */ rulesOnly?: boolean }): Promise<Conventions>;
  /** Applies every patch of the request or none; a conflict or an invalid patch changes nothing. */
  editNote(request: EditRequest): Promise<Snapshot>;
  /**
   * Writes the first properties of the canvas, drawing or table at `path`
   * into the hidden note beside it (companion.ts) and gives that note, which
   * is then read and edited by its own path. Throws `exists` when it is there.
   */
  createCompanion?(path: string, source: string): Promise<Snapshot>;
  /**
   * Stores one unsaved editor draft outside the vault (never inside it):
   * the web keeps it in a side IndexedDB area, the desktop in the app data
   * folder. One draft per note path; a newer write replaces the older.
   * Optional: a host without a draft store leaves it out, and the editor
   * keeps only its autosave.
   */
  putDraft?(draft: NoteDraft): Promise<void>;
  /** The stored draft for `path`, or null when none is held. Optional like `putDraft`. */
  getDraft?(path: string): Promise<NoteDraft | null>;
  /** Drops the stored draft for `path` once it is saved or answered. Optional like `putDraft`. */
  clearDraft?(path: string, clearedAt?: number): Promise<void>;
  /**
   * The tombstone for `path`: when the last successful save/answer cleared
   * its draft, or null. A draft older than the tombstone is stale history
   * and must never restore (gate c8 resurrection). Optional like `putDraft`.
   */
  draftTombstone?(path: string): Promise<{ clearedAt: number } | null>;
  /**
   * Three-way merges `ours` and `theirs`, two edits of `base`, with the
   * core merge (pkm_core::merge3, the sync auto-merge rules): a clean
   * merge combines both, an overlap refuses. Optional: a host without the
   * merge leaves it out, and a refused save keeps only the banner text.
   */
  mergeNotes?(base: string, ours: string, theirs: string): Promise<{ clean: true; text: string } | { clean: false }>;
  /**
   * Moves the note at `path` (still at `revision`) to `newPath` and returns
   * the note there. Optional: a host without moves leaves it out.
   */
  moveNote?(path: string, revision: string, newPath: string): Promise<Snapshot>;

  /** Previews a tree operation, including link edits and blocking conflicts. */
  notebookKind?(): Promise<NotebookKind>;
  previewSchemaChange?(typeName: string, change: SchemaChange): Promise<SchemaChangePlan>;
  applySchemaChange?(typeName: string, change: SchemaChange, id: string): Promise<ObjectOperationReceipt>;
  undoSchemaChange?(id: string): Promise<ObjectOperationReceipt>;
  previewTypeChange?(path: string, newType: string, mode: TypeChangeMode): Promise<TypeChangePlan>;
  applyTypeChange?(path: string, newType: string, mode: TypeChangeMode, id: string): Promise<ObjectOperationReceipt>;
  undoTypeChange?(id: string): Promise<ObjectOperationReceipt>;
  /** Splits and merges types, merges two objects, adds dates to existing types: one preview, all or nothing, one Undo. */
  previewBulkChange?(change: BulkChange): Promise<BulkPlan>;
  applyBulkChange?(change: BulkChange, id: string): Promise<ObjectOperationReceipt>;
  /** `keep`: files changed since stay as they are and are named; without it one refuses the undo. */
  undoBulkChange?(id: string, keep?: boolean): Promise<ObjectOperationReceipt>;
  /** A property can be renamed in the notes a base lists, in any notebook. */
  renameListed?: boolean;
  findFileWrapper?(path: string): Promise<string | null>;
  /** Spelling after the dictionaries it is given, one for each language. */
  spelling?: {
    /** The two files of a Hunspell dictionary, UTF-8. */
    load(language: string, aff: Uint8Array, dic: Uint8Array): Promise<void>;
    forget(language: string): Promise<void>;
    /** Whether the language knows each of the words. */
    check(language: string, words: string[]): Promise<boolean[]>;
    suggest(language: string, word: string): Promise<string[]>;
  };
  /** Makes the File object of a file that came without one; null when its path cannot be linked. */
  giveFileObject?(path: string): Promise<string | null>;
  planFolder?(action: FolderAction): Promise<FolderPlan>;
  moveFolder?(plan: FolderPlan): Promise<FolderReceipt>;
  renameFolder?(plan: FolderPlan): Promise<FolderReceipt>;
  deleteFolder?(plan: FolderPlan): Promise<FolderReceipt>;
  undoFolder?(id: string): Promise<FolderReceipt>;
  /**
   * Renames the note at `path` within its own folder: `newTitle` is the
   * new file name without its extension (any extension present is
   * dropped; the note's extension is kept). Returns the note at its new
   * path. Throws `{kind: "failed", code}` (`invalid_title`, `exists`,
   * `read_only`, ...) and changes nothing on failure. Optional like
   * `moveNote`.
   */
  renameNote?(request: RenameNoteRequest): Promise<Snapshot>;
  /**
   * Deletes the note at `path`, still at `expectedRevision`, and reports
   * the inbound links that broke. Throws `{kind: "failed", code}`
   * (`read_only`, `conflict`, ...) and deletes nothing on failure.
   * Optional like `moveNote`.
   */
  deleteNote?(request: DeleteNoteRequest): Promise<DeleteNoteResult>;
  /**
   * Every file waiting in the vault trash (`.trash/`), newest first.
   * Optional: a host without a trash leaves it out.
   */
  listTrash?(): Promise<TrashEntry[]>;
  /**
   * Moves a trashed file back to its original path (numbered when that
   * path is taken). Throws `{kind: "failed", code}` on failure.
   * Optional like `listTrash`.
   */
  restoreFromTrash?(trashPath: string): Promise<RestoreResult>;
  /**
   * The same for many files in one call: an answer for each, in their order.
   * One that cannot be written, or that changed elsewhere, is a `problem` and
   * the others are saved. Optional: without them the files are written one by
   * one (see base-write.ts).
   */
  changeProperties?(changes: PropertyChange[]): Promise<Answer<ChangedNote | null>[]>;
  undoChanges?(steps: ChangedNote[]): Promise<Answer<ChangedNote | null>[]>;
  /** Gives the path each note has in the Trash. */
  trashMany?(paths: string[]): Promise<Answer<string>[]>;
  restoreMany?(trashPaths: string[]): Promise<Answer<unknown>[]>;
  /**
   * Deletes a trashed file forever, sidecar included. Only ever call
   * this behind a confirmation. Optional like `listTrash`.
   */
  deleteForever?(trashPath: string): Promise<void>;
  /**
   * The inbound links deleting `path` would break, without writing.
   * Optional like `moveNote`.
   */
  planDelete?(path: string): Promise<BrokenLink[]>;
  /**
   * The sorted, non-overlapping byte patches for an editor transaction,
   * planned by the shared core. Throws `{code}`: stale_unit, outside_unit,
   * invalid_offset, read_only, overlap.
   */
  planTransaction(source: string, steps: Step[]): Promise<Patch[]>;
  /**
   * Plans a block-handle operation (move/transform/duplicate/delete) as
   * editor steps for `planTransaction`, by the shared core. Throws
   * `{code}`: stale_unit, read_only, unsupported, empty_selection,
   * invalid_level, invalid_request.
   */
  planBlock(source: string, plan: BlockPlan): Promise<Step[]>;
  /** The note's edit units, computed by the shared core. */
  blocks(source: string): Promise<Unit[]>;
  /**
   * The note's lossless syntax tree as versioned JSON for the byte range
   * `start..end` (the whole note by default), at most `maxBytes` of JSON.
   * Parsing runs off the UI thread: a worker on the web, a background thread
   * natively. The export is refused, never truncated.
   */
  syntax(source: string, start?: number, end?: number, maxBytes?: number): Promise<SyntaxResult>;
  /** The note's properties, read by the shared core. */
  properties(source: string): Promise<Properties>;
  /**
   * The byte patch for a property edit, planned by the shared core with the
   * same rules as MCP's `set_frontmatter` and the note's declared property
   * kinds; null when nothing changes. Hosts read the vault's types text, so
   * callers pass only the source and edit. Throws `{kind, code, message}`;
   * a kind mismatch's message names the property and its declared kind.
   */
  planPropertyEdit(source: string, edit: PropertyEdit): Promise<Patch | null>;
  /** Every task in the notes this app may read, found by the shared core. Hosts without tasks leave it out, and the Tasks view is hidden. */
  listTasks?(filter: TaskFilter): Promise<VaultTask[]>;
  /** The tasks a view shows, chosen and counted by the core. Without it all come from `listTasks` (see task-list.ts). */
  findTasks?(ask: TaskAsk): Promise<TasksFound>;
  /**
   * Runs one `tasks` query block (the block source, without fences) over
   * this vault's task index with the shared core: filters, sorting,
   * limit, and groups, against `today` (`YYYY-MM-DD`; the host's local
   * date when omitted). Throws `{kind: "failed", code:
   * "invalid_task_query", message}` naming the offending line; the block
   * source is never modified. Optional: a host without query blocks
   * leaves it out.
   */
  queryTasks?(source: string, today?: string, path?: string): Promise<TasksQueryResult>;
  /** The tag that makes a checkbox a task, from `.frostflake/tasks.json` (`#task` by default). */
  taskFilter?(): Promise<string>;
  /** The vault's task settings, that tag included. */
  taskSettings?(): Promise<VaultTaskSettings>;
  /**
   * The done tasks of `source` (with everything indented under them) as two
   * edits: taking them out, and putting them at the end of `archive`, the text
   * of the note that gets them. `filter: null` counts every checkbox. A done
   * task with an open one under or over it stays, counted in `kept`.
   */
  planMoveDone?(source: string, filter: string | null, archive: string): Promise<{ removals: Patch[]; append: Patch; moved: number; kept: number }>;
  /**
   * Moving the task whose line starts at `startByte`, with everything indented
   * under it: out of `source`, and into `target`, the text of another note
   * (null: the same note), at its end or under `heading`. Refused when the two
   * notes together would not have the same tasks as before.
   */
  planMoveTask?(source: string, startByte: number, target: string | null, heading?: string): Promise<{ removal: Patch; insert: Patch; moved: number }>;
  /** The tasks in `source`, the note at `path`: its task lines, and the note itself when it is a Task object. */
  noteTasks?(source: string, path: string, filter: string): Promise<Omit<VaultTask, "revision">[]>;
  /** Reads dates, priority, tags and a repeat rule out of quickly typed words. */
  quickTask?(text: string, today: string): Promise<QuickTask>;
  /** The line of a new task as the core writes it, for a place other than a note's end. */
  newTaskLine?(text: string, details: NewTaskDetails, filter: string, today: string): Promise<string>;
  /** One date in words (`next friday`), or null. */
  taskDate?(text: string, today: string): Promise<string | null>;
  /**
   * Turns a task line into an object of type Task: its fields move into the
   * new note and a link takes the line's place. Both files or neither. A
   * retry passes the same `id` and gets the first attempt's answer.
   */
  convertTask?(task: VaultTask, id: string): Promise<ConvertedTask>;
  /**
   * Appends one checkbox task to the target note, or today's daily note.
   * `dailySettings` is the caller's effective settings (the settings the
   * Daily view uses); with a target it is unused. It must always be
   * passed by UI callers — a UI write never falls back to the vault's
   * detected convention silently. The detected-convention fallback
   * belongs to MCP only.
   */
  addTask?(text: string, target?: string, dailySettings?: DailySettings, details?: NewTaskDetails): Promise<{ path: string; revision: string; start_byte: number; end_byte: number }>;
  /** Makes a task as a note of its own. A name in use gets a number. Optional like `convertTask`. */
  addTaskNote?(text: string, details?: NewTaskDetails): Promise<NoteReceipt>;
  /** Changes the tag that makes a checkbox a task ("": every checkbox is one). No note is changed. */
  saveTaskFilter?(filter: string): Promise<void>;
  /**
   * The byte patch for a task edit, planned by the shared core against
   * `source` (the note at the task's revision); null when nothing changes.
   * Done adds `[completion:: today]`, reopening removes it. Throws `{code}`.
   */
  planTaskEdit?(
    source: string, task: TaskPlace, edit: TaskEdit,
  ): Promise<TaskPatchWire | null>;
  /**
   * The one completion plan every surface shares, planned by the core
   * against `source` (the note at the task's revision): mark + completion
   * stamp, and - for a recurring task marked done - `nextLine`, the next
   * occurrence to insert directly after the completed line in the same
   * note. The caller folds the two into one revision-checked write.
   * Null when nothing changes. Throws `{code}`. Optional: a host without
   * the core planner falls back to `planTaskEdit` status edits.
   */
  planTaskCompletion?(
    source: string, task: TaskPlace, done: boolean, today: string,
  ): Promise<TaskPatchWire | null>;
  /** A note's Obsidian comments, computed by the shared core. Optional: a host without them leaves it out. */
  listComments?(source: string): Promise<Comment[]>;
  /**
   * The byte patch that adds a comment on `start..end` of `source`, planned
   * by the shared core; the caller writes it with `editNote` at the note's
   * revision. Throws `{error, message}`: comment_invalid_range,
   * comment_invalid_target, comment_invalid_text. Optional like
   * `listComments`.
   */
  planCommentAdd?(source: string, start: number, end: number, text: string): Promise<Patch>;
  /** The byte patch that replaces a comment's text; same contract as `planCommentAdd`. */
  planCommentEdit?(source: string, comment: Comment, text: string): Promise<Patch>;
  /** The byte patch that removes a comment (and its marker); same contract as `planCommentAdd`. */
  planCommentRemove?(source: string, comment: Comment): Promise<Patch>;
  /** A folder's direct children (`""` is the vault root): folders first, then notes, by name. */
  listFolder(folder: string, cursor?: string | null): Promise<FolderPage>;
  /**
   * Every note, base, and sheet this app may read, outside hidden folders. It
   * grows with the vault: ask through `vault-paths.ts` for what is needed.
   */
  listPaths(): Promise<string[]>;
  /** Answers questions about those paths from the look through the vault that has this name, or a new one. */
  findPaths?(list: string, asks: PathAsk[]): Promise<PathsFound[]>;
  /** Which of these `listPaths` would give now. */
  pathsThere?(paths: string[]): Promise<string[]>;
  /** Tags and distinct note counts in the readable part of the vault. */
  tagTree?(): Promise<VaultTags>;
  /** Vault paths of notes carrying this tag or one of its descendants. */
  tagNotes?(tag: string): Promise<string[]>;
  /**
   * Previews a tag subtree rename as one batch: the exact byte updates by
   * note, the notes skipped, and a plan hash. Writes nothing. Optional: a
   * host without it shows tags read-only.
   */
  planTagRename?(from: string, to: string): Promise<TagRenamePreview>;
  /** Applies the previewed plan as one revision-checked batch; its receipt carries the recovery id. */
  applyTagRename?(preview: TagRenamePreview): Promise<TagRenameReceipt>;
  /**
   * The one search: names, headings, text, tags and properties (`key:value`),
   * the same notes in the same order wherever it is asked from. `recent` are
   * the files opened last, which come first among equal names.
   */
  search(query: string, criteria?: SearchCriteria | null, cursor?: string | null, recent?: string[]): Promise<SearchPage>;
  /** The types, tags and folders of the vault, to filter a search by. */
  searchChoices(): Promise<SearchChoices>;
  /** Search by meaning; absent where nothing may be stored, as in a web session on another's computer. */
  searchModel?: SearchModel;
  /** The search index kept on this device; absent where the app keeps none. */
  searchIndex?: SearchIndex;
  /**
   * Opens the daily note of `date` (YYYY-MM-DD), creating it from the vault's
   * daily-notes settings when it does not exist, as one write through the
   * shared core. `settings` defaults to one note per day in `Daily/`, no
   * template, no carry-over. Optional: a host without daily notes leaves it
   * out, and the Daily view is hidden.
   */
  dailyNote?(date: string, settings?: DailySettings): Promise<DailyNote>;
  /**
   * The vault's daily notes, newest first, `limit` per page. Optional like
   * `dailyNote`. `settings` defaults to one note per day in `Daily/`.
   */
  listDailyNotes?(cursor?: string, limit?: number, settings?: DailySettings): Promise<DailyNotePage>;
  /**
   * Creates one inbox capture through the shared core: the same bytes MCP
   * `capture` writes (`title`, `inbox: <source>`, `created`, `tags`),
   * collision-suffixed, never overwriting. Throws `{kind: "failed",
   * code}`: read_only, invalid_source, empty_title. Optional: a host
   * without captures leaves it out, and the capture affordances hide.
   */
  captureNote?(request: CaptureNoteRequest): Promise<NoteReceipt>;
  /**
   * Every unprocessed capture, grouped by source, newest first — the
   * same listing MCP `listInbox` returns. Optional like `captureNote`.
   */
  listInbox?(): Promise<InboxGroup[]>;
  /**
   * Finishes one capture at its revision: `done` does what the vault's own
   * setting says, `flag` adds `processed: true`, `replace` sets `inbox:
   * processed`, `move` moves it to `folder` (made when missing), `archive`
   * moves it there and then flags it. Every act is revision-checked and
   * writes nothing on refusal. Optional like `captureNote`.
   */
  processInboxNote?(path: string, revision: string, mode: string, folder?: string): Promise<ProcessedReceipt>;
  /** The edits that lead every link to `from` to `to` instead, as a move plans them; nothing is written. */
  planLinks?(from: string, to: string): Promise<LinkEdits>;
  /**
   * The user's own rules in this vault. Throws `{code: "invalid_rules"}`
   * when the file cannot be read. Optional: without it the settings pages
   * offer no rules.
   */
  vaultRules?(): Promise<VaultRules>;
  /**
   * Saves one part of the rules and keeps the rest; no note is changed. A
   * rule new notes could not follow is refused with `{code, message}`.
   */
  saveVaultRules?(change: RuleChange): Promise<VaultRules>;
  /** What the rules would find, before they are saved. `day` is the one `next` names. */
  previewVaultRule?(change: RuleChange, settings: DailySettings, day: string): Promise<RulePreview>;
  /**
   * The vault's object types from `.frostflake/types.json`; `types` is empty
   * when the vault declares none. Optional: a host without objects leaves it
   * out, and object creation is hidden.
   */
  objectTypes?(): Promise<ObjectTypes>;
  /**
   * Creates an object of `type` through the shared core: the note at the
   * type's folder and file name, its properties, and the type's base.
   * Throws `{code}`: unknown_type, exists, out_of_scope,
   * missing_template, invalid_template, invalid_title, unsafe_path.
   */
  createObject?(request: CreateObjectRequest): Promise<ObjectReceipt>;
  /**
   * Creates one plain note through the shared core (the same planner and
   * bytes as MCP `create_note`): the vault profile's Note type places it,
   * or `templatePath` renders that vault template instead, with `body`
   * appended after it. Throws `{kind: "failed", code}`: exists,
   * invalid_title, unsafe_path, template_missing,
   * template_folder_missing, read_only.
   */
  createNote?(request: CreateNoteRequest): Promise<NoteReceipt>;
  /**
   * The vault's templates: the detected templates folder (Obsidian core
   * Templates, then Templater, else a root `Templates/`) and the notes
   * directly in it. Optional: a host without templates leaves it out, and
   * the template pickers stay hidden.
   */
  listTemplates?(): Promise<TemplateList>;
  /**
   * Inserts one vault template into the open note at a byte range: the
   * template renders with the note's title/type and the host's local time,
   * its frontmatter keys merge into the note's (existing keys win, nothing
   * is duplicated), and its body replaces `atByte..atByte+replaceLen` — one
   * revision-checked write. Throws `{kind: "failed", code}`:
   * template_missing, template_folder_missing, invalid_template,
   * invalid_frontmatter, invalid_range, read_only; a stale revision
   * throws `{kind: "conflict"}`. Optional like `listTemplates`.
   */
  insertTemplate?(request: InsertTemplateRequest): Promise<InsertTemplateReceipt>;
  /**
   * Imports one external file's exact bytes into the vault (any file type):
   * the core picks the folder (an explicit `folder`, else the vault's
   * Obsidian `attachmentFolderPath`, else `Attachments/`) and a unique name
   * (`name 1.ext`, never overwriting), and returns the vault path with the
   * text to insert (`![[...]]` for images and embeddable types, otherwise a
   * vault link). Throws `{kind: "failed", code}`: invalid_attachment_name,
   * too_large, read_only.
   */
  importAttachment?(request: ImportAttachmentRequest): Promise<ImportedAttachment>;
  /** Recording sound into the vault. Absent where the vault cannot take files. */
  recordings?: RecordingStore;
  /**
   * Turns a recording into text. No host has it yet: its entry in the menu of
   * a sound (`sound-menu.ts`) is there as soon as one does.
   */
  transcribe?(path: string): Promise<void>;
  /** The exact bytes of a picture or PDF and their revision. Throws `{kind: "failed", code}`: not_found, too_large. */
  readAttachment?(path: string, options?: { localOnly?: boolean }): Promise<AttachmentBytes>;
  /**
   * Replaces a picture or PDF still at `expectedRevision` and returns its new
   * revision. A file changed or removed since then is never written:
   * `{kind: "conflict"}`. Otherwise `{kind: "failed", code}`: read_only,
   * too_large, not_replaceable.
   */
  replaceAttachment?(request: ReplaceAttachmentRequest): Promise<string>;
  /**
   * The earlier versions of a picture or PDF on this device, newest first,
   * also those kept before it was renamed; `kind: "original"` is the file as
   * it came. Absent where no versions are kept: marks go into a copy there.
   */
  attachmentVersions?(path: string): Promise<LocalVersion[]>;
  /** The exact bytes of one of them. Throws `{kind: "failed", code: "version_not_found"}`. */
  readAttachmentVersion?(path: string, revision: string): Promise<Uint8Array<ArrayBuffer>>;
  /**
   * Imports files given by absolute system paths (desktop drag and drop):
   * each file's bytes are read natively, never following a symbolic link,
   * and imported as `importAttachment` does. The returned embeds are in
   * request order. Optional: a host without system paths leaves it out.
   * Throws `{kind: "failed", code}`: invalid_attachment_name, too_large,
   * read_only.
   */
  importPaths?(request: { paths: string[]; folder?: string; notePath?: string }): Promise<ImportedAttachment[]>;
  /** What an AI client on this computer starts for the MCP server of the vault in `folder`, or null where there is none. */
  mcpProgram?(folder: string): Promise<AgentProgram | null>;
  /** The picture on the system clipboard as PNG, or null. Only where a paste does not hand the page the file itself. */
  clipboardPicture?(): Promise<Uint8Array | null>;
  /** System paths of the files on the clipboard, for `importPaths`. */
  clipboardFiles?(): Promise<string[]>;
  /**
   * One definition template's raw text and revision.
   */
  objectTemplateFile?(path: string): Promise<{ source: string; revision: string }>;
  /**
   * Imports a whole folder's files, keeping the shape: each `[path, bytes]`
   * is a path relative to the chosen folder, planned by the shared core, so
   * nothing is ever overwritten and hidden entries are skipped. Returns the
   * final vault paths that landed and the `[source, reason]` skips
   * (`hidden`, `invalid_path`, `too_large`). Optional: a host without a
   * folder picker leaves it out and the import-folder flow hides.
   * Throws `{kind: "failed", code}`: read_only, too_large is per-file.
   */
  importFolder?(files: [string, Uint8Array][]): Promise<{ copied: string[]; skipped: [string, string][] }>;
  /**
   * The raw `.frostflake/types.json` and its revision; both null when the
   * vault has none. Optional, with `saveObjectTypes`: a host without them
   * shows the types read-only.
   */
  /** Creates a type (generated template + base beside its plural folder). */
  createObjectType?(request: CreateObjectTypeRequest): Promise<TypeReceipt>;
  /** Updates a type's definition in step (revision-checked). */
  updateObjectType?(request: UpdateObjectTypeRequest): Promise<TypeReceipt>;
  /** Renames a type with note updates (dry_run previews). */
  renameObjectType?(request: RenameObjectTypeRequest): Promise<TypeReceipt | RenamePreview>;
  /** Removes a type (its generated template goes; notes stay). */
  removeObjectType?(request: RemoveObjectTypeRequest): Promise<TypeReceipt>;
  /** Turns a detected candidate into a type in one step. */
  adoptObjectCandidate?(request: AdoptCandidateRequest): Promise<TypeReceipt>;
  /** The vault-wide property types from `.obsidian/types.json`. */
  listPropertyTypes?(): Promise<PropertyTypesResult>;
  /** Sets or clears one vault-wide property type. */
  setPropertyType?(request: SetPropertyTypeRequest): Promise<SetPropertyTypeResult>;
  /** @deprecated kept for host compatibility; types live in templates now. */
  objectTypesFile?(): Promise<ObjectTypesFile>;
  saveObjectTypes?(source: string, revision: string | null): Promise<{ revision: string }>;
  /**
   * Writes the named type's `.base` when it is missing, reporting the same
   * outcomes as `createObject`'s base: `created`, `unchanged`, or
   * `base_modified` (a hand-edited base is reported, never overwritten).
   * The Objects list offers this when a type has no base yet. Optional: a
   * host without it just explains that the base arrives with the first object.
   */
  /** Adds a further template to a type (a copy of its own one) and gives its path. */
  createTypeTemplate?(typeName: string, name: string): Promise<string>;
  ensureObjectBase?(typeName: string): Promise<ObjectBase>;
  /**
   * The pinned notes from `.frostflake/pinned.json`, in order, each marked
   * missing when the note is gone. A missing file lists none. Optional: a
   * host without pins leaves it out, and the sidebar Pinned section is
   * hidden.
   */
  listPinned?(): Promise<PinnedEntry[]>;
  /**
   * Pins `path` (at `position`, appended by default), requiring the note to
   * exist. Validated and written by the shared core, revision-checked like
   * `saveObjectTypes`: a duplicate throws `already_pinned`, a missing note
   * `not_found`, a changed pin file `{kind: "conflict"}`, and a read-only
   * vault `read_only`. Returns the list afterwards.
   */
  pin?(path: string, position?: number): Promise<PinnedEntry[]>;
  /** Unpins `path`; a path that is not pinned throws `not_pinned`. Returns the list afterwards. */
  unpin?(path: string): Promise<PinnedEntry[]>;
  /** Moves `path` to `toIndex` (0-based) in the pin list. Returns the list afterwards. */
  movePinned?(path: string, toIndex: number): Promise<PinnedEntry[]>;
  /** The note graph: the whole vault, or the notes within `depth` links of `center`. With `signal` the core may stop once nobody waits. */
  graph(center: string | null, depth: number, signal?: AbortSignal): Promise<GraphData>;
  /** Notes similar to `path`, best first, when the host has an embedding index. */
  similar?(path: string, limit: number): Promise<{ path: string; score: number }[]>;
  /**
   * The top similar-note pairs in the vault (score at least 0.30, each pair
   * once, best first), for the graph's similar-note edges: by meaning once the
   * search model has read every note, else by their words.
   * Optional bounds: neighbours per note (default 5) and pairs in total
   * (default 2000), capped by the core.
   */
  similarPairs?(perNote?: number, maxPairs?: number): Promise<SimilarPair[]>;
  /**
   * Asks a base over the notes this app may read: the `.base` file at `base`,
   * or the automatic base (all notes, then one view per type) when null. The
   * answer has the counts and only the rows that were asked for. An answer
   * nobody waits for is refused as `stopped`.
   */
  askBase(base: string | null, ask: BaseAsk, options?: BaseOptions): Promise<BaseResult>;
  /** More of the answer `id`, as the notes were then; null when it is not kept any more: ask again. */
  basePage(id: string, ask: BasePageAsk): Promise<BasePage | null>;
  /** A sheet's grid, parsed by the shared core. */
  sheet(source: string): Promise<SheetGrid>;
  /** Computed values of the sheet's formulas, shown without writing the CSV. */
  sheetFormulas(source: string): Promise<SheetFormulas>;
  /** Why a cell's text cannot work as a formula and what to write instead, or null. */
  checkCell?(value: string): Promise<string | null>;
  workbookFormulas?(sheets: WorkbookFormulaSheet[]): Promise<WorkbookFormulas>;
  /** A `csv`/`tsv` fence by index, with its grid and display values. */
  csvBlock(source: string, index: number): Promise<CsvBlockData>;
  /**
   * One byte patch for an edit inside that block; without an index the source is a CSV file itself. With the files `beside` it,
   * the answer has what these need for their formulas to follow the cells that move, and a sort by a formula that reads them has their values.
   */
  planCsvBlockEdit(source: string, index: number | undefined, edit: CsvBlockEdit, beside?: CsvBeside): Promise<CsvEditPatch | null>;
  /** Wraps a Markdown table range in a CSV/TSV fence as one byte patch. */
  tableToCsvBlock(source: string, start: number, end: number, info: "csv" | "tsv"): Promise<Patch | null>;
  /** Converts a block back to a Markdown table of shown values; refused when a table that its formulas read is missing. */
  csvBlockToTable(source: string, index: number): Promise<Patch | null>;
  /** CSV text as a Markdown table of shown values (formulas dropped); `sheets` are those its formulas read, and a missing one is refused. */
  csvToMarkdownTable(csv: string, delimiter?: string, sheets?: WorkbookFormulaSheet[]): Promise<string>;
  /** Cells on their way to or from an XLSX file: types, number formats, formulas, and what is lost. Nothing is written. */
  sheetExchange?(request: SheetExchangeRequest): Promise<SheetExchangeAnswer>;
  /**
   * Asks where to save a new file and writes it there, never over one that is there; false when the user did not
   * choose. Optional: without it the browser downloads.
   */
  saveFile?(name: string, bytes: Uint8Array): Promise<boolean>;
  /** Minimal byte patches for one view-definition edit of a saved `.base`. */
  planBaseViewEdit?(source: string, edit: BaseViewEdit): Promise<Patch[]>;
  /**
   * Writes a new `.base` file at `path` (it must not exist): `source`, or
   * without it view `view` of the automatic base. Optional: hosts without it
   * cannot create bases. Throws `{kind: "failed", code}`: exists,
   * invalid_base_path, invalid_base, read_only.
   */
  createBaseFile?(request: { path: string; view?: number; source?: string }): Promise<{ path: string; revision: string }>;
  /** Renders a template note from a type name and `[key, kind]` fields. */
  templateFromFields?(typeName: string, properties: [string, string][]): Promise<string>;
  /**
   * The byte patch that sets one cell (quoting as needed, every other byte
   * kept), or null when nothing changes. Throws `{message}`.
   */
  planCellEdit(source: string, row: number, column: number, value: string): Promise<Patch | null>;
  /**
   * The byte patch that sets one cell of the Markdown table unit at
   * `unit.start..unit.end` (row 0 is the header; pipes escaped, padding
   * kept), or null when nothing changes. Throws `{message}`.
   */
  planTableCellEdit(
    source: string, unit: { start: number; end: number }, row: number, column: number, value: string,
  ): Promise<Patch | null>;
  /**
   * The byte patch for one structural edit of the Markdown table unit at
   * `unit.start..unit.end` (insert/delete/move row or column, sort by a
   * column, or set one cell), planned by the shared core: padding, the
   * alignment row, line endings, and every byte outside the table are
   * kept, and a formula comment moves with its cell. Or null when
   * nothing changes. Throws `{message}`.
   */
  planTableEdit(source: string, unit: { start: number; end: number }, edit: TableEdit): Promise<Patch | null>;
  /**
   * The patch that moves, resizes, or retexts one canvas card, changing
   * only those values in the file, or null when nothing changes. Throws
   * `{message}`.
   */
  planCanvasEdit(source: string, edit: CanvasCardEdit): Promise<Patch | null>;
  /** Reads the drawing at `path` from `source` (the core unpacks `.excalidraw.md` and `.excalidraw`). Throws {kind:"failed", code, message}: not_a_drawing, missing_drawing, decompress_failed, invalid_json, invalid_scene. */
  readDrawing(path: string, source: string): Promise<DrawingData>;
  /** The one patch that saves `scene` (JSON text) into the drawing, touching only its text-element and drawing parts, or null when nothing changes. Throws like readDrawing. */
  planDrawingSave(path: string, source: string, scene: string): Promise<Patch | null>;
  /** A drawing's elements in compact form, after the changes when there are any; writes nothing. All changes apply or none. Throws like readDrawing, or with the agent error's code. */
  drawingElements?(request: DrawingElementsRequest): Promise<DrawingElements>;
  /** Creates a new drawing at `path` through the shared write path, blank or holding `scene`. Optional: hosts without writes leave it out. Throws {kind:"failed", code:"exists"} when the path is taken, read_only without writes. */
  createDrawing?(path: string, scene?: string): Promise<Snapshot>;
  /**
   * The one patch that applies `changes` in order (each sees the ones
   * before it): card edits, moves (a group with what lies inside it), and
   * nodes and edges added or removed in the file's own layout; null when
   * nothing changes. Throws `{message}`; the first failing change plans
   * nothing.
   */
  planCanvasChanges(source: string, changes: CanvasChange[]): Promise<Patch | null>;
  /** The mermaid diagrams of `source` as typed models. Optional: a host without them leaves it out. */
  mermaidModel?(source: string, index?: number): Promise<MermaidModelResult>;
  /** Patches (note coordinates) for one mermaid edit; the caller writes them at the note revision. Optional like mermaidModel. Throws {message}. */
  planMermaidEdit?(source: string, index: number, operations: MermaidOperation[]): Promise<{ changed: boolean; patches: Patch[] }>;
  /**
   * Where a wikilink in the note at `source` leads, as Obsidian resolves it
   * (by name, preferring the note's folder, then the shortest path), or null
   * when no file matches. `target` is the link as written: `Note`,
   * `Folder/Note`, `Note#Heading`, `Note#^block`, or `#Heading`.
   */
  resolveLink(source: string, target: string): Promise<LinkTarget | null>;
  /** Conflict copies that sync or the mesh left beside notes, found by name. */
  listConflicts(): Promise<ConflictCopy[]>;
  /** A conflict copy and its note, read and, when both are text, compared line by line by the shared core. */
  compareConflict(copy: string): Promise<ConflictComparison>;
  /**
   * Keeps the note (`note`), takes the copy's version into it (`copy`, with
   * the note's revision), or restores a copy whose note is gone as the note
   * (`restore`). The version not kept goes to `Conflicts/Resolved/`, a
   * visible folder that syncs, so nothing is lost. Revision checked: throws
   * `{kind: "conflict"}` when the note or the copy changed.
   */
  resolveConflict(copy: string, copyRevision: string, keep: "note" | "copy" | "restore", noteRevision?: string):
    Promise<{ resolved_to?: string; note_revision: string }>;
  /**
   * Pending-conflict records held by this device sync (no copy files):
   * one per note whose two versions cannot merge. Optional: a host
   * without sync leaves it out, and the prompt is hidden.
   */
  listPendingConflicts?(): Promise<PendingConflict[]>;
  /**
   * Answers a pending conflict at `path` in one revision-checked write:
   * keep_shown, keep_other, or keep_both (the other side at the path, the
   * shown side as its parent in history). Optional like the list.
   */
  resolvePendingConflict?(path: string, choice: "keep_shown" | "keep_other" | "keep_both"): Promise<boolean>;
  /** The shared core three-way merge, for the Adopt/Merged exit. */
  mergeConflict?(base: string, ours: string, theirs: string): Promise<{ clean: boolean; text?: string }>;
  /** Records bytes typed while a conflict pends, outside the vault. */
  recordConflictWorking?(vaultKey: string, path: string, source: string, revision: string): Promise<void>;
  /** The recorded working revision, when one exists. */
  conflictWorking?(vaultKey: string, path: string): Promise<{ source: string; revision: string } | null>;
  /** Applies one exit as one revision-checked, snapshotted write. */
  resolveConflictExit?(path: string, exit: ConflictExit, merged: string | null, taken: string[]):
    Promise<{ ok: boolean; cleared: boolean; snapshotToken: string; siblingPath: string | null }>;
  /**
   * A note's retained versions in sync history, newest first: every
   * version the sync source keeps, including both sides of a pending
   * conflict. Throws `{kind: "failed", code}` (`no_history` on a vault
   * with no sync source, `out_of_scope`, ...). Optional: a host without
   * a history source leaves it out, and the history view is hidden.
   */
  listNoteVersions?(path: string): Promise<NoteVersion[]>;
  /**
   * One retained version's source text by its listing revision (or a
   * revision an earlier `readNote` returned). Throws like
   * `listNoteVersions`, plus `version_not_found`. Optional like the list.
   * Restoring is an ordinary `editNote` of this source at the note's
   * current revision.
   */
  readNoteVersion?(path: string, revision: string): Promise<Snapshot>;
  /**
   * Restores a retained version as the note's next version (T17):
   * history only grows. Optional like `readNoteVersion`; a host may
   * leave it out and let the caller restore through `editNote`.
   * Throws `{kind: "failed", code}` (`read_only`, `no_history`,
   * `version_not_found`, ...).
   */
  restoreNoteVersion?(path: string, revision: string): Promise<Snapshot>;
  /**
   * Private local snapshots for this note, newest first, merged with sync
   * versions into one timeline. Optional: a host without a snapshot store
   * leaves it out and the timeline shows sync versions only.
   */
  listLocalVersions?(path: string): Promise<LocalVersion[]>;
  /** Exact bytes of one local snapshot, as the note's source text. */
  readLocalVersion?(path: string, revision: string): Promise<Snapshot>;
  /**
   * The other devices of this vault's group, for the versions of a note only
   * they keep. Those are listed when a history is opened, and read one at a
   * time when chosen; nothing is copied. A device that is off or gone throws
   * `{kind: "failed", code: "device_not_reached"}`, one of another group or a
   * removed one `not_a_member`.
   */
  historyDevices?(): Promise<{ id: string; name: string }[]>;
  listDeviceVersions?(device: string, path: string): Promise<LocalVersion[]>;
  readDeviceVersion?(device: string, path: string, revision: string): Promise<Snapshot>;
  /** The AI setup and the chats of the user's own devices (`own-sync.ts`). */
  ownSync?: OwnSyncHost;
  /** Vault-level deleted files: snapshot tombstones plus the vault trash. */
  listRecentlyDeleted?(): Promise<DeletedEntry[]>;
  /** Restores a deleted file additively at its original or next free path. */
  restoreDeleted?(path: string, id: string): Promise<RestoreResult>;
  /**
   * Settings → Vault: the whole vault as one ZIP, written file by file and read back before it settles.
   * Null when the user chose no place. It never replaces a file by itself and never prunes a backup.
   */
  exportVault?(request: ExportRequest): Promise<ExportReport | null>;
  /** Settings → Tasks → Reminders; absent where the app shows no notifications. */
  reminders?: ReminderHost;
  /** Settings → Safety: choices, last outcome and our own backup files. */
  backupStatus?(): Promise<BackupStatus>;
  backupConfigure?(settings: SafetySettings): Promise<BackupStatus>;
  /** Writes (desktop/Android) or downloads (web) one verified backup ZIP. */
  backupNow?(): Promise<BackupReportRow>;
  /** The user knows that this notebook has no backup and does not want to be told. */
  backupQuiet?(): Promise<void>;
  /** The system's folder picker for backups; absent on web. */
  pickBackupFolder?(): Promise<string | null>;
  /** Lets go of older versions kept on this device, as `retention` says; never of vault files. */
  trimSnapshots?(retention: SnapshotRetention): Promise<{ removed: number }>;
  /** What the open vault takes on this device; measured each time. */
  storageUse?(): Promise<StorageUse>;
  /** How the file opens, classified by the shared core (extension and magic bytes). */
  fileKind(path: string): Promise<FileKind>;
  /**
   * The notes that link to or embed the vault file `path` (any extension:
   * wikilinks, embeds, Markdown links and images), resolved by the shared
   * core over every file, each with the block around the link. Absent when
   * the host cannot run the query; then the panel shows no Backlinks.
   */
  attachmentBacklinks?(path: string): Promise<FileBacklinks>;
  /** Size in bytes and, when the store keeps one, last modification in ms since the epoch. */
  videoSample?(path: string): Promise<ArrayBuffer>;
  fileInfo?(path: string): Promise<FileInfo>;
  /** A URL the webview can load, and its release: a blob of the file's bytes; for sound and video, where the host can, an address it is read from piece by piece, whatever its size. Throws {kind:"failed", code} (`too_large`, `not_found`). */
  attachmentUrl(path: string, mime: string): Promise<AttachmentUrl>;
  /** For an image the webview could not decode: a PNG converted natively, or null when the host cannot convert. */
  convertImage(path: string): Promise<AttachmentUrl | null>;
  /** A text file's content, read-only (at most 2 MiB). Throws {kind:"failed", code: "too_large" | "not_text"}. */
  readText(path: string): Promise<string>;
  /**
   * Writes a vault config file under `.frostflake/` exactly as given,
   * checking the revision read here; a missing file is created on the first
   * change. Throws `{kind:"failed", code:"invalid_config_path" | "conflict" | "read_only"}`.
   */
  writeConfig(path: string, text: string): Promise<void>;
  /** Desktop: the system's default app ("opened"); Android: an ACTION_VIEW intent ("opened"); browser: a download ("downloaded"). */
  openExternal(path: string): Promise<"opened" | "downloaded">;
  /** The label of the openExternal button: "Open with default app" (desktop), "Open with another app" (Android), "Download" (browser). */
  readonly openExternalLabel: string;
  /** Opens an http(s) address outside the app: desktop and Android the system browser, web a new tab. Rejects other schemes with {kind:"failed", code:"bad_url"}. */
  openUrl(url: string): Promise<void>;
  /** Whether a file can also open in a new browser tab (browser only, for PDFs and audio or video). */
  readonly canOpenInTab: boolean;
  /** Desktop only: shows the file in the system file manager; null when the host has none. */
  revealInFolder: ((path: string) => Promise<void>) | null;
}

/** One pending conflict held by sync: kind, ranges, both revisions, and
 * for text both sides (preview). No copy file exists for it. */
export type PendingConflict = {
  path: string;
  kind: string;
  base_revision?: string | null;
  shown_revision?: string;
  other_revision?: string;
  base?: string | null;
  shown?: string;
  other?: string;
  ranges: { base: [number, number]; ours: [number, number]; theirs: [number, number] }[] | [number, number, number][];
  heads?: string[];
  binary: boolean;
};

/** One private local snapshot, in the same shape the timeline needs. */
export type LocalVersion = {
  revision: string;
  time: string;
  device: string;
  size: number;
  kind: string;
  deleted: boolean;
};

/** One vault-level deleted file, from a snapshot tombstone or the vault trash. */
export type DeletedEntry = {
  id: string;
  path: string;
  time: string;
  size: number;
  source: "snapshot" | "trash";
  /** What a note named by its time is called. */
  title?: string;
};

/** One retained version of a note in sync history (T17), newest first as
 * listed: the revision `readNoteVersion` takes, the writing device's
 * display clock (empty where the source keeps none), its name, and the
 * byte length. */
export type NoteVersion = {
  revision: string;
  time: string;
  device: string;
  size: number;
};

/** A conflict copy and the note it belongs to. */
/**
 * A conflict copy and its note. `moved_to`, when the note is gone, names the
 * one file that looks like it now (renamed or moved), so restoring the copy
 * would duplicate it.
 */
export type ConflictCopy = {
  copy: string; note: string; note_exists: boolean; copy_revision?: string; note_revision?: string; moved_to?: string;
};

/** One line of a comparison: in both versions, only in the note, or only in the copy. */
export type ComparedLine = { side: "same" | "note" | "copy"; text: string };

/**
 * A copy beside its note. `text` is false when either is not UTF-8 text
 * (an image, a PDF); `lines` is null then, or when the files are too long.
 * `unrelated` is true when the note now at the path shares almost no text
 * with the copy, so it may be a different note: the copy is not used then.
 */
export type ConflictComparison = {
  copy_revision: string; note_revision: string | null; text: boolean; lines: ComparedLine[] | null; unrelated?: boolean;
};

/** Where a link leads: a vault path and, optionally, a heading or block in it. */
export type LinkTarget = { path: string; heading?: string; block?: string };

/** One mermaid fence as the shared core reports it (see docs/mermaid-editor.md). */
export type MermaidFence = {
  index: number;
  language: string;
  kind: "flowchart" | "sequence" | "state" | "class" | "other" | "unknown";
  body_start_byte: number;
  body_end_byte: number;
  model: MermaidModel;
};

/** The typed model of one diagram; flowchart and sequence fields are present per kind. */
export type MermaidModel = {
  kind: string;
  direction?: string | null;
  nodes?: { id: string; label: string | null; shape: string; line: number; subgraph: string | null }[];
  edges?: { from: string; to: string; label: string | null; arrow: string; line: number; index: number; segment: number }[];
  subgraphs?: { id: string; label: string | null; line: number; parent: string | null; direction: string | null }[];
  class_defs?: { name: string; line: number }[];
  styles?: { line: number; text: string }[];
  link_styles?: { line: number; text: string }[];
  participants?: { id: string; alias: string | null; kind: string; line: number; implicit?: boolean }[];
  messages?: { from: string; to: string; arrow: string; text: string; line: number; index: number; activate: boolean; deactivate: boolean }[];
  notes?: { position: string; participants: string[]; text: string; line: number; index: number }[];
  activations?: { participant: string; line: number; kind: string }[];
  blocks?: { kind: string; label: string; line: number; index: number }[];
  states?: { id: string; description: string | null; kind: string; composite: boolean; parent: string | null; direction: string | null; line: number }[];
  transitions?: { from: string; to: string; label: string | null; line: number; index: number }[];
  classes?: { name: string; annotation: string | null; generic: string | null; label: string | null; namespace: string | null; line: number; members: MermaidMember[] }[];
  relationships?: { from: string; to: string; arrow: string; left_cardinality: string | null; right_cardinality: string | null; label: string | null; line: number; index: number }[];
  namespaces?: { name: string; label: string | null; line: number; parent: string | null }[];
};

/** One class member as the shared core reports it (see docs/mermaid-editor.md). */
export type MermaidMember = {
  text: string;
  visibility: string | null;
  type: string | null;
  name: string;
  kind: string;
  return_type: string | null;
  classifier: string | null;
  line: number | null;
};

/** The result of reading a note's mermaid diagrams. */
export type MermaidModelResult = { fences: MermaidFence[] };

/** One operation of a mermaid edit, applied in order (see docs/mermaid-editor.md). */
export type MermaidOperation =
  | { op: "add_node"; id?: string; label: string; shape?: string; subgraph?: string }
  | { op: "rename_node"; id: string; new_id: string }
  | { op: "relabel_node"; id: string; label: string }
  | { op: "reshape_node"; id: string; shape: string }
  | { op: "delete_node"; id: string }
  | { op: "add_edge"; from: string; to: string; label?: string; arrow?: string }
  | { op: "relabel_edge"; from?: string; to?: string; index?: number; label?: string | null }
  | { op: "retype_edge"; from?: string; to?: string; index?: number; arrow: string }
  | { op: "delete_edge"; from?: string; to?: string; index?: number }
  | { op: "set_direction"; direction: string; subgraph?: string }
  | { op: "add_to_subgraph"; id: string; subgraph: string }
  | { op: "remove_from_subgraph"; id: string }
  | { op: "create_subgraph"; id?: string; label: string; parent?: string }
  | { op: "delete_subgraph"; id: string }
  | { op: "add_participant"; id?: string; alias?: string }
  | { op: "add_actor"; id?: string; alias?: string }
  | { op: "rename_participant"; id: string; alias?: string; new_id?: string }
  | { op: "reorder_participant"; id: string; to_index: number }
  | { op: "delete_participant"; id: string }
  | { op: "add_message"; from: string; to: string; arrow?: string; text?: string }
  | { op: "edit_message"; index: number; text?: string; arrow?: string; from?: string; to?: string }
  | { op: "delete_message"; index: number }
  | { op: "move_message"; index: number; to_index: number }
  | { op: "add_note"; position: string; participant?: string; participants?: string[]; text: string }
  | { op: "edit_note"; index: number; text: string }
  | { op: "delete_note"; index: number }
  | { op: "add_activation"; participant: string }
  | { op: "delete_activation"; participant: string }
  | { op: "add_block"; kind: string; label?: string; after_index?: number }
  | { op: "edit_block"; index: number; label?: string }
  | { op: "delete_block"; index: number }
  | { op: "add_state"; id?: string; description?: string; composite?: string; kind?: string }
  | { op: "rename_state"; id: string; new_id: string }
  | { op: "relabel_state"; id: string; description?: string | null }
  | { op: "delete_state"; id: string }
  | { op: "add_transition"; from: string; to: string; label?: string }
  | { op: "relabel_transition"; from?: string; to?: string; index?: number; label?: string | null }
  | { op: "delete_transition"; from?: string; to?: string; index?: number }
  | { op: "move_state"; id: string; composite?: string | null }
  | { op: "add_class"; name?: string; annotation?: string; namespace?: string }
  | { op: "rename_class"; name: string; new_name: string }
  | { op: "delete_class"; name: string }
  | { op: "add_member"; class: string; member: string }
  | { op: "edit_member"; class: string; index: number; member: string }
  | { op: "delete_member"; class: string; index: number }
  | { op: "add_relationship"; from: string; to: string; arrow?: string; left_cardinality?: string; right_cardinality?: string; label?: string }
  | { op: "relabel_relationship"; from?: string; to?: string; index?: number; label?: string | null }
  | { op: "retype_relationship"; from?: string; to?: string; index?: number; arrow: string }
  | { op: "delete_relationship"; from?: string; to?: string; index?: number };

/** A canvas color: a preset "1" to "6" or a hex color like "#FF0000". */
export type CanvasColor = string;

/** What to change on one canvas card; leave out what stays. `color: null` removes the color. */
export type CanvasCardEdit = {
  id: string; x?: number; y?: number; width?: number; height?: number; text?: string;
  /** The size of a text card's words; `null` gives them the usual size. */
  textSize?: "large" | null;
  color?: CanvasColor | null;
  /** The name of a group; `null` removes it. */
  label?: string | null;
};

/** A node to add to a canvas, in JSON Canvas form; the caller chooses the id. */
export type CanvasNewNode = {
  id: string; x: number; y: number; width: number; height: number; color?: CanvasColor;
} & (
  | { type: "text"; text: string; textSize?: "large" }
  | { type: "file"; file: string; subpath?: string }
  | { type: "link"; url: string }
  | { type: "group"; label?: string }
);

/** An edge to add between two nodes, in JSON Canvas form; the caller chooses the id. */
export type CanvasNewEdge = {
  id: string; fromNode: string; toNode: string;
  fromSide?: "top" | "right" | "bottom" | "left"; toSide?: "top" | "right" | "bottom" | "left";
  fromEnd?: "none" | "arrow"; toEnd?: "none" | "arrow"; label?: string; color?: CanvasColor;
};

/** One change of a canvas change list, applied in order. */
export type CanvasChange =
  | ({ op: "edit" } & CanvasCardEdit)
  | { op: "move"; ids: string[]; dx: number; dy: number }
  | { op: "add"; node: CanvasNewNode }
  | { op: "remove"; id: string }
  | { op: "connect"; edge: CanvasNewEdge }
  | { op: "disconnect"; id: string }
  /** Moves one end of an edge to another node or side; without `side` the stored side goes. */
  | { op: "reconnect"; id: string; end: "from" | "to"; node: string; side?: "top" | "right" | "bottom" | "left" }
  /** Sets a label or color; `null` removes it, and a missing field stays as it is. */
  | { op: "edit_edge"; id: string; label?: string | null; color?: CanvasColor | null };

/** A plain sentence for a failure the host could not shape into words. */
const FALLBACK_ERROR = "Something went wrong. Try again.";

/**
 * A readable sentence for a host failure. Typed failures keep their own
 * message; a bare Error or string is shown only when it already reads as a
 * sentence, never as a dump (an object stringifies to "[object Object]").
 */
export function errorMessage(error: unknown): string {
  const result = error as CommandError | null;
  if (result?.kind === "worker_failed") return workerFailedMessage(t, result.step);
  if (result?.kind === "failed") {
    // Older builds sent worker failures as typed failures without a step.
    if (result.code === "worker_failed") {
      const step = (result as { step?: unknown }).step;
      return workerFailedMessage(t, typeof step === "string" ? step : undefined);
    }
    if (result.code === "cursor_expired") return "The results have changed. Search again.";
    if (result.code === "storage_full") {
      return "The disk is full. Nothing was changed. Free some space and try again.";
    }
    if (result.code === "sync_failed") {
      return "The change was saved but could not be confirmed on disk, so it may not survive a crash. "
        + "Reopen the note to check it.";
    }
    if (result.code === "damaged_state") {
      return "A saved recovery or batch file is damaged, so it was not used. Nothing was changed. "
        + "Run pkm-mcp with --check for details.";
    }
    // A wrapped core failure can carry its own code inside the message
    // (for example "item note: the note was not created: exists;
    // nothing was written"). Never let that vocabulary reach the UI.
    if (result.code === "type_error" || /[a-z]+_[a-z_]+|item note/i.test(result.message)) {
      if (/case_collision|\bexists\b|already exists/i.test(result.message)) {
        return t("error.sameFolder", "This folder already has something with this name. Use a different name, or another folder.");
      }
      return t("error.writeRefused", "That change could not be made. Try again with a different name.");
    }
    return result.message;
  }
  if (error instanceof Error) return error.message || FALLBACK_ERROR;
  if (typeof error === "string" && error) return error;
  return FALLBACK_ERROR;
}
