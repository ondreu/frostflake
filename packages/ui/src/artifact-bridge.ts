import { clickRefusal, type ClickRefusal } from "./artifact-gesture.ts";
import { findPaths, isThere, pathsOf, pathsThere } from "./vault-paths.ts";
import { undoPatches } from "./history.ts";
import { baseViews, rowsOf, someRows } from "./base-rows.ts";
import type { DailySettings, FolderEntry, NoteHost, Patch, PinnedEntry, SearchHit, VaultTask } from "./host";
import { APPEND_NOTE, type ArtifactAction, type ArtifactQuery, type ArtifactCapability } from "./artifact-permissions.ts";
import type { VaultManifest } from "./artifact-vault-api.ts";
import { capturedOf, lineWords, previewOf } from "./note-parts.ts";
import { withoutTaskWords } from "./tasks-model.ts";
import { nextKeptText, taskNotice } from "./task-actions.ts";
import { foldCompletion } from "./tasks-model.ts";
import { titleOf } from "./note-names.ts";
import { isDrawingPath } from "./drawing-model.ts";
import { isDrawing } from "./excalidraw.ts";
type VaultApiModule = typeof import("./artifact-vault-api.ts");

/** Limits are deliberately small: bridge replies are delivered into a live frame. */
export const ARTIFACT_BRIDGE_LIMITS = { requestBytes: 16_384, replyBytes: 64_000, rows: 50, linkedNotes: 50, noteLinks: 200, excerpt: 240 } as const;

/** Pieces of one task's words at most. */
const LINKED_WORDS = 20;
/** Leaves out the words of the last rows where they would make the answer too long; their text is there still. */
function fitting<Row extends { words?: unknown }>(rows: Row[]): Row[] {
  let size = new TextEncoder().encode(JSON.stringify(rows.map(({ words: _, ...row }) => row))).length + 1_000;
  return rows.map((row) => {
    if (!row.words) return row;
    size += new TextEncoder().encode(JSON.stringify(row.words)).length + 10;
    if (size <= ARTIFACT_BRIDGE_LIMITS.replyBytes) return row;
    const { words: _, ...rest } = row;
    return rest as Row;
  });
}

/** Supplied by ArtifactView only after the trusted source declares a valid manifest. */
export type VaultBridgeBinding = { manifest: VaultManifest; module: VaultApiModule };

export type ArtifactBridgeOptions = {
  host: NoteHost;
  vaultApi?: VaultBridgeBinding | (() => VaultBridgeBinding | undefined);
  artifactId: string;
  contentHash: string;
  vaultKey: string;
  canWrite: () => boolean | Promise<boolean>;
  hasPermission: (capability: ArtifactCapability) => boolean;
  /** Called only when the named permission has not yet been granted. Caller should record a grant on acceptance. */
  approveAction: (capability: ArtifactCapability, summary: string) => Promise<boolean>;
  /** Recent notes are supplied by the workspace, never by an artifact path. */
  recentNotes?: () => Promise<{ path: string; title: string }[]>;
  /** Locally tracked open frequency, never persisted to the vault or returned as raw paths. */
  frequentNotes?: readonly string[];
  /** Snapshot of the note the user currently selected in the workspace. */
  selectedNotePath?: string;
  /** Opens a path selected by the host from a token returned by a query. */
  openNote?: (path: string) => Promise<void> | void;
  /** Workspace-owned destinations; guests only request these with a gesture. */
  onOpenTasks?: () => Promise<void> | void;
  onVaultChanged?: () => void;
  /** Called after a successful action with an undo token (if available) and the action it reverses. */
  onUndoAvailable?: (undo: () => Promise<unknown>, action: ArtifactAction) => void;
  today?: () => string;
  dailySettings?: () => DailySettings;
};

export type ArtifactBridgeContext = { trustedGesture: boolean; /** Why there is no click, for the answer. */ refusal?: ClickRefusal };
export type ArtifactBridgeMessage = { id?: string | number; type: "query" | "action"; name: string; args?: Record<string, unknown> };
export type ArtifactBridgeReply = { id?: string | number; ok: true; data: unknown } | { id?: string | number; ok: false; error: string };

/** The user said no, or was not asked again after a no. */
/** Word for word: cards, also those already in vaults, compare it. */
const NOT_ALLOWED = "Permission denied.";

const queryNames = new Set<ArtifactQuery>([
  "tasks", "search", "recent-notes", "frequent-notes", "pinned-notes", "selected-note", "daily-note", "frontmatter", "base",
  "daily-notes", "due-days", "done-days", "note-links", "checkboxes", "note-preview", "resurface-note",
  "daily-properties", "csv-rows",
]);
const actionNames = new Set<ArtifactAction>([
  "append-daily", "append-note", "toggle-task", "create-from-template", "open-note", "open-daily", "create-daily", "capture-inbox",
  "open-tasks", "set-daily-property", "upsert-csv-row",
]);
const enc = new TextEncoder();
const bytes = (value: unknown) => enc.encode(JSON.stringify(value)).length;
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const boundedString = (value: unknown, max: number) => typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
const pathVisible = (path: string) => !path.split("/").some((part) => part.startsWith("."));
const isNotePath = (path: string) => pathVisible(path) && !path.startsWith("/") && !path.includes("\\")
  && path.split("/").every((part) => part !== "" && part !== "." && part !== "..") && /\.md$/i.test(path);
