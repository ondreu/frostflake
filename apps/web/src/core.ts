import type { ArtifactSelection, ArtifactSnapshot, ArtifactStateEdit } from "../../../packages/ui/src/artifact-types.ts";
import type { HearthLayout } from "../../../packages/ui/src/hearth-types.ts";
// Loads the pkm-web WebAssembly module and wraps its linear-memory ABI.

type Exports = {
  memory: WebAssembly.Memory;
  pkm_alloc(len: number): number;
  pkm_free(ptr: number, len: number): void;
  pkm_result_ptr(): number;
  pkm_result_len(): number;
  pkm_revision(ptr: number, len: number): number;
  pkm_apply_patches(
    sourcePtr: number, sourceLen: number,
    revisionPtr: number, revisionLen: number,
    patchesPtr: number, patchesLen: number,
  ): number;
  pkm_merge_notes(
    basePtr: number, baseLen: number,
    oursPtr: number, oursLen: number,
    theirsPtr: number, theirsLen: number,
  ): number;
  pkm_plan_transaction(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_artifact_snapshot(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_artifact_state_patch(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_daily_append_line(sourcePtr: number, sourceLen: number, linePtr: number, lineLen: number): number;
  pkm_plan_block(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_blocks(ptr: number, len: number): number;
  pkm_syntax_range(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_properties(ptr: number, len: number): number;
  pkm_frontmatter_edit(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_tasks(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_tasks_query(ptr: number, len: number): number;
  pkm_task_filter(ptr: number, len: number): number;
  pkm_add_task(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_task_edit(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_comments(ptr: number, len: number): number;
  pkm_comment_add(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_comment_edit(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_comment_remove(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_search(ptr: number, len: number): number;
  pkm_index_clear(): number;
  pkm_index_upsert(ptr: number, len: number): number;
  pkm_index_remove(ptr: number, len: number): number;
  pkm_index_search(ptr: number, len: number): number;
  pkm_cell_edit(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_table_cell_edit(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_table_edit(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_canvas_edit(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_canvas_changes(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_drawing_read(pathPtr: number, pathLen: number, sourcePtr: number, sourceLen: number): number;
  pkm_drawing_save(pathPtr: number, pathLen: number, sourcePtr: number, sourceLen: number, scenePtr: number, sceneLen: number): number;
  pkm_drawing_new(pathPtr: number, pathLen: number, scenePtr: number, sceneLen: number): number;
  pkm_resolve_link(ptr: number, len: number): number;
  pkm_plan_move_links(ptr: number, len: number): number;
  pkm_plan_folder_links(ptr: number, len: number): number;
  pkm_validate_folder_path(ptr: number, len: number): number;
  pkm_plan_broken_links(ptr: number, len: number): number;
  pkm_file_kind(pathPtr: number, pathLen: number, headPtr: number, headLen: number): number;
  pkm_pinned_plan(ptr: number, len: number): number;
  pkm_config_path(ptr: number, len: number): number;
};

export type EditResult =
  | { ok: true; revision: string; bytes: Uint8Array }
  | { ok: false; error: "conflict"; current_revision: string }
  | { ok: false; error: "invalid_range" | "invalid_utf8" | "invalid_revision" | "overlapping_patches" };

/** The link edits a move needs, planned by the shared core: byte ranges of each link's file part, grouped by the note holding it (at its path after the move). */
export type LinkPlan = {
  edits: { path: string; start_byte: number; end_byte: number; removed: string; inserted: string }[];
  problems: { path: string; start_byte: number; end_byte: number; reason: string }[];
};

/** A property value: text, or a list of text (a YAML list). */
export type PropertyValue = string | string[];

/** A note "new note" would create; the app writes it with its revision-checked create. */
export type NewNote = {
  path: string;
  source: string;
  metadata: [string, PropertyValue][];
  missing_required: string[];
};

export type NewNoteRequest = {
  /** The vault's profile (as stored in app config), or null for the plain default. */
  profile: unknown | null;
  type: string;
  title: string;
  /** The user's local wall-clock time; the same for every note of one action. */
  now: { year: number; month: number; day: number; hour: number; minute: number };
  metadata?: Record<string, string | number | boolean | null | (string | number | boolean | null)[]>;
  body?: string;
};

/** The same codes MCP and the desktop report. */
export type NoteTypeError = { code: string; message: string };

/** A note rendered from a vault template (T5): its path and source, and the `{{cursor}}` byte offset when written. */
export type TemplateNote = { path: string; source: string; cursor_byte?: number };

/** What `planNote` asks for: the title, folder, body, the template text, and the caller's local time. */
export type TemplateNoteRequest = {
  title: string;
  folder?: string | null;
  body?: string;
  template: string;
  now: NewNoteRequest["now"];
  /** The `{{type}}` value (empty for a plain new note). */
  kind?: string;
};


/** The insert plan: byte patches for the target and the final caret byte. */

/** What `planTemplateInsert` asks for: the target and template texts and the caller's local date/time. */
export type TemplateInsertRequest = {
  target: string;
  template: string;
  title: string;
  kind?: string;
  date: string;
  time: string;
  at_byte: number;
  replace_len?: number;
};

/** The insert plan: byte patches for the target and the final caret byte. */
export type TemplateInsertPlan = { patches: { start_byte: number; end_byte: number; replacement: string }[]; cursor_byte: number };

import type { Comment, Conventions, DailySettings, DrawingData, FileKind, BaseResult, CanvasCardEdit, CanvasChange, MermaidModelResult, MermaidOperation, ComparedLine, ConflictCopy, CreateObjectRequest, FileBacklinks, GraphData, LinkTarget, SimilarPair, BlockPlan, ObjectReceipt, ObjectType, ObjectTypes, Patch, Properties, PropertyEdit, SearchCriteria, SearchPage, TableEdit, Step, SyntaxResult, TaskEdit, Unit, VaultTask, BrokenLink } from "../../../packages/ui/src/host.ts";

/** Content hashes of the built `public/*.wasm` files, injected by vite.config.ts. */
declare const __FF_WASM_VERSIONS__: Record<string, string> | undefined;

/**
 * A WASM file's URL with its content hash as `?v=`, so an HTTP or CDN cache
 * (the files are served `immutable`) can never pair a new build's JavaScript
 * with an old build's WebAssembly. Without a known hash (dev server, tests)
 * the plain path is used.
 */
export function versionedWasmUrl(base: string, name: string, versions: Record<string, string> | undefined): string {
  const version = versions?.[name];
  return version ? `${base}${name}?v=${version}` : `${base}${name}`;
}

function wasmUrl(name: string): string {
  return versionedWasmUrl(import.meta.env.BASE_URL, name,
    typeof __FF_WASM_VERSIONS__ === "undefined" ? undefined : __FF_WASM_VERSIONS__);
}

/** Files the browser store read, passed to the shared detection rules. */
export type DetectionRequest = {
  files: [string, string][];
  note_names?: string[];
  skipped?: { path: string; reason: string }[];
};

/** How the apps open a vault file: defined once in the shared UI (host.ts). */
export type { FileKind };

/** A note for a base query: its path, size, times (local wall clock, ms), and text. */
export type BaseNote = { path: string; size: number; mtime_ms: number | null; ctime_ms: number | null; text: string };

/** A task of one note, before the host attaches its path and revision. */
export type NoteTask = Omit<VaultTask, "path" | "revision">;

export type Core = {
  revision(bytes: Uint8Array): string;
  artifactSnapshot(source: string, selection: ArtifactSelection): Omit<ArtifactSnapshot, "fileRevision">;
  planArtifactState(source: string, selection: ArtifactSelection, edit: ArtifactStateEdit): Patch;
  planArtifactDailyAppend(source: string, line: string): Patch;
  validateHearthLayout(source: string): Promise<HearthLayout>;
  serializeHearthLayout(layout: HearthLayout): Promise<string>;
  hearthCardPath(id: string): Promise<string>;
  defaultHearthLayout(): Promise<HearthLayout>;
  /** Applies every patch or none, against `expectedRevision`. */
  applyPatches(bytes: Uint8Array, expectedRevision: string, patches: Patch[]): EditResult;
  /**
   * Three-way merges `ours` and `theirs`, two edits of `base`, with the
   * core merge (the sync auto-merge rules): a clean merge combines both,
   * an overlap refuses. Throws `{code}` on invalid UTF-8 input.
   */
  mergeNotes(base: string, ours: string, theirs: string): { clean: true; text: string } | { clean: false };
  /** The sorted, non-overlapping byte patches for an editor transaction; throws `{code}`. */
  planTransaction(source: string, steps: Step[]): Patch[];
  /** Block-handle steps for `planTransaction`; throws `{code}`. */
  planBlock(source: string, plan: BlockPlan): Step[];
  /** Typed create from the lazily loaded template module. */
  newNote(request: NewNoteRequest): Promise<{ ok: true; note: NewNote } | { ok: false; error: NoteTypeError }>;
  /** Renders one vault template into a plain note (lazy module); throws `{code, message}`. */
  planNote(request: TemplateNoteRequest): Promise<TemplateNote>;
  /** Plans inserting a template into a note (lazy module); throws `{code, message}`. */
  planTemplateInsert(request: TemplateInsertRequest): Promise<TemplateInsertPlan>;
  /** The note-type list from the lazily loaded template module. */
  noteTypes(profile: unknown | null): Promise<{ ok: true; types: unknown } | { ok: false; error: NoteTypeError }>;
  /** The note's edit units, with UTF-8 byte offsets. */
  blocks(source: string): Unit[];
  /**
   * The note's syntax tree as versioned JSON for the byte range `start..end`
   * (default: the whole note), at most `maxBytes` (default 16 MiB). Refused,
   * never truncated: `{ok: false, error: "too_large" | "invalid_range"}`.
   */
  syntax(source: string, start?: number, end?: number, maxBytes?: number): SyntaxResult;
  /** The note's properties, typed and in source order. */
  properties(source: string): Properties;
  /**
   * One byte patch for a property edit, or null when nothing changes. The
   * optional types text is the vault's `.frostflake/types.json`; the core
   * checks declared property kinds before planning. Throws
   * `{kind: "failed", code, message}`.
   */
  planPropertyEdit(source: string, edit: PropertyEdit, typesJson?: string | null): Patch | null;
  /**
   * The tasks of one note under a global filter tag (matched exactly; null
   * for every checkbox). Throws `{code}`.
   */
  listTasks(source: string, globalFilter: string | null): NoteTask[];
  /**
   * Runs one `tasks` query block over the host-supplied note index with the
   * pure core. Throws `{kind: "failed", code: "invalid_task_query", message}`.
   */
  queryTasks(request: {
    source: string;
    today: string;
    globalFilter?: string | null;
    notes: { path: string; revision: string; tasks: (NoteTask & { path?: string; heading?: string })[] }[];
  }): { tasks: VaultTask[]; groups?: { key: string; tasks: VaultTask[] }[]; hide?: string[]; show?: string[] };
  /** The vault's global filter from `.frostflake/tasks.json` text (empty for a missing file). */
  taskFilter(config: string): string;
  /** The byte patch that appends one task line to a note's source. Throws `{code}`. */
  addTask(source: string, text: string, filter: string): Patch;
  /**
   * One byte patch on the task line at `task.start_byte..end_byte` for a
   * status or field edit, or null when nothing changes; throws `{code}`.
   */
  planTaskEdit(source: string, task: { start_byte: number; end_byte: number }, edit: TaskEdit): Patch | null;
  /** The completion patch (with `nextLine` on a recurrence spawn), or null. Throws `{code}`. Loads the tasks module on first use. */
  planTaskCompletion(source: string, task: { start_byte: number; end_byte: number }, done: boolean, today: string): Promise<(Patch & { nextLine?: string | null }) | null>;
  /** The note's Obsidian comments, with their anchors. Throws `{code}`. */
  comments(source: string): Comment[];
  /** The byte patch that adds a comment on `start..end`; throws `{error, message}`. */
  planCommentAdd(source: string, start: number, end: number, text: string): Patch;
  /** The byte patch that replaces a comment's text; throws `{error, message}`. */
  planCommentEdit(source: string, comment: Comment, text: string): Patch;
  /** The byte patch that removes a comment; throws `{error, message}`. */
  planCommentRemove(source: string, comment: Comment): Patch;
  /** Full-text search over saved notes, with the native BM25 ranking. */
  search(notes: { path: string; source: string; revision: string }[], query: string, criteria?: SearchCriteria | null, cursor?: string | null, limit?: number): SearchPage;
  /** Empties the persistent search index. */
  indexClear(): void;
  /** Adds or replaces notes in the persistent index; all or nothing. Throws `{code}`. */
  indexUpsert(notes: { path: string; source: string; revision: string }[]): void;
  /** Removes the notes at these paths from the persistent index; unknown paths are ignored. */
  indexRemove(paths: string[]): void;
  /** Searches the persistent index with the same ranking and pages as `search`. Throws `{code}`. */
  indexSearch(query: string, criteria?: SearchCriteria | null, cursor?: string | null, limit?: number): SearchPage;
  /**
   * Evaluates a base (`.base` text, or null for the automatic base); `nowMs`
   * is the local wall-clock time. Throws `{message}` in words.
   */
  queryBase(base: string | null, view: number, nowMs: number, notes: BaseNote[], path?: string): Promise<BaseResult>;
  /** One byte patch for a Markdown table cell edit in the unit at `start..end`; throws `{message}`. */
  planTableCellEdit(source: string, start: number, end: number, row: number, column: number, value: string): Patch | null;
  /** One byte patch for a structural Markdown table edit in the unit at `start..end`; throws `{message}`. */
  planTableEdit(source: string, start: number, end: number, edit: TableEdit): Patch | null;
  planCanvasEdit(source: string, edit: CanvasCardEdit): Patch | null;
  /** One byte patch for a list of canvas changes, or null when nothing changes; throws `{message}`. */
  planCanvasChanges(source: string, changes: CanvasChange[]): Patch | null;
  /** One mermaid diagram of the note as a typed model (see MermaidModel). Loads the mermaid module on first use. */
  mermaidModel(source: string, index?: number): Promise<MermaidModelResult>;
  /** Patches for one mermaid edit ({changed, patches} in note coordinates). Loads the mermaid module on first use. */
  planMermaidEdit(source: string, index: number, operations: MermaidOperation[]): Promise<{ changed: boolean; patches: Patch[] }>;
  /** A drawing's form and scene (JSON text) from the file at `path`; throws `{kind, code, message}`. */
  drawingRead(path: string, source: string): DrawingData;
  /** One byte patch that saves `scene` into the drawing, or null when nothing changes; throws `{kind, code, message}`. */
  drawingSave(path: string, source: string, scene: string): Patch | null;
  /** The file text of a new drawing at `path` (an empty `scene` means a blank drawing); throws `{kind, code, message}`. */
  drawingNew(path: string, scene: string): string;
  resolveLink(paths: string[], source: string, target: string): LinkTarget | null;
  /**
   * The link edits keeping every link meaning the same file after `from`
   * moves to `to`, planned by the shared core over `notes` (the vault's
   * notes before the move) and `files` (its sheets, canvases, and bases).
   * Throws `{message}`.
   */
  planMoveLinks(notes: { path: string; source: string }[], files: string[], from: string, to: string): LinkPlan;
  planFolderLinks(notes: { path: string; source: string }[], paths: string[], from: string, to: string): LinkPlan;
  validFolderPath(path: string): boolean;
  /**
   * The inbound links deleting `deleted` would break, planned by the
   * shared core over `notes`, `files`, `canvases` (path and source), and
   * `allPaths` (every file's path, for which file a canvas card shows).
   * Throws `{message}`.
   */
  planBrokenLinks(notes: { path: string; source: string }[], files: string[], deleted: string, canvases?: { path: string; source: string }[], allPaths?: string[]): BrokenLink[];
  /** The note graph over `notes`; throws `{message}`. */
  graph(notes: { path: string; text: string }[], center: string | null, depth: number): Promise<GraphData>;
  /**
   * The notes among `notes` that link to or embed `target`, resolved over
   * `paths` (every vault file); throws `{message}`.
   */
  fileBacklinks(target: string, paths: string[], notes: { path: string; text: string }[], limit?: number): Promise<FileBacklinks>;
  /** The top similar-note pairs over `notes` (score at least 0.30, bounded); throws `{message}`. */
  similarPairs(notes: { path: string; text: string }[], perNote?: number, maxPairs?: number): Promise<SimilarPair[]>;
  tagTree(notes: { path: string; source: string }[]): Promise<import("../../../packages/ui/src/host").VaultTags>;
  /** Paths of notes carrying a tag or one of its descendants, with the shared rules. */
  tagNotes(notes: { path: string; source: string }[], tag: string): Promise<string[]>;
  /** Plans a tag subtree rename over these notes with the shared core; writes nothing. Throws `{message}`. */
  tagRenamePlan(notes: { path: string; source: string; revision: string }[], from: string, to: string): Promise<import("../../../packages/ui/src/tag-actions.ts").TagRenamePreview>;
  /** The conflict copies among `paths`, by the same naming rule as native devices. */
  conflicts(paths: string[]): Promise<ConflictCopy[]>;
  /**
   * The lines of a note and its conflict copy, marked by version (null when
   * too long), and whether they share too little to be one note.
   */
  compare(note: string, copy: string): Promise<{ lines: ComparedLine[] | null; unrelated: boolean }>;
  /** Whether a note and its copy look like one note, by the shared rule. */
  kinship(note: Uint8Array, copy: Uint8Array): Promise<"related" | "unrelated" | "unknown">;
  /** Among `candidates`, the note an orphan copy's note was probably renamed to. */
  movedNote(copy: string, bytes: Uint8Array, candidates: [string, Uint8Array][]): Promise<string | null>;
  /** The kind of a vault file from its path and its first bytes (at most 512 are used). */
  fileKind(path: string, head: Uint8Array): FileKind;
  /** Where one imported attachment goes and what the note inserts, planned by the shared core. Loads the attachments module on first use. Throws `{code, message}`. */
  planAttachment(request: {
    name: string; size: number; limit?: number; appJson?: string | null;
    folder?: string; notePath?: string; taken: string[];
  }): Promise<{ path: string; embed: string }>;
  /** Where a whole imported folder lands: final paths and per-file skips, planned by the shared core. Loads the attachments module on first use. */
  planFolderImport(taken: string[], sources: string[]): Promise<{
    copied: string[]; skipped: [string, string][];
  }>;
  /** The vault path of the daily note for `date` (YYYY-MM-DD); throws `{code, message}`. */
  dailyPath(date: string, settings: DailySettings): Promise<string>;
  /**
   * The daily note to write: its path, source (template with `time`, then the
   * unfinished tasks of the latest earlier note when carry-over is on), and
   * how many tasks were carried over. Throws `{code, message}`.
   */
  dailyPlan(request: {
    date: string; time: string; settings: DailySettings;
    template: string | null; earlier: { path: string; source: string }[];
  }): Promise<{ path: string; source: string; carried: number }>;
  /** The daily notes among `paths`, in order; other files are skipped. Throws `{code, message}`. */
  dailyDates(settings: DailySettings, paths: string[]): Promise<{ date: string; path: string }[]>;
  /**
   * The vault's object types from the `.frostflake/types.json` text (`null`
   * when the vault has none). Throws `{code, message}`: invalid_json,
   * unsupported_version, invalid_type.
   */
  objectTypes(typesJson: string | null): Promise<ObjectTypes>;
  /** Parses template definitions into types (lazy sheets module). */
  objectDefinitions(templates: [string, string][]): Promise<ObjectTypes>;
  /** Brings a template in step with a new definition (lazy sheets module). */
  syncTemplate(current: string, before: ObjectType, next: ObjectType): Promise<string>;
  /** The generated template text for a type (lazy sheets module). */
  generatedTemplate(kind: ObjectType): Promise<string>;
  /** The planned base text for a type (lazy sheets module). */
  plannedBase(kind: ObjectType): Promise<string>;
  /** Whether a template source carries a definition (lazy sheets module). */
  hasDefinition(source: string): Promise<boolean>;
  /**
   * The object to write: its path and source, and the type's base path and
   * source, planned from the types text, the template note's source, and the
   * caller's local wall-clock time. The host writes both files itself.
   * Throws `{code, message}`: unknown_type, missing_template,
   * invalid_template, invalid_title, unsafe_path.
   */
  createObject(request: {
    types: string; type: string; title: string; properties?: Record<string, string>;
    template: string; now: NewNoteRequest["now"];
  }): Promise<{ path: string; source: string; base: { path: string; source: string } }>;
  /** Refuses a host config path outside `.frostflake/`; throws `{code, message}`. */
  configPath(path: string): void;
  /**
   * Plans one pin operation against the stored `.frostflake/pinned.json`
   * text (`null` when the vault has none): the new text, or null when
   * nothing changes. Throws `{code, message}`: invalid_pinned,
   * invalid_pinned_path, already_pinned, not_pinned, invalid_position.
   */
  pinnedPlan(
    json: string | null, op: "pin" | "unpin" | "move", path: string, position?: number,
  ): string | null;
  /**
   * Applies the shared convention rules to files the host read itself.
   * Read-only: no storage access and no writes. Throws `{code, message}`.
   */
  detectConventions(request: DetectionRequest): Promise<Conventions>;
  /**
   * The files a new vault starts with for `today` (YYYY-MM-DD): the same
   * plan the native core writes (object seed from the main module, Hearth
   * starter files from the lazily loaded Hearth module). The host writes
   * each file through its store; nothing is written here. Throws
   * `{code, message}`.
   */
  notebook<T>(request: Record<string, unknown>): Promise<T>;
  seedPlan(today: string, objects?: boolean, starterContent?: boolean): Promise<{ path: string; source: string }[]>;
};

/** The local wall-clock fields of a date, for `NewNoteRequest.now`. */
export function localNow(date = new Date()): NewNoteRequest["now"] {
  return {
    year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(),
    hour: date.getHours(), minute: date.getMinutes(),
  };
}

const ERRORS = { 2: "invalid_range", 3: "invalid_utf8", 4: "invalid_revision", 8: "overlapping_patches" } as const;

/** The lazily loaded mermaid module (see `loadMermaid`): the same
 * linear-memory ABI as `Exports`, for the Mermaid editor core only. */
type MermaidExports = {
  memory: WebAssembly.Memory;
  pkm_alloc(len: number): number;
  pkm_free(ptr: number, len: number): void;
  pkm_result_ptr(): number;
  pkm_result_len(): number;
  pkm_mermaid_model(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_mermaid_edit(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
};

let mermaidModule: Promise<MermaidExports> | null = null;

/**
 * Loads `pkm_mermaid.wasm` on first use: the Mermaid editor core is a
 * separate module so `pkm_web` stays under its size cap. The returned
 * loader runs one call against the module (allocating inputs and
 * reading the JSON result), mirroring `withInputs` in `loadCore`.
 */
function loadMermaid(url = wasmUrl("pkm_mermaid.wasm")): Promise<{
  call(name: "pkm_mermaid_model" | "pkm_mermaid_edit", inputs: Uint8Array[]): [number, string];
}> {
  mermaidModule ??= (async () => {
    const { instance } = await WebAssembly.instantiateStreaming(fetch(url), {});
    return instance.exports as unknown as MermaidExports;
  })();
  return mermaidModule.then((mwasm) => ({
    call(name, inputs) {
      const allocations = inputs.map((bytes) => {
        const ptr = mwasm.pkm_alloc(bytes.length);
        new Uint8Array(mwasm.memory.buffer, ptr, bytes.length).set(bytes);
        return [ptr, bytes.length] as const;
      });
      let status: number;
      const args = allocations.flat();
      try {
        status = name === "pkm_mermaid_model"
          ? mwasm.pkm_mermaid_model(args[0], args[1], args[2], args[3])
          : mwasm.pkm_mermaid_edit(args[0], args[1], args[2], args[3]);
      } finally {
        for (const [ptr, len] of allocations) mwasm.pkm_free(ptr, len);
      }
      const output = new TextDecoder().decode(
        new Uint8Array(mwasm.memory.buffer, mwasm.pkm_result_ptr(), mwasm.pkm_result_len()).slice(),
      );
      return [status, output];
    },
  }));
}

/** The lazily loaded sheets module: formula values and XLSX export only. */
type SheetsExports = {
  memory: WebAssembly.Memory;
  pkm_alloc(len: number): number;
  pkm_free(ptr: number, len: number): void;
  pkm_result_ptr(): number;
  pkm_result_len(): number;
  pkm_sheet(ptr: number, len: number): number;
  pkm_cell_edit(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_sheet_formulas(ptr: number, len: number): number;
  pkm_workbook_formulas(ptr: number, len: number): number;
  pkm_csv_block(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_csv_block_edit(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_table_to_csv_block(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_csv_block_to_table(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_csv_to_markdown_table(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_xlsx_export(ptr: number, len: number): number;
  pkm_template_from_fields(ptr: number, len: number): number;
  pkm_base_view_edit(ptr: number, len: number): number;
  pkm_automatic_base_source(ptr: number, len: number): number;
  pkm_object_definitions(ptr: number, len: number): number;
  pkm_sync_template(ptr: number, len: number): number;
  pkm_generated_template(ptr: number, len: number): number;
  pkm_planned_base(ptr: number, len: number): number;
  pkm_has_definition(ptr: number, len: number): number;
};

let sheetsModule: Promise<SheetsExports> | null = null;

/**
 * Loads `pkm_sheets.wasm` on first use, keeping the formula engine and XLSX
 * writer out of the size-capped main module. The ABI matches `loadMermaid`,
 * except the result stays bytes so an XLSX workbook is not decoded as text.
 */
export function loadSheets(url = wasmUrl("pkm_sheets.wasm")): Promise<{
  call(name: "pkm_sheet" | "pkm_cell_edit" | "pkm_sheet_formulas" | "pkm_workbook_formulas" | "pkm_xlsx_export" | "pkm_template_from_fields" | "pkm_base_view_edit" | "pkm_automatic_base_source" | "pkm_object_definitions" | "pkm_sync_template" | "pkm_generated_template" | "pkm_planned_base" | "pkm_has_definition" | "pkm_csv_block" | "pkm_csv_block_edit" | "pkm_table_to_csv_block" | "pkm_csv_block_to_table" | "pkm_csv_to_markdown_table", inputs: Uint8Array[]): [number, Uint8Array];
}> {
  sheetsModule ??= (async () => {
    const { instance } = await WebAssembly.instantiateStreaming(fetch(url), {});
    return instance.exports as unknown as SheetsExports;
  })();
  return sheetsModule.then((swasm) => ({
    call(name, inputs) {
      const allocations = inputs.map((bytes) => {
        const ptr = swasm.pkm_alloc(bytes.length);
        new Uint8Array(swasm.memory.buffer, ptr, bytes.length).set(bytes);
        return [ptr, bytes.length] as const;
      });
      let status: number;
      const args = allocations.flat();
      try {
        status = name === "pkm_sheet"
          ? swasm.pkm_sheet(args[0], args[1])
          : name === "pkm_cell_edit"
            ? swasm.pkm_cell_edit(args[0], args[1], args[2], args[3])
            : name === "pkm_sheet_formulas"
              ? swasm.pkm_sheet_formulas(args[0], args[1])
              : name === "pkm_workbook_formulas"
                ? swasm.pkm_workbook_formulas(args[0], args[1])
                : name === "pkm_xlsx_export"
                ? swasm.pkm_xlsx_export(args[0], args[1])
                : name === "pkm_template_from_fields"
                  ? swasm.pkm_template_from_fields(args[0], args[1])
                                    : name === "pkm_automatic_base_source"
                    ? swasm.pkm_automatic_base_source(args[0], args[1])
: name === "pkm_object_definitions"
                    ? swasm.pkm_object_definitions(args[0], args[1])
                    : name === "pkm_sync_template"
                      ? swasm.pkm_sync_template(args[0], args[1])
                      : name === "pkm_generated_template"
                        ? swasm.pkm_generated_template(args[0], args[1])
                        : name === "pkm_planned_base"
                          ? swasm.pkm_planned_base(args[0], args[1])
                          : name === "pkm_has_definition"
                            ? swasm.pkm_has_definition(args[0], args[1])
                            : name === "pkm_csv_block"
                              ? swasm.pkm_csv_block(args[0], args[1], args[2], args[3])
                              : name === "pkm_csv_block_edit"
                                ? swasm.pkm_csv_block_edit(args[0], args[1], args[2], args[3])
                                : name === "pkm_table_to_csv_block"
                                  ? swasm.pkm_table_to_csv_block(args[0], args[1], args[2], args[3])
                                  : name === "pkm_csv_block_to_table"
                                    ? swasm.pkm_csv_block_to_table(args[0], args[1], args[2], args[3])
                                    : name === "pkm_csv_to_markdown_table"
                                      ? swasm.pkm_csv_to_markdown_table(args[0], args[1], args[2], args[3])
                            : swasm.pkm_base_view_edit(args[0], args[1]);
      } finally {
        for (const [ptr, len] of allocations) swasm.pkm_free(ptr, len);
      }
      const output = new Uint8Array(
        swasm.memory.buffer, swasm.pkm_result_ptr(), swasm.pkm_result_len(),
      ).slice();
      return [status, output];
    },
  }));
}

/** The lazily loaded tasks module: task completion planning and natural dates only. */
type TasksExports = {
  memory: WebAssembly.Memory;
  pkm_alloc(len: number): number;
  pkm_free(ptr: number, len: number): void;
  pkm_result_ptr(): number;
  pkm_result_len(): number;
  pkm_task_completion(sourcePtr: number, sourceLen: number, requestPtr: number, requestLen: number): number;
  pkm_natural_date(ptr: number, len: number): number;
};

let tasksModule: Promise<TasksExports> | null = null;

/**
 * Loads `pkm_tasks.wasm` on first use, keeping the task completion
 * planner and the natural-date/recurrence rules out of the size-capped
 * main module. The ABI matches `loadMermaid` (JSON results as text).
 */
export function loadTasks(url = wasmUrl("pkm_tasks.wasm")): Promise<{
  call(name: "pkm_task_completion" | "pkm_natural_date", inputs: Uint8Array[]): [number, string];
}> {
  tasksModule ??= (async () => {
    const { instance } = await WebAssembly.instantiateStreaming(fetch(url), {});
    return instance.exports as unknown as TasksExports;
  })();
  return tasksModule.then((twasm) => ({
    call(name, inputs) {
      const allocations = inputs.map((bytes) => {
        const ptr = twasm.pkm_alloc(bytes.length);
        new Uint8Array(twasm.memory.buffer, ptr, bytes.length).set(bytes);
        return [ptr, bytes.length] as const;
      });
      let status: number;
      const args = allocations.flat();
      try {
        status = name === "pkm_task_completion"
          ? twasm.pkm_task_completion(args[0], args[1], args[2], args[3])
          : twasm.pkm_natural_date(args[0], args[1]);
      } finally {
        for (const [ptr, len] of allocations) twasm.pkm_free(ptr, len);
      }
      const output = new TextDecoder().decode(
        new Uint8Array(twasm.memory.buffer, twasm.pkm_result_ptr(), twasm.pkm_result_len()).slice(),
      );
      return [status, output];
    },
  }));
}

/** The lazily loaded template module: typed creates and both template planners. */
type TemplateExports = {
  memory: WebAssembly.Memory;
  pkm_alloc(len: number): number;
  pkm_free(ptr: number, len: number): void;
  pkm_result_ptr(): number;
  pkm_result_len(): number;
  pkm_plan_template_insert(ptr: number, len: number): number;
  pkm_new_note(ptr: number, len: number): number;
  pkm_plan_note(ptr: number, len: number): number;
  pkm_note_types(ptr: number, len: number): number;
};

export type TemplateLoadError = { code: "template_unavailable"; message: string };

let templateModule: Promise<TemplateExports> | null = null;

/**
 * Loads `pkm_template.wasm` on first create or template use (see `loadSheets`).
 * A failed load clears the cache and rejects typed so the next call retries.
 */
export function loadTemplate(url = wasmUrl("pkm_template.wasm")): Promise<{
  plan(request: TemplateInsertRequest): TemplateInsertPlan;
  planNote(request: TemplateNoteRequest): TemplateNote;
  newNote(request: NewNoteRequest): { ok: true; note: NewNote } | { ok: false; error: NoteTypeError };
  noteTypes(profile: unknown | null): { ok: true; types: unknown } | { ok: false; error: NoteTypeError };
}> {
  if (!templateModule) {
    templateModule = (async () => {
      try {
        const { instance } = await WebAssembly.instantiateStreaming(fetch(url), {});
        return instance.exports as unknown as TemplateExports;
      } catch (error) {
        templateModule = null;
        throw {
          code: "template_unavailable",
          message: `Could not load the template module: ${String(error)}`,
        } as TemplateLoadError;
      }
    })();
  }
  return templateModule.then((twasm) => {
    const call = (
      name: "pkm_plan_template_insert" | "pkm_plan_note" | "pkm_new_note" | "pkm_note_types",
      request: unknown,
    ): [number, unknown] => {
      const input = new TextEncoder().encode(JSON.stringify(request));
      const ptr = twasm.pkm_alloc(input.length);
      new Uint8Array(twasm.memory.buffer, ptr, input.length).set(input);
      let status: number;
      try {
        status = twasm[name](ptr, input.length);
      } finally {
        twasm.pkm_free(ptr, input.length);
      }
      const output = new TextDecoder().decode(
        new Uint8Array(twasm.memory.buffer, twasm.pkm_result_ptr(), twasm.pkm_result_len()).slice(),
      );
      return [status, JSON.parse(output)];
    };
    return {
      plan(request) {
        const [status, output] = call("pkm_plan_template_insert", {
          target: request.target, template: request.template, title: request.title,
          kind: request.kind ?? "", date: request.date, time: request.time,
          at_byte: request.at_byte, replace_len: request.replace_len ?? 0,
        });
        if (status !== 0) throw output as NoteTypeError;
        return output as TemplateInsertPlan;
      },
      planNote(request) {
        const [status, output] = call("pkm_plan_note", {
          title: request.title, folder: request.folder ?? null, body: request.body ?? "",
          template: request.template, now: request.now, kind: request.kind ?? "",
        });
        if (status !== 0) throw output as NoteTypeError;
        return output as TemplateNote;
      },
      newNote(request) {
        const [status, output] = call("pkm_new_note", request);
        return status === 0
          ? { ok: true, note: output as NewNote }
          : { ok: false, error: output as NoteTypeError };
      },
      noteTypes(profile) {
        const [status, output] = call("pkm_note_types", profile);
        return status === 0
          ? { ok: true, types: output }
          : { ok: false, error: output as NoteTypeError };
      },
    };
  });
}

/** The insert path keeps its original name. */
export const loadTemplateInsert = loadTemplate;

/** The lazily loaded workflows module: Bases, daily notes, object types,
 * conventions, the seed plan, tags, the graph, similar pairs, conflicts,
 * and table formula recalculation (see `loadWorkflows`). */
export type WorkflowsLoadError = { code: "workflows_unavailable"; message: string };

type WorkflowsExports = {
  memory: WebAssembly.Memory;
  pkm_alloc(len: number): number;
  pkm_free(ptr: number, len: number): void;
  pkm_result_ptr(): number;
  pkm_result_len(): number;
  pkm_query_base(ptr: number, len: number): number;
  pkm_graph(ptr: number, len: number): number;
  pkm_similar_pairs(ptr: number, len: number): number;
  pkm_file_backlinks(ptr: number, len: number): number;
  pkm_tag_tree(ptr: number, len: number): number;
  pkm_tag_notes(ptr: number, len: number): number;
  pkm_tag_rename_plan(ptr: number, len: number): number;
  pkm_conflicts(ptr: number, len: number): number;
  pkm_compare(notePtr: number, noteLen: number, copyPtr: number, copyLen: number): number;
  pkm_kinship(notePtr: number, noteLen: number, copyPtr: number, copyLen: number): number;
  pkm_moved_note(headerPtr: number, headerLen: number, bytesPtr: number, bytesLen: number): number;
  pkm_daily_path(ptr: number, len: number): number;
  pkm_daily_plan(ptr: number, len: number): number;
  pkm_daily_dates(ptr: number, len: number): number;
  pkm_object_types(ptr: number, len: number): number;
  pkm_create_object(ptr: number, len: number): number;
  pkm_detect_conventions(ptr: number, len: number): number;
  pkm_notebook(ptr: number, len: number): number;
  pkm_seed_plan(ptr: number, len: number): number;
};

let workflowsModule: Promise<WorkflowsExports> | null = null;

/**
 * Loads `pkm_workflows.wasm` on first use, keeping the workflow cores out
 * of the size-capped main module. A load or instantiation failure rejects
 * with a typed `{code: "workflows_unavailable", message}` so callers show
 * an error instead of a blank UI; a later call retries the load.
 */
export function loadWorkflows(url = wasmUrl("pkm_workflows.wasm")): Promise<{
  call(name: keyof WorkflowsExports & string, inputs: Uint8Array[]): [number, string];
}> {
  workflowsModule ??= (async () => {
    try {
      const { instance } = await WebAssembly.instantiateStreaming(fetch(url), {});
      return instance.exports as unknown as WorkflowsExports;
    } catch (error) {
      workflowsModule = null;
      throw {
        code: "workflows_unavailable",
        message: `The workflows module could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
      } satisfies WorkflowsLoadError;
    }
  })();
  return workflowsModule.then((wwasm) => ({
    call(name, inputs) {
      const allocations = inputs.map((bytes) => {
        const ptr = wwasm.pkm_alloc(bytes.length);
        new Uint8Array(wwasm.memory.buffer, ptr, bytes.length).set(bytes);
        return [ptr, bytes.length] as const;
      });
      let status: number;
      const args = allocations.flat();
      try {
        const fn = wwasm[name] as (...a: number[]) => number;
        status = fn(...args);
      } finally {
        for (const [ptr, len] of allocations) wwasm.pkm_free(ptr, len);
      }
      const output = new TextDecoder().decode(
        new Uint8Array(wwasm.memory.buffer, wwasm.pkm_result_ptr(), wwasm.pkm_result_len()).slice(),
      );
      return [status, output];
    },
  }));
}

/** The lazily loaded Hearth module: layout validation, serialization,
 * card paths, the default layout and the Hearth seed files. */
type HearthExports = {
  memory: WebAssembly.Memory;
  pkm_alloc(len: number): number;
  pkm_free(ptr: number, len: number): void;
  pkm_result_ptr(): number;
  pkm_result_len(): number;
  pkm_hearth_layout_validate(ptr: number, len: number): number;
  pkm_hearth_layout_serialize(ptr: number, len: number): number;
  pkm_hearth_card_path(ptr: number, len: number): number;
  pkm_hearth_default_layout(): number;
  pkm_hearth_seed_files(ptr: number, len: number): number;
};

let hearthModule: Promise<HearthExports> | null = null;

/**
 * Loads `pkm_hearth.wasm` on first use, keeping the Hearth core (layout
 * validation and the starter card sources) out of the size-capped main
 * module. The ABI matches `loadSheets`: the result stays bytes.
 */
export function loadHearth(url = wasmUrl("pkm_hearth.wasm")): Promise<{
  call(name: "pkm_hearth_layout_validate" | "pkm_hearth_layout_serialize" | "pkm_hearth_card_path" | "pkm_hearth_seed_files", inputs: Uint8Array[]): [number, Uint8Array];
  defaultLayout(): [number, Uint8Array];
}> {
  hearthModule ??= (async () => {
    const { instance } = await WebAssembly.instantiateStreaming(fetch(url), {});
    return instance.exports as unknown as HearthExports;
  })();
  return hearthModule.then((hwasm) => ({
    call(name, inputs) {
      const allocations = inputs.map((bytes) => {
        const ptr = hwasm.pkm_alloc(bytes.length);
        new Uint8Array(hwasm.memory.buffer, ptr, bytes.length).set(bytes);
        return [ptr, bytes.length] as const;
      });
      let status: number;
      const args = allocations.flat();
      try {
        status = name === "pkm_hearth_layout_validate"
          ? hwasm.pkm_hearth_layout_validate(args[0], args[1])
          : name === "pkm_hearth_layout_serialize"
            ? hwasm.pkm_hearth_layout_serialize(args[0], args[1])
            : name === "pkm_hearth_card_path"
              ? hwasm.pkm_hearth_card_path(args[0], args[1])
              : hwasm.pkm_hearth_seed_files(args[0], args[1]);
      } finally {
        for (const [ptr, len] of allocations) hwasm.pkm_free(ptr, len);
      }
      const output = new Uint8Array(
        hwasm.memory.buffer, hwasm.pkm_result_ptr(), hwasm.pkm_result_len(),
      ).slice();
      return [status, output];
    },
    defaultLayout() {
      const status = hwasm.pkm_hearth_default_layout();
      const output = new Uint8Array(
        hwasm.memory.buffer, hwasm.pkm_result_ptr(), hwasm.pkm_result_len(),
      ).slice();
      return [status, output];
    },
  }));
}

/** The lazily loaded attachments module: the two import planners only. */
type AttachmentsExports = {
  memory: WebAssembly.Memory;
  pkm_alloc(len: number): number;
  pkm_free(ptr: number, len: number): void;
  pkm_result_ptr(): number;
  pkm_result_len(): number;
  pkm_plan_attachment(ptr: number, len: number): number;
  pkm_plan_folder_import(ptr: number, len: number): number;
};

let attachmentsModule: Promise<AttachmentsExports> | null = null;

/**
 * Loads `pkm_attachments.wasm` on first use, keeping the attachment
 * planners (and the folder rules they alone pull into the main module)
 * out of the size-capped `pkm_web.wasm`. The plain byte result matches
 * `loadSheets`; both planners speak JSON in and out.
 */
export function loadAttachments(url = wasmUrl("pkm_attachments.wasm")): Promise<{
  call(name: "pkm_plan_attachment" | "pkm_plan_folder_import", inputs: Uint8Array[]): [number, Uint8Array];
}> {
  attachmentsModule ??= (async () => {
    const { instance } = await WebAssembly.instantiateStreaming(fetch(url), {});
    return instance.exports as unknown as AttachmentsExports;
  })();
  return attachmentsModule.then((awasm) => ({
    call(name, inputs) {
      const allocations = inputs.map((bytes) => {
        const ptr = awasm.pkm_alloc(bytes.length);
        new Uint8Array(awasm.memory.buffer, ptr, bytes.length).set(bytes);
        return [ptr, bytes.length] as const;
      });
      let status: number;
      const args = allocations.flat();
      try {
        status = name === "pkm_plan_attachment"
          ? awasm.pkm_plan_attachment(args[0], args[1])
          : awasm.pkm_plan_folder_import(args[0], args[1]);
      } finally {
        for (const [ptr, len] of allocations) awasm.pkm_free(ptr, len);
      }
      const output = new Uint8Array(
        awasm.memory.buffer, awasm.pkm_result_ptr(), awasm.pkm_result_len(),
      ).slice();
      return [status, output];
    },
  }));
}

export async function loadCore(url = wasmUrl("pkm_web.wasm")): Promise<Core> {
  const { instance } = await WebAssembly.instantiateStreaming(fetch(url), {});
  const wasm = instance.exports as unknown as Exports;

  function withInputs<T>(inputs: Uint8Array[], run: (args: number[]) => T): T {
    const allocations = inputs.map((bytes) => {
      const ptr = wasm.pkm_alloc(bytes.length);
      new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
      return [ptr, bytes.length] as const;
    });
    try {
      return run(allocations.flat());
    } finally {
      for (const [ptr, len] of allocations) wasm.pkm_free(ptr, len);
    }
  }

  function result(): Uint8Array {
    return new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
  }

  // SearchCriteria (camelCase host shape) -> the core's snake_case wire shape.
  function criteriaWire(criteria?: SearchCriteria | null): Record<string, unknown> | undefined {
    if (!criteria) return undefined;
    const wire: Record<string, unknown> = {};
    if (criteria.folder != null) wire.folder = criteria.folder;
    if (criteria.tags?.length) wire.tags = criteria.tags;
    if (criteria.tagMatch) wire.tag_match = criteria.tagMatch;
    if (criteria.noteType != null) wire.note_type = criteria.noteType;
    if (criteria.properties?.length) wire.properties = criteria.properties;
    if (criteria.updatedFrom != null) wire.updated_from = criteria.updatedFrom;
    if (criteria.updatedTo != null) wire.updated_to = criteria.updatedTo;
    if (criteria.createdFrom != null) wire.created_from = criteria.createdFrom;
    if (criteria.createdTo != null) wire.created_to = criteria.createdTo;
    if (criteria.mode) wire.mode = criteria.mode;
    return Object.keys(wire).length ? wire : undefined;
  }

  // A search page from the module's JSON result, or a thrown `{code}`.
  function toPage(status: number): SearchPage {
    const output = JSON.parse(new TextDecoder().decode(result())) as {
      hits?: { citation: { path: string }; title: string; excerpt: string }[];
      next_cursor?: string | null;
      code?: string;
    };
    if (status !== 0) throw { code: output.code ?? "invalid_request" };
    return {
      hits: (output.hits ?? []).map((hit) => ({ path: hit.citation.path, title: hit.title, excerpt: hit.excerpt })),
      next_cursor: output.next_cursor ?? null,
    } satisfies SearchPage;
  }

  // Throws `{code}` for a failed index call; index calls succeed silently.
  function checkIndex(status: number): void {
    if (status === 0) return;
    const output = JSON.parse(new TextDecoder().decode(result())) as { code?: string };
    throw { code: output.code ?? "invalid_request" };
  }

  const ascii = new TextDecoder();
  function artifactResult<T>(run: (sp: number, sl: number, rp: number, rl: number) => number,
    source: string, request: string): T {
    const encoder = new TextEncoder();
    const status = withInputs([encoder.encode(source), encoder.encode(request)], ([sp, sl, rp, rl]) => run(sp, sl, rp, rl));
    const output = JSON.parse(ascii.decode(result()));
    if (status !== 0 || output.error) throw { kind: "failed", code: output.error ?? output.code ?? "invalid_artifact" };
    return output as T;
  }
  return {
    artifactSnapshot: (source, selection) =>
      artifactResult(wasm.pkm_artifact_snapshot, source, JSON.stringify({ selection })),
    planArtifactState: (source, selection, edit) =>
      artifactResult(wasm.pkm_artifact_state_patch, source, JSON.stringify({ selection, edit })),
    planArtifactDailyAppend: (source, line) =>
      artifactResult(wasm.pkm_daily_append_line, source, JSON.stringify({ line })),
    async validateHearthLayout(source) {
      const hearth = await loadHearth();
      const [status, bytes] = hearth.call("pkm_hearth_layout_validate", [new TextEncoder().encode(source)]);
      const output = JSON.parse(ascii.decode(bytes)) as HearthLayout | { code: string; message?: string };
      if (status !== 0) throw { code: (output as { code?: string }).code ?? "invalid_hearth_layout", message: (output as { message?: string }).message ?? "The Hearth layout is invalid." };
      return output as HearthLayout;
    },
    async serializeHearthLayout(layout) {
      const hearth = await loadHearth();
      const [status, bytes] = hearth.call("pkm_hearth_layout_serialize", [new TextEncoder().encode(JSON.stringify(layout))]);
      const output = ascii.decode(bytes);
      if (status !== 0) {
        const error = JSON.parse(output) as { code?: string; message?: string };
        throw { code: error.code ?? "invalid_hearth_layout", message: error.message ?? "The Hearth layout is invalid." };
      }
      return output;
    },
    async hearthCardPath(id) {
      const hearth = await loadHearth();
      const [status, bytes] = hearth.call("pkm_hearth_card_path", [new TextEncoder().encode(id)]);
      const output = ascii.decode(bytes);
      if (status !== 0) {
        const error = JSON.parse(output) as { code?: string };
        throw { code: error.code ?? "unsafe_card_id" };
      }
      return output;
    },
    async defaultHearthLayout() {
      const hearth = await loadHearth();
      const [status, bytes] = hearth.defaultLayout();
      if (status !== 0) throw { code: "invalid_hearth_layout" };
      return JSON.parse(ascii.decode(bytes)) as HearthLayout;
    },
    revision(bytes) {
      const status = withInputs([bytes], ([ptr, len]) => wasm.pkm_revision(ptr, len));
      if (status !== 0) throw new Error("The note is not valid UTF-8.");
      return ascii.decode(result());
    },
    applyPatches(bytes, expectedRevision, patches) {
      const inputs = [bytes, new TextEncoder().encode(expectedRevision), new TextEncoder().encode(JSON.stringify(patches))];
      const status = withInputs(inputs, ([sp, sl, rp, rl, pp, pl]) =>
        wasm.pkm_apply_patches(sp, sl, rp, rl, pp, pl));
      const output = result();
      if (status === 0) return { ok: true, revision: ascii.decode(output.subarray(0, 64)), bytes: output.slice(64) };
      if (status === 1) return { ok: false, error: "conflict", current_revision: ascii.decode(output) };
      return { ok: false, error: ERRORS[status as 2 | 3 | 4 | 8] };
    },
    mergeNotes(base, ours, theirs) {
      const encoder = new TextEncoder();
      const inputs = [encoder.encode(base), encoder.encode(ours), encoder.encode(theirs)];
      const status = withInputs(inputs, ([bp, bl, op, ol, tp, tl]) =>
        wasm.pkm_merge_notes(bp, bl, op, ol, tp, tl));
      if (status !== 0) throw { code: "invalid_utf8" };
      const output = JSON.parse(new TextDecoder().decode(result())) as { clean: boolean; text?: string };
      return output.clean ? { clean: true, text: output.text ?? "" } : { clean: false };
    },
    planTransaction(source, steps) {
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(JSON.stringify({ steps }))];
      const status = withInputs(inputs, ([sp, sl, rp, rl]) => wasm.pkm_plan_transaction(sp, sl, rp, rl));
      if (status !== 0) throw new Error("The note is not valid UTF-8.");
      const output = JSON.parse(new TextDecoder().decode(result())) as { patches?: Patch[]; error?: string };
      if (output.error !== undefined) throw { code: output.error };
      return output.patches ?? [];
    },
    planBlock(source, plan) {
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(JSON.stringify(plan))];
      const status = withInputs(inputs, ([sp, sl, rp, rl]) => wasm.pkm_plan_block(sp, sl, rp, rl));
      if (status !== 0) throw new Error("The note is not valid UTF-8.");
      const output = JSON.parse(new TextDecoder().decode(result())) as { steps?: Step[]; error?: string };
      if (output.error !== undefined) throw { code: output.error };
      return output.steps ?? [];
    },
    async planNote(request) {
      return (await loadTemplate()).planNote(request);
    },
    async planTemplateInsert(request) {
      return (await loadTemplate()).plan(request);
    },
    async newNote(request) {
      return (await loadTemplate()).newNote(request);
    },
    async noteTypes(profile) {
      return (await loadTemplate()).noteTypes(profile);
    },
    blocks(source) {
      const status = withInputs([new TextEncoder().encode(source)], ([ptr, len]) => wasm.pkm_blocks(ptr, len));
      if (status !== 0) throw new Error("The note is not valid UTF-8.");
      return JSON.parse(new TextDecoder().decode(result())) as Unit[];
    },
    syntax(source, start, end, maxBytes) {
      const bytes = new TextEncoder().encode(source);
      const request = JSON.stringify({
        start: start ?? 0,
        end: end ?? bytes.length,
        max_bytes: maxBytes ?? 16 * 1024 * 1024,
      });
      const status = withInputs(
        [bytes, new TextEncoder().encode(request)],
        ([sp, sl, rp, rl]) => wasm.pkm_syntax_range(sp, sl, rp, rl),
      );
      if (status === 7) return { ok: false, error: "too_large" } as const;
      if (status === 2) return { ok: false, error: "invalid_range" } as const;
      if (status !== 0) throw new Error("The note is not valid UTF-8.");
      return { ok: true, json: new TextDecoder().decode(result()) } as const;
    },
    properties(source) {
      const status = withInputs([new TextEncoder().encode(source)], ([ptr, len]) => wasm.pkm_properties(ptr, len));
      if (status !== 0) throw new Error("The note is not valid UTF-8.");
      return JSON.parse(new TextDecoder().decode(result())) as Properties;
    },
    planPropertyEdit(source, edit, typesJson) {
      const request = typesJson ? { ...edit, types: typesJson } : edit;
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(JSON.stringify(request))];
      const status = withInputs(inputs, ([sp, sl, rp, rl]) => wasm.pkm_frontmatter_edit(sp, sl, rp, rl));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0) throw {
        kind: "failed",
        code: output?.code ?? "invalid_request",
        message: output?.message ?? "The property edit could not be planned.",
        property: output?.property,
        expected_kind: output?.expected_kind,
        given: output?.given,
      };
      return output ? { startByte: output.start_byte, endByte: output.end_byte, replacement: output.replacement } : null;
    },
    listTasks(source, globalFilter) {
      const inputs = [
        new TextEncoder().encode(source),
        new TextEncoder().encode(JSON.stringify({ global_filter: globalFilter })),
      ];
      const status = withInputs(inputs, ([sp, sl, rp, rl]) => wasm.pkm_tasks(sp, sl, rp, rl));
      if (status !== 0) throw { code: "invalid_request" };
      const raw = JSON.parse(new TextDecoder().decode(result())) as Record<string, string | number | string[] | null>[];
      return raw.map((task) => {
        const note: Record<string, unknown> = {
          line: task.line,
          start_byte: task.start_byte,
          end_byte: task.end_byte,
          status: task.status,
          text: task.text,
          tags: task.tags,
        };
        for (const key of ["due", "scheduled", "start", "created", "completion", "priority", "repeat"]) {
          if (task[key] != null) note[key] = task[key];
        }
        return note as unknown as NoteTask;
      });
    },
    queryTasks(request) {
      const shaped = {
        source: request.source,
        today: request.today,
        global_filter: request.globalFilter ?? null,
        notes: request.notes.map((note) => ({
          path: note.path,
          revision: note.revision,
          tasks: note.tasks.map((task) => ({
            path: task.path ?? note.path,
            line: task.line,
            start_byte: task.start_byte,
            end_byte: task.end_byte,
            status: task.status,
            text: task.text,
            due: task.due ?? null,
            scheduled: task.scheduled ?? null,
            start: task.start ?? null,
            created: task.created ?? null,
            completion: task.completion ?? null,
            priority: task.priority ?? null,
            repeat: task.repeat ?? null,
            tags: task.tags ?? [],
            heading: task.heading ?? null,
          })),
        })),
      };
      const bytes = new TextEncoder().encode(JSON.stringify(shaped));
      const status = withInputs([bytes], ([ptr, len]) => wasm.pkm_tasks_query(ptr, len));
      const text = new TextDecoder().decode(result());
      const output = text ? JSON.parse(text) : null;
      if (status !== 0) {
        throw {
          kind: "failed",
          code: output?.code ?? "invalid_task_query",
          message: output?.message ?? "The tasks query could not be run.",
        };
      }
      const fix = (task: Record<string, unknown> & { path?: string }) => {
        const note = request.notes.find((entry) => entry.path === task.path);
        const { path: _path, ...rest } = task;
        void _path;
        return { ...rest, path: task.path ?? "", revision: note?.revision ?? "" } as unknown as VaultTask;
      };
      return {
        tasks: (output.tasks ?? []).map(fix),
        groups: (output.groups ?? []).map((group: { key: string; tasks: Record<string, unknown>[] }) => ({
          key: group.key,
          tasks: group.tasks.map(fix),
        })),
        hide: output.hide ?? [],
        show: output.show ?? [],
      };
    },
    taskFilter(config) {
      const bytes = new TextEncoder().encode(config);
      const status = withInputs([bytes], ([ptr, len]) => wasm.pkm_task_filter(ptr, len));
      const text = new TextDecoder().decode(result());
      const output = text ? JSON.parse(text) : null;
      if (status !== 0) throw { code: output?.code ?? "invalid_request", message: output?.message };
      return output as string;
    },
    addTask(source, text, filter) {
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(JSON.stringify({ text, filter }))];
      const status = withInputs(inputs, ([sp, sl, rp, rl]) => wasm.pkm_add_task(sp, sl, rp, rl));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0) throw { code: output?.code ?? "invalid_request", message: output?.message };
      return { startByte: output.start_byte, endByte: output.end_byte, replacement: output.replacement } as Patch;
    },
    planTaskEdit(source, task, edit) {
      const request = { start_byte: task.start_byte, end_byte: task.end_byte, edit };
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(JSON.stringify(request))];
      const status = withInputs(inputs, ([sp, sl, rp, rl]) => wasm.pkm_task_edit(sp, sl, rp, rl));
      const text = new TextDecoder().decode(result());
      const output = text ? JSON.parse(text) : null;
      if (status !== 0) throw { code: output?.code ?? "invalid_request" };
      return output ? { startByte: output.start_byte, endByte: output.end_byte, replacement: output.replacement } : null;
    },
    async planTaskCompletion(source, task, done, today) {
      const request = { start_byte: task.start_byte, end_byte: task.end_byte, done, today };
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(JSON.stringify(request))];
      const { call } = await loadTasks();
      const [status, text] = call("pkm_task_completion", inputs);
      const output = text ? JSON.parse(text) : null;
      if (status !== 0) throw { code: output?.code ?? "invalid_request" };
      return output ? {
        startByte: output.start_byte, endByte: output.end_byte, replacement: output.replacement,
        nextLine: output.next_line ?? null,
      } : null;
    },
    comments(source) {
      const status = withInputs([new TextEncoder().encode(source)], ([ptr, len]) => wasm.pkm_comments(ptr, len));
      if (status !== 0) throw new Error("The note is not valid UTF-8.");
      return JSON.parse(new TextDecoder().decode(result())) as Comment[];
    },
    planCommentAdd(source, start, end, text) {
      const request = { start_byte: start, end_byte: end, text };
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(JSON.stringify(request))];
      const status = withInputs(inputs, ([sp, sl, rp, rl]) => wasm.pkm_comment_add(sp, sl, rp, rl));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0) throw { error: output?.error ?? "invalid_request", message: output?.message };
      return { startByte: output.start_byte, endByte: output.end_byte, replacement: output.replacement } as Patch;
    },
    planCommentEdit(source, comment, text) {
      const request = { comment, text };
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(JSON.stringify(request))];
      const status = withInputs(inputs, ([sp, sl, rp, rl]) => wasm.pkm_comment_edit(sp, sl, rp, rl));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0) throw { error: output?.error ?? "invalid_request", message: output?.message };
      return { startByte: output.start_byte, endByte: output.end_byte, replacement: output.replacement } as Patch;
    },
    planCommentRemove(source, comment) {
      const request = { comment };
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(JSON.stringify(request))];
      const status = withInputs(inputs, ([sp, sl, rp, rl]) => wasm.pkm_comment_remove(sp, sl, rp, rl));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0) throw { error: output?.error ?? "invalid_request", message: output?.message };
      return { startByte: output.start_byte, endByte: output.end_byte, replacement: output.replacement } as Patch;
    },
    search(notes, query, criteria = null, cursor = null, limit = 5) {
      const wire = criteriaWire(criteria);
      const body = wire ? { notes, query, criteria: wire, cursor, limit } : { notes, query, cursor, limit };
      const request = new TextEncoder().encode(JSON.stringify(body));
      return toPage(withInputs([request], ([ptr, len]) => wasm.pkm_search(ptr, len)));
    },
    indexClear() {
      checkIndex(wasm.pkm_index_clear());
    },
    indexUpsert(notes) {
      const request = new TextEncoder().encode(JSON.stringify(notes));
      checkIndex(withInputs([request], ([ptr, len]) => wasm.pkm_index_upsert(ptr, len)));
    },
    indexRemove(paths) {
      const request = new TextEncoder().encode(JSON.stringify(paths));
      checkIndex(withInputs([request], ([ptr, len]) => wasm.pkm_index_remove(ptr, len)));
    },
    indexSearch(query, criteria = null, cursor = null, limit = 5) {
      const wire = criteriaWire(criteria);
      const body = wire ? { query, criteria: wire, cursor, limit } : { query, cursor, limit };
      const request = new TextEncoder().encode(JSON.stringify(body));
      return toPage(withInputs([request], ([ptr, len]) => wasm.pkm_index_search(ptr, len)));
    },
    async queryBase(base, view, nowMs, notes, path) {
      // `path` is the saved base's vault path, which `this` refers to; the
      // automatic view has none and sends none.
      const body = path === undefined ? { base, view, now_ms: nowMs, notes } : { base, path, view, now_ms: nowMs, notes };
      const request = new TextEncoder().encode(JSON.stringify(body));
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_query_base", [request]);
      const output = JSON.parse(text);
      if (status !== 0) throw { message: output?.message ?? "The base could not be evaluated." };
      return output as BaseResult;
    },
    async graph(notes, center, depth) {
      const request = new TextEncoder().encode(JSON.stringify({ notes, center, depth }));
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_graph", [request]);
      const output = JSON.parse(text);
      if (status !== 0) throw { message: output?.message ?? "The graph could not be built." };
      return output as GraphData;
    },
    async fileBacklinks(target, paths, notes, limit) {
      const request = new TextEncoder().encode(JSON.stringify({ target, paths, notes, limit }));
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_file_backlinks", [request]);
      const output = JSON.parse(text);
      if (status !== 0) throw { message: output?.message ?? "The backlinks could not be found." };
      return output as FileBacklinks;
    },
    async similarPairs(notes, perNote, maxPairs) {
      const options = perNote === undefined && maxPairs === undefined ? {} : { per_note: perNote, max_pairs: maxPairs };
      const request = new TextEncoder().encode(JSON.stringify({ notes, options }));
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_similar_pairs", [request]);
      const output = JSON.parse(text);
      if (status !== 0) throw { message: output?.message ?? "The similar pairs could not be built." };
      return output as SimilarPair[];
    },
    async tagTree(notes) {
      const request = new TextEncoder().encode(JSON.stringify({ notes }));
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_tag_tree", [request]);
      const output = JSON.parse(text);
      if (status !== 0) throw { message: output?.message ?? "The tag tree could not be loaded." };
      return output;
    },
    async tagNotes(notes, tag) {
      const request = new TextEncoder().encode(JSON.stringify({ notes, tag }));
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_tag_notes", [request]);
      const output = JSON.parse(text);
      if (status !== 0) throw { message: output?.message ?? "The tagged notes could not be listed." };
      return output.paths;
    },
    async tagRenamePlan(notes, from, to) {
      const request = new TextEncoder().encode(JSON.stringify({ notes, from, to }));
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_tag_rename_plan", [request]);
      const output = JSON.parse(text);
      if (status !== 0) throw { message: output?.message ?? "The tag rename could not be planned." };
      return output;
    },
    planTableCellEdit(source, start, end, row, column, value) {
      const request = JSON.stringify({ start, end, row, column, value });
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(request)];
      const status = withInputs(inputs, ([sp, sl, rp, rl]) => wasm.pkm_table_cell_edit(sp, sl, rp, rl));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0 || output?.error) throw { message: output?.error ?? "The cell could not be changed." };
      return output ? { startByte: output.start_byte, endByte: output.end_byte, replacement: output.replacement } : null;
    },
    planTableEdit(source, start, end, edit) {
      const request = JSON.stringify({ start, end, ...edit });
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(request)];
      const status = withInputs(inputs, ([sp, sl, rp, rl]) => wasm.pkm_table_edit(sp, sl, rp, rl));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0 || output?.error) throw { message: output?.error ?? "The table could not be changed." };
      return output ? { startByte: output.start_byte, endByte: output.end_byte, replacement: output.replacement } : null;
    },
    resolveLink(paths, source, target) {
      const request = new TextEncoder().encode(JSON.stringify({ paths, source, target }));
      const status = withInputs([request], ([ptr, len]) => wasm.pkm_resolve_link(ptr, len));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0) throw { message: "The link could not be followed." };
      return output as LinkTarget | null;
    },
    planMoveLinks(notes, files, from, to) {
      const request = new TextEncoder().encode(JSON.stringify({ notes, files, from, to }));
      const status = withInputs([request], ([ptr, len]) => wasm.pkm_plan_move_links(ptr, len));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0) throw { message: "The move links could not be planned." };
      return output as LinkPlan;
    },
    planFolderLinks(notes, paths, from, to) {
      const request = new TextEncoder().encode(JSON.stringify({ notes, paths, from, to }));
      const status = withInputs([request], ([ptr, len]) => wasm.pkm_plan_folder_links(ptr, len));
      if (status !== 0) throw new Error("The folder links could not be planned.");
      return JSON.parse(new TextDecoder().decode(result())) as LinkPlan;
    },
    validFolderPath(path) {
      const bytes = new TextEncoder().encode(path);
      const status = withInputs([bytes], ([ptr, len]) => wasm.pkm_validate_folder_path(ptr, len));
      return status === 0 && new TextDecoder().decode(result()) === "true";
    },
    planBrokenLinks(notes, files, deleted, canvases = [], allPaths = []) {
      const request = new TextEncoder().encode(JSON.stringify({ notes, files, canvases, all_paths: allPaths, deleted }));
      const status = withInputs([request], ([ptr, len]) => wasm.pkm_plan_broken_links(ptr, len));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0) throw { message: "The broken links could not be planned." };
      return output as BrokenLink[];
    },
    async conflicts(paths) {
      const request = new TextEncoder().encode(JSON.stringify(paths));
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_conflicts", [request]);
      if (status !== 0) throw { message: "The conflict copies could not be listed." };
      return JSON.parse(text) as ConflictCopy[];
    },
    async compare(note, copy) {
      const inputs = [new TextEncoder().encode(note), new TextEncoder().encode(copy)];
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_compare", inputs);
      if (status !== 0) throw { message: "The versions could not be compared." };
      const output = JSON.parse(text) as { lines?: ComparedLine[]; unrelated?: boolean };
      return { lines: output.lines ?? null, unrelated: output.unrelated === true };
    },
    async kinship(note, copy) {
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_kinship", [note, copy]);
      if (status !== 0) throw { message: "The versions could not be compared." };
      return (JSON.parse(text) as { kinship: "related" | "unrelated" | "unknown" }).kinship;
    },
    async movedNote(copy, bytes, candidates) {
      const header = new TextEncoder().encode(JSON.stringify({
        copy, copy_len: bytes.length, candidates: candidates.map(([path, data]) => [path, data.length]),
      }));
      const joined = new Uint8Array(bytes.length + candidates.reduce((sum, [, data]) => sum + data.length, 0));
      joined.set(bytes);
      let at = bytes.length;
      for (const [, data] of candidates) {
        joined.set(data, at);
        at += data.length;
      }
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_moved_note", [header, joined]);
      if (status !== 0) throw { message: "The conflict copies could not be listed." };
      return (JSON.parse(text) as { moved_to: string | null }).moved_to;
    },
    planCanvasEdit(source, edit) {
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(JSON.stringify(edit))];
      const status = withInputs(inputs, ([sp, sl, rp, rl]) => wasm.pkm_canvas_edit(sp, sl, rp, rl));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0 || output?.error) throw { message: output?.message ?? "The card could not be changed." };
      return output ? { startByte: output.start_byte, endByte: output.end_byte, replacement: output.replacement } : null;
    },
    async mermaidModel(source, index) {
      const request = JSON.stringify(index === undefined ? {} : { index });
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(request)];
      const { call } = await loadMermaid();
      const [status, text] = call("pkm_mermaid_model", inputs);
      if (status !== 0) throw { message: "The mermaid model could not be read." };
      return JSON.parse(text);
    },
    async planMermaidEdit(source, index, operations) {
      const request = JSON.stringify({ index, operations });
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(request)];
      const { call } = await loadMermaid();
      const [status, text] = call("pkm_mermaid_edit", inputs);
      const output = JSON.parse(text);
      if (status !== 0 || output?.error) throw { message: output?.message ?? "The mermaid diagram could not be changed." };
      // The core speaks byte offsets in snake_case; the host writes camelCase patches.
      return {
        changed: output?.changed === true,
        patches: (output?.patches ?? []).map((patch: { start_byte: number; end_byte: number; replacement: string }) => ({
          startByte: patch.start_byte, endByte: patch.end_byte, replacement: patch.replacement,
        })),
      };
    },
    planCanvasChanges(source, changes) {
      const request = JSON.stringify({ ops: changes });
      const inputs = [new TextEncoder().encode(source), new TextEncoder().encode(request)];
      const status = withInputs(inputs, ([sp, sl, rp, rl]) => wasm.pkm_canvas_changes(sp, sl, rp, rl));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0 || output?.error) throw { message: output?.message ?? "The canvas could not be changed." };
      return output ? { startByte: output.start_byte, endByte: output.end_byte, replacement: output.replacement } : null;
    },
    drawingRead(path, source) {
      const inputs = [new TextEncoder().encode(path), new TextEncoder().encode(source)];
      const status = withInputs(inputs, ([pp, pl, sp, sl]) => wasm.pkm_drawing_read(pp, pl, sp, sl));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0 || output?.error) {
        throw { kind: "failed", code: output?.error ?? "invalid_request", message: output?.message ?? "The drawing could not be read." };
      }
      // The scene arrives as an object; hosts take it as JSON text.
      return { kind: output.kind, compressed: output.compressed, scene: JSON.stringify(output.scene) } as DrawingData;
    },
    drawingSave(path, source, scene) {
      const inputs = [new TextEncoder().encode(path), new TextEncoder().encode(source), new TextEncoder().encode(scene)];
      const status = withInputs(inputs, ([pp, pl, sp, sl, cp, cl]) => wasm.pkm_drawing_save(pp, pl, sp, sl, cp, cl));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0 || output?.error) {
        throw { kind: "failed", code: output?.error ?? "invalid_request", message: output?.message ?? "The drawing could not be saved." };
      }
      return output ? { startByte: output.start_byte, endByte: output.end_byte, replacement: output.replacement } : null;
    },
    drawingNew(path, scene) {
      const inputs = [new TextEncoder().encode(path), new TextEncoder().encode(scene)];
      const status = withInputs(inputs, ([pp, pl, sp, sl]) => wasm.pkm_drawing_new(pp, pl, sp, sl));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0 || output?.error) {
        throw { kind: "failed", code: output?.error ?? "invalid_request", message: output?.message ?? "The drawing could not be created." };
      }
      return output.text as string;
    },
    fileKind(path, head) {
      const inputs = [new TextEncoder().encode(path), head];
      const status = withInputs(inputs, ([pp, pl, hp, hl]) => wasm.pkm_file_kind(pp, pl, hp, hl));
      if (status !== 0) throw new Error("The path is not valid UTF-8.");
      return JSON.parse(ascii.decode(result())) as FileKind;
    },
    async planAttachment(request) {
      const body = new TextEncoder().encode(JSON.stringify({
        name: request.name, size: request.size, limit: request.limit ?? 64 * 1024 * 1024,
        app_json: request.appJson ?? null, folder: request.folder ?? null,
        note_path: request.notePath ?? null, taken: request.taken,
      }));
      // Loaded on first use: the planners live outside the size-capped
      // module (see loadAttachments).
      const attachments = await loadAttachments();
      const [status, bytes] = attachments.call("pkm_plan_attachment", [body]);
      const output = JSON.parse(ascii.decode(bytes));
      if (status !== 0 || output?.error) {
        throw { code: output?.error ?? "invalid_request", message: output?.message ?? "The import path could not be planned." };
      }
      return output as { path: string; embed: string };
    },
    async planFolderImport(taken, sources) {
      const body = new TextEncoder().encode(JSON.stringify({ taken, sources }));
      const attachments = await loadAttachments();
      const [status, bytes] = attachments.call("pkm_plan_folder_import", [body]);
      if (status !== 0) throw new Error("The folder import could not be planned.");
      return JSON.parse(ascii.decode(bytes)) as { copied: string[]; skipped: [string, string][] };
    },
    async dailyPath(date, settings) {
      const request = new TextEncoder().encode(JSON.stringify({ date, settings }));
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_daily_path", [request]);
      const output = JSON.parse(text);
      if (status !== 0) throw { code: output?.code ?? "daily_failed", message: output?.message ?? "The daily note path could not be made." };
      return output.path as string;
    },
    async dailyPlan(request) {
      const body = new TextEncoder().encode(JSON.stringify(request));
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_daily_plan", [body]);
      const output = JSON.parse(text);
      if (status !== 0) throw { code: output?.code ?? "daily_failed", message: output?.message ?? "The daily note could not be planned." };
      return output as { path: string; source: string; carried: number };
    },
    async dailyDates(settings, paths) {
      const request = new TextEncoder().encode(JSON.stringify({ settings, paths }));
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_daily_dates", [request]);
      const output = JSON.parse(text);
      if (status !== 0) throw { code: output?.code ?? "daily_failed", message: output?.message ?? "The daily notes could not be listed." };
      return output.notes as { date: string; path: string }[];
    },
    async objectTypes(typesJson) {
      const request = new TextEncoder().encode(JSON.stringify({ json: typesJson }));
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_object_types", [request]);
      const output = JSON.parse(text);
      if (status !== 0) throw { code: output?.code ?? "invalid_json", message: output?.message ?? "The object types could not be read." };
      return output as ObjectTypes;
    },
    async objectDefinitions(templates) {
      const sheets = await loadSheets();
      const request = new TextEncoder().encode(JSON.stringify({ templates }));
      const [status, bytes] = sheets.call("pkm_object_definitions", [request]);
      const output = JSON.parse(new TextDecoder().decode(bytes));
      if (status !== 0) throw { code: output?.code ?? "invalid_type", message: output?.error ?? "The object types could not be read." };
      return output as ObjectTypes;
    },
    async syncTemplate(current, before, next) {
      const sheets = await loadSheets();
      const request = new TextEncoder().encode(JSON.stringify({ current, before, next }));
      const [status, bytes] = sheets.call("pkm_sync_template", [request]);
      const output = JSON.parse(new TextDecoder().decode(bytes));
      if (status !== 0) throw { code: output?.code ?? "invalid_type", message: output?.error ?? "The template could not be synced." };
      return output.text as string;
    },
    async generatedTemplate(kind) {
      const sheets = await loadSheets();
      const request = new TextEncoder().encode(JSON.stringify(kind));
      const [status, bytes] = sheets.call("pkm_generated_template", [request]);
      const output = JSON.parse(new TextDecoder().decode(bytes));
      if (status !== 0) throw { code: output?.code ?? "invalid_type", message: output?.error ?? "The template could not be generated." };
      return output.text as string;
    },
    async plannedBase(kind) {
      const sheets = await loadSheets();
      const request = new TextEncoder().encode(JSON.stringify(kind));
      const [status, bytes] = sheets.call("pkm_planned_base", [request]);
      const output = JSON.parse(new TextDecoder().decode(bytes));
      if (status !== 0) throw { code: output?.code ?? "invalid_type", message: output?.error ?? "The base could not be planned." };
      return output.text as string;
    },
    async hasDefinition(source) {
      const sheets = await loadSheets();
      const request = new TextEncoder().encode(JSON.stringify({ source }));
      const [status, bytes] = sheets.call("pkm_has_definition", [request]);
      const output = JSON.parse(new TextDecoder().decode(bytes));
      if (status !== 0) throw { code: output?.code ?? "invalid_type", message: output?.error ?? "The template could not be read." };
      return output.has === true;
    },
    async createObject(request) {
      const input = new TextEncoder().encode(JSON.stringify(request));
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_create_object", [input]);
      const output = JSON.parse(text);
      if (status !== 0) throw { code: output?.code ?? "invalid_template", message: output?.message ?? "The object could not be planned." };
      return output as { path: string; source: string; base: { path: string; source: string } };
    },
    configPath(path) {
      const bytes = new TextEncoder().encode(path);
      const status = withInputs([bytes], ([ptr, len]) => wasm.pkm_config_path(ptr, len));
      if (status !== 0) {
        const output = JSON.parse(new TextDecoder().decode(result())) as { code?: string; message?: string };
        throw { code: output.code ?? "invalid_config_path", message: output.message ?? "The config path was refused." };
      }
    },
    pinnedPlan(json, op, path, position) {
      const request = new TextEncoder().encode(JSON.stringify({ json, op, path, position: position ?? null }));
      const status = withInputs([request], ([ptr, len]) => wasm.pkm_pinned_plan(ptr, len));
      const output = JSON.parse(new TextDecoder().decode(result()));
      if (status !== 0) throw { code: output?.code ?? "invalid_pinned", message: output?.message ?? "The pin list could not be read." };
      return (output.text ?? null) as string | null;
    },
    async notebook<T>(request: Record<string, unknown>): Promise<T> {
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_notebook", [new TextEncoder().encode(JSON.stringify(request))]);
      const output = JSON.parse(text);
      if (status !== 0) throw output;
      return output as T;
    },
    async seedPlan(today, objects = false, starterContent = true) {
      const bytes = new TextEncoder().encode(JSON.stringify({ today, objects, starter_content: starterContent }));
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_seed_plan", [bytes]);
      const output = JSON.parse(text) as { files?: { path: string; source: string }[]; code?: string; message?: string };
      if (status !== 0) {
        throw { code: output.code ?? "invalid_request", message: output.message ?? "The seed plan could not be made." };
      }
      if (!starterContent) return output.files ?? [];
      const hearth = await loadHearth();
      const [hearthStatus, hearthBytes] = hearth.call("pkm_hearth_seed_files", [new TextEncoder().encode(today)]);
      const hearthOutput = JSON.parse(ascii.decode(hearthBytes)) as { files?: { path: string; source: string }[]; code?: string };
      if (hearthStatus !== 0) {
        throw { code: hearthOutput.code ?? "invalid_hearth", message: "The Hearth seed files could not be made." };
      }
      return [...(output.files ?? []), ...(hearthOutput.files ?? [])];
    },
    async detectConventions(request) {
      const bytes = new TextEncoder().encode(JSON.stringify(request));
      const { call } = await loadWorkflows();
      const [status, text] = call("pkm_detect_conventions", [bytes]);
      const output = JSON.parse(text) as { code?: string; message?: string };
      if (status !== 0) {
        throw { code: output.code ?? "invalid_request", message: output.message ?? "The conventions could not be detected." };
      }
      return output as Conventions;
    },
  };
}

/** The lazily loaded import module: shared planner, nothing else. */
type ImportExports = {
  memory: WebAssembly.Memory;
  pkm_alloc(len: number): number;
  pkm_free(ptr: number, len: number): void;
  pkm_result_ptr(): number;
  pkm_result_len(): number;
  pkm_import_preview(a: number, b: number, c: number, d: number): number;
  pkm_import_prepare(a: number, b: number, c: number, d: number, e: number, f: number): number;
  pkm_import_report(a: number, b: number, c: number, d: number, e: number, f: number): number;
};

let importModule: Promise<ImportExports> | null = null;

/**
 * Loads `pkm_import.wasm` on first Preview/Run. The ABI is the plain
 * linear-memory shape of the other lazy modules, but the result is kept as
 * raw bytes: `[u32 LE json_len][JSON][byte blob]`, so note bytes never go
 * through JSON or base64.
 */
export function loadImport(url = wasmUrl("pkm_import.wasm")): Promise<{
  call(name: "pkm_import_preview" | "pkm_import_prepare" | "pkm_import_report", inputs: Uint8Array[]): [number, Uint8Array];
}> {
  importModule ??= (async () => {
    const { instance } = await WebAssembly.instantiateStreaming(fetch(url), {});
    return instance.exports as unknown as ImportExports;
  })();
  return importModule.then((iwasm) => ({
    call(name, inputs) {
      const allocations = inputs.map((bytes) => {
        const ptr = iwasm.pkm_alloc(bytes.length);
        new Uint8Array(iwasm.memory.buffer, ptr, bytes.length).set(bytes);
        return [ptr, bytes.length] as const;
      });
      let status: number;
      const args = allocations.flat();
      try {
        status = name === "pkm_import_prepare"
          ? iwasm.pkm_import_prepare(args[0], args[1], args[2], args[3], args[4], args[5])
          : name === "pkm_import_report"
            ? iwasm.pkm_import_report(args[0], args[1], args[2], args[3], args[4], args[5])
            : iwasm.pkm_import_preview(args[0], args[1], args[2], args[3]);
      } finally {
        for (const [ptr, len] of allocations) iwasm.pkm_free(ptr, len);
      }
      const output = new Uint8Array(
        iwasm.memory.buffer, iwasm.pkm_result_ptr(), iwasm.pkm_result_len(),
      ).slice();
      return [status, output] as [number, Uint8Array];
    },
  }));
}