const clip = (value: string, limit: number) => value.length > limit ? value.slice(0, limit) : value;
/** A captured note is called what its first line says; two with the same words are told apart by their files. */
async function captureTitle(host: NoteHost, text: string, createdAt: string): Promise<string> {
  return await lineWords(host, (await capturedOf(host, text)).lead) || `Capture ${createdAt.slice(0, 10)}`;
}
/** Characters that would show a question in another order or on another line. */
const MISLEADING = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;
/** A line as the question shows it: a task is called a task, not written as "- [ ]". */
function plainLine(line: string): string {
  const [, task, item] = /^\s*[-*+]\s+(?:\[.\]\s+(.+)|(.+))$/.exec(line) ?? [];
  const said = (task ?? item ?? line).trim();
  return `${task ? "the task " : ""}“${said.length > 200 ? `${clip(said, 200)}…` : said}”`;
}
/** Host failures are shaped objects, not Error instances. Keep the message
 *  the host already wrote instead of hiding it behind a generic sentence. */
export function bridgeErrorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object") {
    const shaped = error as { message?: unknown; code?: unknown };
    if (typeof shaped.message === "string" && shaped.message) return shaped.message;
    if (typeof shaped.code === "string" && shaped.code) return shaped.code;
  }
  return "Bridge request failed.";
}
function localDate(): string {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The same day `months` earlier, or a week earlier for 0; a shorter month ends on its last day. */
function earlierDay(today: string, months: number): string {
  const [year, month, day] = today.split("-").map(Number);
  if (!months) return new Date(Date.UTC(year, month - 1, day - 7)).toISOString().slice(0, 10);
  const last = new Date(Date.UTC(year, month - months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 - months, Math.min(day, last))).toISOString().slice(0, 10);
}
/** A small stable hash, only for ordering. */
function mix(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return hash >>> 0;
}

function safeHit(hit: SearchHit) { return { title: clip(hit.title, 160), excerpt: clip(hit.excerpt, ARTIFACT_BRIDGE_LIMITS.excerpt) }; }
function safeTask(task: VaultTask, token: string, note: { token: string; title: string } | null, words: object) {
  return { token, note, ...words, text: clip(task.text, 500), status: task.status, due: task.due ?? null, priority: task.priority ?? null };
}
function randomToken(): string {
  const data = new Uint8Array(16);
  if (!globalThis.crypto?.getRandomValues) throw new Error("Secure bridge tokens are unavailable.");
  globalThis.crypto.getRandomValues(data);
  return [...data].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function safeNoteTitle(path: string) { return clip(titleOf(path) ?? (path.split("/").pop() ?? path).replace(/\.md$/i, ""), 160); }

/**
 * Creates a per-frame bridge. Task tokens live only for this dispatcher and
 * resolve to core-produced task records; artifact messages never carry paths
 * or byte ranges for writes.
 */
export function createArtifactBridge(options: ArtifactBridgeOptions) {
  /** A note's first lines as words, without what only the app reads of a task. */
  const beginning = async (source: string, title: string, limit?: number, lines?: number) => {
    const filter = await options.host.taskFilter?.() ?? "#task";
    return withoutTaskWords(await previewOf(options.host, source, title, limit, lines), filter);
  };
  /** Each with the query that named it, and `plain` for a checkbox that is not one of the vault's tasks. */
  const taskTokens = new Map<string, { task: VaultTask; source: ArtifactCapability; plain: boolean }>();
  const noteTokens = new Map<string, { path: string; source: ArtifactCapability }>();

  function vaultBinding(): VaultBridgeBinding | undefined {
    return typeof options.vaultApi === "function" ? options.vaultApi() : options.vaultApi;
  }
  // A link in a task's words: it opens its note on a press and is no token for reading it.
  const linkTokens = new Map<string, { from: string; target: string; source: ArtifactCapability }>();
  /** The words of a task that holds Markdown as a reader sees them, in pieces. Where a link leads is looked up when it is pressed. */
  async function wordsIn(task: Pick<VaultTask, "path" | "text" | "title">, source: ArtifactCapability): Promise<{ words?: { text: string; token?: string }[] }> {
    if (task.title === undefined || task.title === task.text) return {};
    const { taskPieces } = await import("./task-words.ts");
    const all = await taskPieces(options.host, task.path, clip(task.text, 500));
    // Of a line full of links the first lead somewhere; the rest stays words.
    const pieces = all.length <= LINKED_WORDS ? all : [...all.slice(0, LINKED_WORDS - 1), { text: all.slice(LINKED_WORDS - 1).map(({ text }) => text).join("") }];
    return pieces.length ? { words: pieces.map(({ text, target }) => {
      if (!target) return { text };
      const token = randomToken(); linkTokens.set(token, { from: task.path, target, source });
      if (linkTokens.size > ARTIFACT_BRIDGE_LIMITS.rows * LINKED_WORDS) linkTokens.delete(linkTokens.keys().next().value!);
      return { text, token };
    }) } : {};
  }
  function rememberNote(path: string, source: ArtifactCapability) {
    if (!isNotePath(path)) throw new Error("This note is unavailable.");
    const token = randomToken(); noteTokens.set(token, { path, source });
    if (noteTokens.size > ARTIFACT_BRIDGE_LIMITS.rows * 4) noteTokens.delete(noteTokens.keys().next().value!);
    return token;
  }

  async function allowed(capability: ArtifactCapability, summary: string): Promise<boolean> {
    if (options.hasPermission(capability)) return true;
    if (!await options.approveAction(capability, summary)) return false;
    return options.hasPermission(capability);
  }
  function vaultChanged() { try { options.onVaultChanged?.(); } catch { /* a notification cannot turn a completed write into a failure */ } }
  function offerUndo(undo: () => Promise<unknown>, action: ArtifactAction) { try { options.onUndoAvailable?.(undo, action); } catch { /* writes remain successful if the UI cannot show Undo */ } }
  function rememberTask(task: VaultTask, source: ArtifactCapability = "vault:query:tasks", plain = false) {
    const token = randomToken(); taskTokens.set(token, { task, source, plain });
    // Keep only the most recent query's useful bounded working set.
    if (taskTokens.size > ARTIFACT_BRIDGE_LIMITS.rows) taskTokens.delete(taskTokens.keys().next().value!);
    return token;
  }
  async function todayEntry() {
    if (!options.host.listDailyNotes) throw new Error("Daily notes are unavailable.");
    const today = options.today?.() ?? localDate();
    const page = await options.host.listDailyNotes(undefined, 20, options.dailySettings?.());
    const notes = page.notes.filter((note) => note.date === today && isNotePath(note.path));
    const available = await pathsThere(options.host, notes.map((note) => note.path));
    return notes.find((note) => available.has(note.path)) ?? null;
  }
  /** The daily notes from `from` on, newest first. A host gives at most 100 at a time. */
  async function dailySince(from: string) {
    const notes: { path: string; date: string }[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 100; pages++) {
      const page = await options.host.listDailyNotes!(cursor, 100, options.dailySettings?.());
      notes.push(...page.notes);
      if (!page.next || !page.notes.length || page.notes[page.notes.length - 1].date < from) break;
      cursor = page.next;
    }
    return notes;
  }
  function days(args: Record<string, unknown>): { from: string; to: string } {
    const from = boundedString(args.from, 10), to = boundedString(args.to, 10);
    if (!from || !to || !DAY.test(from) || !DAY.test(to) || from > to) throw new Error("A valid date range is required.");
    return { from, to };
  }
  async function safeRecent(source: (() => Promise<{ path: string; title: string }[]>) | undefined, capability: ArtifactCapability) {
    if (!source) throw new Error("This notes list is unavailable.");
    const notes = await source();
    const available = await pathsThere(options.host, notes.map((note) => note.path));
    return notes.filter((note) => isNotePath(note.path) && available.has(note.path)).slice(0, ARTIFACT_BRIDGE_LIMITS.rows)
      .map((note) => ({ token: rememberNote(note.path, capability), title: clip(note.title, 160) }));
  }
  /**
   * Notes worth another look: daily notes from the same day a year, a month or
   * a week ago, then the other notes in an order that changes once a day.
   * Works from the file list alone and opens nothing.
   */
  async function resurfaceOrder(): Promise<{ picks: { path: string; reason: string | null }[]; total: number }> {
    const today = options.today?.() ?? localDate();
    const recent = new Set((await options.recentNotes?.() ?? []).slice(0, 12).map((note) => note.path));
    // Of a large vault some notes from all over it, others each day.
    const [{ paths: found, total }] = await findPaths(options.host, [{ endings: [".md"], spread: mix(today) }]);
    const paths = found.filter(isNotePath);
    const daily = options.host.listDailyNotes ? await dailySince(earlierDay(today, 12)).catch(() => []) : [];
    const available = await pathsThere(options.host, daily.map((note) => note.path));
    const dailyPaths = new Set(daily.map((note) => note.path));
    const picks = ([["year", 12], ["month", 1], ["week", 0]] as const).flatMap(([reason, months]) => {
      const day = earlierDay(today, months);
      const note = daily.find((entry) => entry.date === day && isNotePath(entry.path) && available.has(entry.path));
      return note ? [{ path: note.path, reason: reason as string | null }] : [];
    });
    const rest = paths.filter((path) => !dailyPaths.has(path) && !recent.has(path) && !/(?:^|\/)templates?\//i.test(path))
      .map((path) => ({ path, order: mix(`${today}:${path}`) })).sort((a, b) => a.order - b.order || a.path.localeCompare(b.path));
    const all = [...picks, ...rest.map(({ path }) => ({ path, reason: null }))];
    return { picks: all, total: all.length + total - found.length };
  }
  async function query(name: ArtifactQuery, args: Record<string, unknown>) {
    const capability: ArtifactCapability = `vault:query:${name}`;
    if (name === "daily-properties" || name === "csv-rows") {
      const api = vaultBinding();
      if (!api) throw new Error("The artifact declares no vault data scope.");
      const summary = name === "daily-properties"
        ? "Allow this artifact to read declared properties from your daily notes?"
        : "Allow this artifact to read declared columns from its CSV attachment?";
      if (!await allowed(capability, summary)) throw new Error(NOT_ALLOWED);
      const settings = { folder: "Daily", format: "YYYY-MM-DD", template: null, carryOver: false,
        ...(options.dailySettings?.() ?? {}) };
      return name === "daily-properties"
        ? api.module.queryDailyProperties(options.host, api.manifest, args, settings)
        : api.module.queryCsvRows(options.host, api.manifest, args);
    }
    if (name === "tasks") {
      if (!options.host.queryTasks) throw new Error("Task queries are unavailable.");
      const source = boundedString(args.query, 2_000);
      if (!source) throw new Error("A task query is required.");
      if (!await allowed(capability, "Allow this artifact to query tasks?")) throw new Error(NOT_ALLOWED);
      const result = await options.host.queryTasks(source, options.today?.());
      return fitting(await Promise.all(result.tasks.slice(0, ARTIFACT_BRIDGE_LIMITS.rows).map(async (task) => safeTask(task, rememberTask(task),
        isNotePath(task.path) ? { token: rememberNote(task.path, capability), title: safeNoteTitle(task.path) } : null, await wordsIn(task, capability)) as ReturnType<typeof safeTask> & { words?: unknown })));
    }
    if (name === "search") {
      const text = boundedString(args.text, 300);
      if (!text) throw new Error("Search text is required.");
      if (!await allowed(capability, "Allow this artifact to search notes?")) throw new Error(NOT_ALLOWED);
      const result = await options.host.search(text, null, null);
      return result.hits.filter((hit) => pathVisible(hit.path)).slice(0, ARTIFACT_BRIDGE_LIMITS.rows).map((hit) => {
        const token = rememberNote(hit.path, capability); return { token, ...safeHit(hit) };
      });
    }
    if (name === "recent-notes") {
      if (!options.recentNotes) throw new Error("Recent notes are unavailable.");
      if (!await allowed(capability, "Allow this artifact to query recent notes?")) throw new Error(NOT_ALLOWED);
      return safeRecent(options.recentNotes, capability);
    }
    if (name === "frequent-notes") {
      if (!options.frequentNotes) throw new Error("Frequent notes are unavailable.");
      if (!await allowed(capability, "Allow this artifact to query frequent notes?")) throw new Error(NOT_ALLOWED);
      const available = await pathsThere(options.host, options.frequentNotes);
      return options.frequentNotes.filter((path) => isNotePath(path) && available.has(path)).slice(0, ARTIFACT_BRIDGE_LIMITS.rows).map((path) => ({
        token: rememberNote(path, capability), title: safeNoteTitle(path),
      }));
    }
    if (name === "pinned-notes") {
      if (!options.host.listPinned) throw new Error("Pinned notes are unavailable.");
      if (!await allowed(capability, "Allow this artifact to query pinned notes?")) throw new Error(NOT_ALLOWED);
      const pinned = await options.host.listPinned();
      const available = await pathsThere(options.host, pinned.map((pin) => pin.path));
      return pinned.filter((pin) => !pin.missing && isNotePath(pin.path) && available.has(pin.path)).slice(0, ARTIFACT_BRIDGE_LIMITS.rows)
        .map((pin) => ({ token: rememberNote(pin.path, capability), title: safeNoteTitle(pin.path) }));
    }
    if (name === "selected-note") {
      const path = options.selectedNotePath;
      if (!path || !isNotePath(path)) return null;
      if (!await allowed(capability, "Allow this artifact to query the selected note?")) throw new Error(NOT_ALLOWED);
      if (!await isThere(options.host, path)) return null;
      return { token: rememberNote(path, capability), title: safeNoteTitle(path) };
    }
    if (name === "daily-note") {
      if (!options.host.listDailyNotes) throw new Error("Daily notes are unavailable.");
      if (!await allowed(capability, "Allow this artifact to preview today's daily note?")) throw new Error(NOT_ALLOWED);
      const entry = await todayEntry();
      const day = options.today?.() ?? localDate();
      if (!entry) return { exists: false, day, title: "Today's daily note" };
      const note = await options.host.readNote(entry.path);
      const preview = await beginning(note.source, "", ARTIFACT_BRIDGE_LIMITS.excerpt, 1);
      return { exists: true, day, token: rememberNote(entry.path, capability), title: safeNoteTitle(entry.path), preview };
    }
    if (name === "daily-notes") {
      if (!options.host.listDailyNotes) throw new Error("Daily notes are unavailable.");
      const { from, to } = days(args);
      if (!await allowed(capability, "Allow this artifact to see which days have a daily note?")) throw new Error(NOT_ALLOWED);
      const notes = await dailySince(from);
      const available = await pathsThere(options.host, notes.map((note) => note.path));
      return notes.filter((note) => note.date >= from && note.date <= to && isNotePath(note.path) && available.has(note.path))
        .slice(0, ARTIFACT_BRIDGE_LIMITS.rows).map((note) => ({ day: note.date, token: rememberNote(note.path, capability) }));
    }
    if (name === "due-days") {
      if (!options.host.queryTasks) throw new Error("Task queries are unavailable.");
      const { from, to } = days(args);
      if (!await allowed(capability, "Allow this artifact to see on which days tasks are due?")) throw new Error(NOT_ALLOWED);
      const found = await options.host.queryTasks(`not done\ndue on or after ${from}\ndue on or before ${to}`, options.today?.());
      const counts = new Map<string, number>();
      for (const { due } of found.tasks) if (due) counts.set(due, (counts.get(due) ?? 0) + 1);
      return [...counts].sort(([a], [b]) => a < b ? -1 : 1).slice(0, 400).map(([day, count]) => ({ day, count }));
    }
    if (name === "done-days") {
      if (!options.host.queryTasks) throw new Error("Task queries are unavailable.");
      const { from, to } = days(args);
      if (!await allowed(capability, "Allow this artifact to see how many tasks you finished each day?")) throw new Error(NOT_ALLOWED);
      const found = await options.host.queryTasks(`done\ndone on or after ${from}\ndone on or before ${to}`, options.today?.());
      const counts = new Map<string, number>();
      for (const { completion } of found.tasks) if (completion) counts.set(completion, (counts.get(completion) ?? 0) + 1);
      return [...counts].sort(([a], [b]) => a < b ? -1 : 1).slice(0, 400).map(([day, count]) => ({ day, count }));
    }
    if (name === "note-links") {
      const tokens = args.tokens;
      if (!Array.isArray(tokens) || tokens.length > ARTIFACT_BRIDGE_LIMITS.linkedNotes || tokens.some((token) => !boundedString(token, 64))) {
        throw new Error(`Name up to ${ARTIFACT_BRIDGE_LIMITS.linkedNotes} notes by their tokens.`);
      }
      // Only among notes this page was given, and only while it may still see them.
      const chosen = new Map<string, string>();
      for (const token of tokens as string[]) {
        const note = noteTokens.get(token);
        if (!note || !options.hasPermission(note.source)) throw new Error("Choose a note from a query permission that is still enabled.");
        if (!chosen.has(note.path)) chosen.set(note.path, token);
      }
      if (!await allowed(capability, "Allow this artifact to see which of its notes link to each other?")) throw new Error(NOT_ALLOWED);
      const { linksAmong } = await import("./note-links.ts");
      return (await linksAmong(options.host, [...chosen.keys()])).slice(0, ARTIFACT_BRIDGE_LIMITS.noteLinks)
        .map(({ from, to }) => ({ from: chosen.get(from)!, to: chosen.get(to)! }));
    }
    if (name === "checkboxes") {
      const { noteTasks, taskFilter } = options.host;
      if (!noteTasks) throw new Error("Checkboxes are unavailable.");
      const path = options.selectedNotePath;
      if (!path || !isNotePath(path)) return null;
      if (!await allowed(capability, "Allow this artifact to read the checkboxes of the chosen note?")) throw new Error(NOT_ALLOWED);
      if (!await isThere(options.host, path)) return null;
      const { source, revision } = await options.host.readNote(path);
      const [all, filter] = await Promise.all([noteTasks.call(options.host, source, path, ""), taskFilter?.call(options.host) ?? ""]);
      // A task of the vault is completed like everywhere else; any other checkbox only gets its mark.
      const tasks = filter ? new Map((await noteTasks.call(options.host, source, path, filter)).map((task) => [task.start_byte, task])) : null;
      const boxes = all.filter((task) => !task.object).sort((a, b) => a.start_byte - b.start_byte)
        .map((task) => ({ task: { ...task, revision }, done: task.status === "done" || task.status === "cancelled" }));
      const open = boxes.filter(({ done }) => !done), ticked = boxes.filter(({ done }) => done);
      const shown = [...open, ...ticked].slice(0, ARTIFACT_BRIDGE_LIMITS.rows);
      return { token: rememberNote(path, capability), title: safeNoteTitle(path), open: open.length, done: ticked.length,
        items: fitting(await Promise.all(shown.map(async ({ task, done }) => ({ token: rememberTask(task, capability, tasks !== null && !tasks.has(task.start_byte)), text: clip((tasks?.get(task.start_byte) ?? task).text, 500), done,
          ...await wordsIn(tasks?.get(task.start_byte) ?? task, capability) })))) };
    }
    if (name === "note-preview") {
      const token = boundedString(args.token, 64);
      const note = token ? noteTokens.get(token) : undefined;
      if (!note || !options.hasPermission(note.source)) throw new Error("Choose a note from a query permission that is still enabled.");
      if (!await allowed(capability, "Allow this artifact to read the first lines of its notes?")) throw new Error(NOT_ALLOWED);
      const title = safeNoteTitle(note.path);
      return { title, text: await beginning((await options.host.readNote(note.path)).source, title) };
    }
    if (name === "resurface-note") {
      const skip = args.skip === undefined ? 0 : args.skip;
      if (typeof skip !== "number" || !Number.isInteger(skip) || skip < 0 || skip > 10_000) throw new Error("Invalid position.");
      if (!await allowed(capability, "Allow this artifact to pick an older note from your vault?")) throw new Error(NOT_ALLOWED);
      const { picks, total } = await resurfaceOrder();
      if (!picks.length) return null;
      const pick = picks[skip % picks.length];
      return { token: rememberNote(pick.path, capability), title: safeNoteTitle(pick.path), reason: pick.reason, total };
    }
    if (name === "frontmatter") {
      const token = boundedString(args.token, 64);
      const note = token ? noteTokens.get(token) : undefined;
      if (!note || !options.hasPermission(note.source)) throw new Error("Choose a note from a query permission that is still enabled.");
      if (!await allowed(capability, "Allow this artifact to read note properties?")) throw new Error(NOT_ALLOWED);
      const snapshot = await options.host.readNote(note.path);
      const properties = await options.host.properties(snapshot.source);
      return Object.fromEntries((properties.properties ?? []).slice(0, 40).map(([key, value]) => [clip(key, 100), value]));
    }
    // Bases are selected from host-listed paths. No arbitrary path or hidden file is accepted.
    const baseName = boundedString(args.name, 240);
    const rawView = args.view === undefined || args.view === "" ? 0 : args.view;
    if (!baseName) throw new Error("A named base is required.");
    if (!/\.base$/i.test(baseName) || !pathVisible(baseName)) throw new Error("That base is unavailable.");
    const byName = typeof rawView === "string" ? boundedString(rawView, 200) : null;
    if (!byName && (typeof rawView !== "number" || !Number.isInteger(rawView) || rawView < 0 || rawView >= 20)) throw new Error("Give view as its name, or its number from 0.");
    if (!await allowed(capability, "Allow this artifact to query a named Base view?")) throw new Error(NOT_ALLOWED);
    if (!await isThere(options.host, baseName)) {
      throw new Error("That base is unavailable.");
    }
    let at = byName ? 0 : rawView as number;
    if (byName) {
      const { views } = await baseViews(options.host, baseName);
      at = views.findIndex((entry) => entry.name === byName);
      if (at < 0) throw new Error(`This base has no view “${byName}”. Its views are: ${views.map((entry) => clip(entry.name, 100)).join(", ")}.`);
    }
    const result = await someRows(options.host, baseName, ARTIFACT_BRIDGE_LIMITS.rows, { view: at });
    return { columns: result.columns.slice(0, 30).map(({ id, name: label }) => ({ id: clip(id, 100), name: clip(label, 100) })),
      rows: rowsOf(result).slice(0, ARTIFACT_BRIDGE_LIMITS.rows).map((row) => ({
        // A note can be opened with the user's press; any other file only has its name.
        token: isNotePath(row.path) ? rememberNote(row.path, capability) : null,
        title: safeNoteTitle(row.path), name: row.path.split("/").pop() ?? "", cells: row.cells.slice(0, 30),
      })) };
  }

  /** The note a page means: by the token of a query, by its path, or by a name only one note has. */
  async function namedNote(args: Record<string, unknown>): Promise<string> {
    if (args.token !== undefined) {
      const token = boundedString(args.token, 64), note = token ? noteTokens.get(token) : undefined;
      if (!note || args.note !== undefined || !options.hasPermission(note.source)) throw new Error("Give note, or the token of a note from a query of this page.");
      return note.path;
    }
    const name = boundedString(args.note, 1_000)?.replace(/\.md$/i, "").normalize("NFC").toLowerCase();
    if (!name) throw new Error("Give note: the path or the name of a note.");
    const notes = (await pathsOf(options.host, { names: [name] })).filter(isNotePath).map((path) => ({ path, plain: path.replace(/\.md$/i, "").normalize("NFC").toLowerCase() }));
    const exact = notes.filter(({ plain }) => plain === name);
    const found = exact.length ? exact : name.includes("/") ? [] : notes.filter(({ plain }) => plain.split("/").pop() === name);
    if (!found.length) throw new Error(`There is no note “${clip(String(args.note), 160)}”. It may have been renamed or moved.`);
    if (found.length > 1) throw new Error(`More than one note is called “${clip(String(args.note), 160)}”. Give the whole path.`);
    return found[0].path;
  }

  async function act(name: ArtifactAction, args: Record<string, unknown>, context: ArtifactBridgeContext) {
    if (!context?.trustedGesture) throw new Error(clickRefusal(`action.${name}`, context?.refusal));
    const capability: ArtifactCapability = `vault:action:${name}`;
    if (name === "set-daily-property" || name === "upsert-csv-row") {
      const api = vaultBinding();
      if (!api) throw new Error("The artifact declares no vault data scope.");
      const summary = name === "set-daily-property"
        ? "Allow this artifact to set one declared property on a daily note?"
        : "Allow this artifact to add or update one keyed CSV row?";
      if (!await allowed(capability, summary)) throw new Error(NOT_ALLOWED);
      const settings = { folder: "Daily", format: "YYYY-MM-DD", template: null, carryOver: false,
        ...(options.dailySettings?.() ?? {}) };
      const result = name === "set-daily-property"
        ? await api.module.setDailyProperty(options.host, api.manifest, args, settings)
        : await api.module.upsertCsvRow(options.host, api.manifest, args);
      const { undo, ...data } = result;
      if (undo) offerUndo(async () => { const undone = await undo(); vaultChanged(); return undone; }, name);
      vaultChanged();
      return data;
    }
    if (name === "open-tasks") {
      if (!options.onOpenTasks) throw new Error("Tasks are unavailable.");
      if (!await allowed(capability, "Allow this artifact to open Tasks?")) throw new Error(NOT_ALLOWED);
      await options.onOpenTasks();
      return { opened: true };
    }
    if (name === "open-note") {
      const token = boundedString(args.token, 64), link = token ? linkTokens.get(token) : undefined;
      let note = token ? noteTokens.get(token) : undefined;
      if (link && options.hasPermission(link.source)) {
        if (!await allowed(capability, "Allow this card to open the note you choose?")) throw new Error(NOT_ALLOWED);
        const path = (await options.host.resolveLink(link.from, link.target))?.path;
        if (!path || !isNotePath(path) || !await isThere(options.host, path)) throw new Error("There is no note with this name yet.");
        note = { path, source: link.source };
      }
      if (!note || !options.hasPermission(note.source) || !isNotePath(note.path) || !options.openNote) throw new Error("frostflake.action.openNote() was refused: this token is not from a query of this page. Pass { token } as a query such as tasks, search or recentNotes returned it (for a task: task.note.token). A path or a title is not a token.");
      if (!await allowed(capability, "Allow this card to open the note you choose?")) throw new Error(NOT_ALLOWED);
      await options.host.readNote(note.path);
      await options.openNote(note.path);
      return { opened: true, title: safeNoteTitle(note.path) };
    }
    if (name === "open-daily") {
      if (!options.openNote) throw new Error("Note navigation is unavailable.");
      if (!await allowed(capability, "Allow this artifact to open today's daily note?")) throw new Error(NOT_ALLOWED);
      const entry = await todayEntry();
      if (!entry) throw new Error("Today's daily note does not exist yet.");
      await options.host.readNote(entry.path);
      await options.openNote(entry.path);
      return { opened: true, title: safeNoteTitle(entry.path) };
    }
    if (name === "create-daily") {
      if (!options.host.dailyNote || !options.openNote) throw new Error("Daily notes are unavailable.");
      if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
      if (!await allowed(capability, "Allow this artifact to create today's configured daily note?")) throw new Error(NOT_ALLOWED);
      if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
      const created = await options.host.dailyNote(options.today?.() ?? localDate(), options.dailySettings?.());
      const note = await options.host.readNote(created.path);
      await options.openNote(created.path);
      if (created.created) vaultChanged();
      return { created: created.created, title: safeNoteTitle(note.path), undoAvailable: false };
    }
    if (name === "capture-inbox") {
      const text = boundedString(args.text, 4_000)?.trim();
      if (!text || !options.host.captureNote) {
        throw new Error("Inbox capture is unavailable or empty.");
      }
      if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
      if (!await allowed(capability, `Allow this artifact to capture “${clip(text, 120)}” in the Inbox?`)) throw new Error(NOT_ALLOWED);
      if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
      const title = await captureTitle(options.host, text, new Date().toISOString());
      // The same capture as everywhere else, so the vault's own Inbox rule holds for it.
      const { path, revision: written } = await options.host.captureNote({ title, body: text, source: "hearth" });
      vaultChanged();
      const { deleteNote } = options.host;
      // Only the text the artifact wrote goes back: another window may have changed it since.
      const revision = written && deleteNote && await options.host.readNote(path).then((note) => note.revision === written, () => false) ? written : null;
      if (deleteNote && revision) {
        offerUndo(async () => {
          const undone = await deleteNote.call(options.host, { path, expectedRevision: revision });
          vaultChanged();
          return undone;
        }, name);
      }
      return { captured: true, inboxFiled: true, token: rememberNote(path, capability), title: clip(title, 160),
        undoAvailable: !!(options.onUndoAvailable && revision) };
    }
    if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
    if (name === "toggle-task") {
      const token = boundedString(args.token, 64), known = token ? taskTokens.get(token) : undefined, task = known?.task;
      if (!options.hasPermission(known?.source ?? "vault:query:tasks")) {
        taskTokens.clear();
        throw new Error("The task query permission is no longer enabled.");
      }
      if (!task || !options.host.planTaskEdit && !options.host.planTaskCompletion) throw new Error("Choose a task returned by the tasks query.");
      const current = await options.host.readNote(task.path);
      if (current.revision !== task.revision) throw new Error("Task changed; query tasks again.");
      const done = task.status !== "done" && task.status !== "cancelled", today = options.today?.() ?? localDate();
      // The completion every surface shares: a repeating task also gets its
      // next occurrence. Hosts without that planner only change the status.
      const mark = known!.plain && !!options.host.planTaskEdit;
      const wire = !mark && options.host.planTaskCompletion ? await options.host.planTaskCompletion(current.source, task, done, today) : null;
      const patch = mark ? await options.host.planTaskEdit!(current.source, task, { kind: "check", done }) : options.host.planTaskCompletion
        ? wire && foldCompletion({ startByte: wire.startByte, endByte: wire.endByte, replacement: wire.replacement }, wire.nextLine, current.source)[0]
        : await options.host.planTaskEdit!(current.source, task, { kind: "status", status: done ? "done" : "open", today });
      if (!patch) return { changed: false };
      if (!await allowed(capability, `Allow this artifact to toggle “${clip(task.text, 120)}”?`)) throw new Error(NOT_ALLOWED);
      if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
      const saved = await options.host.editNote({ path: task.path, revision: current.revision, patches: [patch] });
      const [inverse] = undoPatches(current.source, [patch], saved.source);
      offerUndo(async () => {
        const undone = await options.host.editNote({ path: saved.path, revision: saved.revision, patches: [inverse] });
        vaultChanged();
        return undone;
      }, name);
      vaultChanged();
      if (wire?.nextKept) taskNotice({ text: nextKeptText() });
      return { changed: true };
    }
    if (name === "append-daily" || name === "append-note") {
      const line = boundedString(args.line, 500), plan = options.host.planArtifactDailyAppend;
      if (!line || !line.trim() || /[\r\n]/.test(line) || MISLEADING.test(line.replaceAll("\t", " ")) || !plan || name === "append-daily" && !options.host.dailyNote) throw new Error("A single line of text is required.");
      const named = name === "append-note" ? await namedNote(args) : null;
      const writable = async () => { if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only."); };
      // What cannot work is said before the user is asked.
      const fits = (source: string) => { if (named && (isDrawingPath(named) || isDrawing(source))) throw new Error("That note is a drawing. Choose another one."); };
      if (named) {
        if (MISLEADING.test(named)) throw new Error("That note's name has characters a card cannot use.");
        await writable();
        fits((await options.host.readNote(named)).source);
      }
      if (!await (named
        ? allowed(`${APPEND_NOTE}${named}`, `Allow this card to add lines to the note “${named.replace(/\.md$/i, "")}”? The first one is ${plainLine(line)}.`)
        : allowed(capability, `Allow this artifact to append “${clip(line, 120)}” to today's daily note?`))) throw new Error(NOT_ALLOWED);
      await writable();
      const path = named ?? (await options.host.dailyNote!(options.today?.() ?? localDate(), options.dailySettings?.())).path;
      const current = await options.host.readNote(path);
      fits(current.source);
      const patch = await plan.call(options.host, current.source, line);
      const saved = await options.host.editNote({ path, revision: current.revision, patches: [patch] });
      const [inverse] = undoPatches(current.source, [patch], saved.source);
      offerUndo(async () => {
        const undone = await options.host.editNote({ path: saved.path, revision: saved.revision, patches: [inverse] });
        vaultChanged();
        return undone;
      }, name);
      vaultChanged();
      return named ? { added: true, title: safeNoteTitle(named) } : { added: true };
    }
    const title = boundedString(args.title, 120), template = boundedString(args.template, 160);
    if (!title || !template || /[/\\]/.test(template) || !options.host.createNote) throw new Error("A title and named template are required.");
    const folder = (await options.host.detectConventions({ rulesOnly: true })).templates_folder;
    if (!folder) throw new Error("The vault has no configured templates folder.");
    let cursor: string | null = null;
    let match: FolderEntry | undefined;
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await options.host.listFolder(folder, cursor);
      match = page.entries.find((entry) => entry.kind === "note" && entry.name.replace(/\.md$/i, "") === template);
      if (match || !page.next_cursor) break;
      cursor = page.next_cursor;
    }
    if (!match || match.kind !== "note" || !pathVisible(match.path)) throw new Error("Choose a template from the configured templates folder.");
    if (!await allowed(capability, `Allow this artifact to create “${clip(title, 100)}” from template “${clip(template, 100)}”?`)) throw new Error(NOT_ALLOWED);
    if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
    const saved = await options.host.createNote({ title, templatePath: match.path });
    if (saved.revision && options.host.deleteNote) {
      const expectedRevision = saved.revision;
      offerUndo(async () => {
        const undone = await options.host.deleteNote!({ path: saved.path, expectedRevision });
        vaultChanged();
        return undone;
      }, name);
    }
    vaultChanged();
      return { created: true, title, undoAvailable: !!(options.onUndoAvailable && options.host.deleteNote && saved.revision) };
  }

  return {
    async dispatch(input: unknown, context: ArtifactBridgeContext): Promise<ArtifactBridgeReply> {
      let id: string | number | undefined;
      try {
        if (!isRecord(input) || bytes(input) > ARTIFACT_BRIDGE_LIMITS.requestBytes ||
          (input.type !== "query" && input.type !== "action") || typeof input.name !== "string" ||
          (input.id !== undefined && typeof input.id !== "string" && typeof input.id !== "number") ||
          (input.args !== undefined && !isRecord(input.args))) throw new Error("Invalid bridge request.");
        id = input.id as string | number | undefined;
        const args = isRecord(input.args) ? input.args : {};
        if (input.type === "query") {
          if (!queryNames.has(input.name as ArtifactQuery)) throw new Error("Unknown query.");
          const allowedKeys: Record<ArtifactQuery, string[]> = {
            tasks: ["query"], search: ["text"], "recent-notes": [], "frequent-notes": [], "pinned-notes": [],
            "selected-note": [], "daily-note": [], "daily-notes": ["from", "to"], "due-days": ["from", "to"], "done-days": ["from", "to"], "note-links": ["tokens"], checkboxes: [], "note-preview": ["token"], "resurface-note": ["skip"], frontmatter: ["token"], base: ["name", "view"],
            "daily-properties": ["from", "to", "keys"], "csv-rows": ["from", "to", "columns"],
          };
          if (Object.keys(args).some((key) => !allowedKeys[input.name as ArtifactQuery].includes(key))) throw new Error("Invalid query arguments.");
          const data = await query(input.name as ArtifactQuery, args);
          if (bytes(data) > ARTIFACT_BRIDGE_LIMITS.replyBytes) throw new Error("Query result exceeds the size limit.");
          return { id, ok: true, data };
        }
        if (!actionNames.has(input.name as ArtifactAction)) throw new Error("Unknown action.");
        const actionKeys: Record<ArtifactAction, string[]> = {
          "append-daily": ["line"], "append-note": ["note", "token", "line"], "toggle-task": ["token"], "create-from-template": ["title", "template"],
          "open-note": ["token"], "open-daily": [], "create-daily": [], "capture-inbox": ["text"], "open-tasks": [],
          "set-daily-property": ["day", "key", "value"], "upsert-csv-row": ["key", "cells", "column", "value"],
        };
        if (Object.keys(args).some((key) => !actionKeys[input.name as ArtifactAction].includes(key))) throw new Error("Invalid action arguments.");
        return { id, ok: true, data: await act(input.name as ArtifactAction, args, context) };
      } catch (error) {
        return { id, ok: false, error: bridgeErrorText(error) };
      }
    },
    clearTokens() { taskTokens.clear(); noteTokens.clear(); linkTokens.clear(); },
  };
}