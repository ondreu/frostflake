import type { DailySettings, FolderEntry, NoteHost, Patch, PinnedEntry, SearchHit, VaultTask } from "./host";
import type { ArtifactAction, ArtifactQuery, ArtifactCapability } from "./artifact-permissions";
import type { VaultManifest } from "./artifact-vault-api.ts";
import { plainNotePreview } from "./artifact-note-preview.ts";
import { foldCompletion } from "./tasks-model.ts";
type VaultApiModule = typeof import("./artifact-vault-api.ts");

/** Limits are deliberately small: bridge replies are delivered into a live frame. */
export const ARTIFACT_BRIDGE_LIMITS = { requestBytes: 16_384, replyBytes: 64_000, rows: 50, excerpt: 240 } as const;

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

export type ArtifactBridgeContext = { trustedGesture: boolean };
export type ArtifactBridgeMessage = { id?: string | number; type: "query" | "action"; name: string; args?: Record<string, unknown> };
export type ArtifactBridgeReply = { id?: string | number; ok: true; data: unknown } | { id?: string | number; ok: false; error: string };

const queryNames = new Set<ArtifactQuery>([
  "tasks", "search", "recent-notes", "frequent-notes", "pinned-notes", "selected-note", "daily-note", "frontmatter", "base",
  "daily-notes", "note-preview", "resurface-note",
  "daily-properties", "csv-rows",
]);
const actionNames = new Set<ArtifactAction>([
  "append-daily", "toggle-task", "create-from-template", "open-note", "open-daily", "create-daily", "capture-inbox",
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
/** A captured note gets a name the user recognises: their first line, when
 *  it happened, and a short random suffix so a second capture on the same day
 *  cannot collide with the first on disk. */
function captureTitle(text: string, createdAt: string, unique: string): string {
  const first = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  const day = createdAt.slice(0, 10);
  if (!first) return `Capture ${day} ${unique}`;
  const clean = first.replace(/[#*_>`~[\]]/g, "").trim().slice(0, 60);
  return `${clean} — ${day} ${unique}`;
}
/** The core task parser reads a sort direction before the field. The Hearth
 *  Tasks template still sends `sort by due asc`; adapt that trailing form at
 *  the bridge so both web and desktop hosts see a query they can parse. */
export function normalizeTaskQuery(source: string): string {
  return source.split("\n").map((line) => {
    const match = /^(\s*sort\s+by\s+)([a-z][\w-]*)\s+(asc|desc)\s*$/i.exec(line);
    return match ? `${match[1]}${match[3]} ${match[2]}` : line;
  }).join("\n");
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
function inversePatch(source: string, patch: Patch): Patch {
  const sourceBytes = enc.encode(source), replacementBytes = enc.encode(patch.replacement);
  return { startByte: patch.startByte, endByte: patch.startByte + replacementBytes.length,
    replacement: new TextDecoder().decode(sourceBytes.slice(patch.startByte, patch.endByte)) };
}

function safeHit(hit: SearchHit) { return { title: clip(hit.title, 160), excerpt: clip(hit.excerpt, ARTIFACT_BRIDGE_LIMITS.excerpt) }; }
function safeTask(task: VaultTask, token: string, note: { token: string; title: string } | null) {
  return { token, note, text: clip(task.text, 500), status: task.status, due: task.due ?? null, priority: task.priority ?? null };
}
function randomToken(): string {
  const data = new Uint8Array(16);
  if (!globalThis.crypto?.getRandomValues) throw new Error("Secure bridge tokens are unavailable.");
  globalThis.crypto.getRandomValues(data);
  return [...data].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function safeNoteTitle(path: string) { return clip((path.split("/").pop() ?? path).replace(/\.md$/i, ""), 160); }

/**
 * Creates a per-frame bridge. Task tokens live only for this dispatcher and
 * resolve to core-produced task records; artifact messages never carry paths
 * or byte ranges for writes.
 */
export function createArtifactBridge(options: ArtifactBridgeOptions) {
  const taskTokens = new Map<string, VaultTask>();
  const noteTokens = new Map<string, { path: string; source: ArtifactCapability }>();

  function vaultBinding(): VaultBridgeBinding | undefined {
    return typeof options.vaultApi === "function" ? options.vaultApi() : options.vaultApi;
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
  function rememberTask(task: VaultTask) {
    const token = randomToken(); taskTokens.set(token, task);
    // Keep only the most recent query's useful bounded working set.
    if (taskTokens.size > ARTIFACT_BRIDGE_LIMITS.rows) taskTokens.delete(taskTokens.keys().next().value!);
    return token;
  }
  async function todayEntry() {
    if (!options.host.listDailyNotes) throw new Error("Daily notes are unavailable.");
    const today = options.today?.() ?? localDate();
    const [page, paths] = await Promise.all([
      options.host.listDailyNotes(undefined, 20, options.dailySettings?.()), options.host.listPaths(),
    ]);
    const available = new Set(paths);
    return page.notes.find((note) => note.date === today && isNotePath(note.path) && available.has(note.path)) ?? null;
  }
  async function safeRecent(source: (() => Promise<{ path: string; title: string }[]>) | undefined, capability: ArtifactCapability) {
    if (!source) throw new Error("This notes list is unavailable.");
    const [notes, paths] = await Promise.all([source(), options.host.listPaths()]);
    const available = new Set(paths);
    return notes.filter((note) => isNotePath(note.path) && available.has(note.path)).slice(0, ARTIFACT_BRIDGE_LIMITS.rows)
      .map((note) => ({ token: rememberNote(note.path, capability), title: clip(note.title, 160) }));
  }
  /**
   * Notes worth another look: daily notes from the same day a year, a month or
   * a week ago, then the other notes in an order that changes once a day.
   * Works from the file list alone and opens nothing.
   */
  async function resurfaceOrder(): Promise<{ path: string; reason: string | null }[]> {
    const today = options.today?.() ?? localDate();
    const recent = new Set((await options.recentNotes?.() ?? []).slice(0, 12).map((note) => note.path));
    const paths = (await options.host.listPaths()).filter(isNotePath);
    const available = new Set(paths);
    const daily = (await options.host.listDailyNotes?.(undefined, 400, options.dailySettings?.()).catch(() => null))?.notes ?? [];
    const dailyPaths = new Set(daily.map((note) => note.path));
    const picks = ([["year", 12], ["month", 1], ["week", 0]] as const).flatMap(([reason, months]) => {
      const day = earlierDay(today, months);
      const note = daily.find((entry) => entry.date === day && isNotePath(entry.path) && available.has(entry.path));
      return note ? [{ path: note.path, reason: reason as string | null }] : [];
    });
    const rest = paths.filter((path) => !dailyPaths.has(path) && !recent.has(path) && !/(?:^|\/)templates?\//i.test(path))
      .map((path) => ({ path, order: mix(`${today}:${path}`) })).sort((a, b) => a.order - b.order || a.path.localeCompare(b.path));
    return [...picks, ...rest.map(({ path }) => ({ path, reason: null }))];
  }
  async function query(name: ArtifactQuery, args: Record<string, unknown>) {
    const capability: ArtifactCapability = `vault:query:${name}`;
    if (name === "daily-properties" || name === "csv-rows") {
      const api = vaultBinding();
      if (!api) throw new Error("The artifact declares no vault data scope.");
      const summary = name === "daily-properties"
        ? "Allow this artifact to read declared properties from your daily notes?"
        : "Allow this artifact to read declared columns from its CSV attachment?";
      if (!await allowed(capability, summary)) throw new Error("Permission denied.");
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
      if (!await allowed(capability, "Allow this artifact to query tasks?")) throw new Error("Permission denied.");
      const result = await options.host.queryTasks(normalizeTaskQuery(source), options.today?.());
      return result.tasks.slice(0, ARTIFACT_BRIDGE_LIMITS.rows).map((task) => safeTask(task, rememberTask(task),
        isNotePath(task.path) ? { token: rememberNote(task.path, capability), title: safeNoteTitle(task.path) } : null));
    }
    if (name === "search") {
      const text = boundedString(args.text, 300);
      if (!text) throw new Error("Search text is required.");
      if (!await allowed(capability, "Allow this artifact to search notes?")) throw new Error("Permission denied.");
      const result = await options.host.search(text, null, null);
      return result.hits.filter((hit) => pathVisible(hit.path)).slice(0, ARTIFACT_BRIDGE_LIMITS.rows).map((hit) => {
        const token = rememberNote(hit.path, capability); return { token, ...safeHit(hit) };
      });
    }
    if (name === "recent-notes") {
      if (!options.recentNotes) throw new Error("Recent notes are unavailable.");
      if (!await allowed(capability, "Allow this artifact to query recent notes?")) throw new Error("Permission denied.");
      return safeRecent(options.recentNotes, capability);
    }
    if (name === "frequent-notes") {
      if (!options.frequentNotes) throw new Error("Frequent notes are unavailable.");
      if (!await allowed(capability, "Allow this artifact to query frequent notes?")) throw new Error("Permission denied.");
      const available = new Set(await options.host.listPaths());
      return options.frequentNotes.filter((path) => isNotePath(path) && available.has(path)).slice(0, ARTIFACT_BRIDGE_LIMITS.rows).map((path) => ({
        token: rememberNote(path, capability), title: safeNoteTitle(path),
      }));
    }
    if (name === "pinned-notes") {
      if (!options.host.listPinned) throw new Error("Pinned notes are unavailable.");
      if (!await allowed(capability, "Allow this artifact to query pinned notes?")) throw new Error("Permission denied.");
      const [pinned, paths] = await Promise.all([options.host.listPinned(), options.host.listPaths()]);
      const available = new Set(paths);
      return pinned.filter((pin) => !pin.missing && isNotePath(pin.path) && available.has(pin.path)).slice(0, ARTIFACT_BRIDGE_LIMITS.rows)
        .map((pin) => ({ token: rememberNote(pin.path, capability), title: safeNoteTitle(pin.path) }));
    }
    if (name === "selected-note") {
      const path = options.selectedNotePath;
      if (!path || !isNotePath(path)) return null;
      if (!await allowed(capability, "Allow this artifact to query the selected note?")) throw new Error("Permission denied.");
      if (!(await options.host.listPaths()).includes(path)) return null;
      return { token: rememberNote(path, capability), title: safeNoteTitle(path) };
    }
    if (name === "daily-note") {
      if (!options.host.listDailyNotes) throw new Error("Daily notes are unavailable.");
      if (!await allowed(capability, "Allow this artifact to preview today's daily note?")) throw new Error("Permission denied.");
      const entry = await todayEntry();
      const day = options.today?.() ?? localDate();
      if (!entry) return { exists: false, day, title: "Today's daily note" };
      const note = await options.host.readNote(entry.path);
      const body = note.source.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
      const preview = body.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";
      return { exists: true, day, token: rememberNote(entry.path, capability), title: safeNoteTitle(entry.path), preview: clip(preview, ARTIFACT_BRIDGE_LIMITS.excerpt) };
    }
    if (name === "daily-notes") {
      if (!options.host.listDailyNotes) throw new Error("Daily notes are unavailable.");
      const from = boundedString(args.from, 10), to = boundedString(args.to, 10);
      if (!from || !to || !DAY.test(from) || !DAY.test(to) || from > to) throw new Error("A valid date range is required.");
      if (!await allowed(capability, "Allow this artifact to see which days have a daily note?")) throw new Error("Permission denied.");
      const [page, paths] = await Promise.all([
        options.host.listDailyNotes(undefined, 400, options.dailySettings?.()), options.host.listPaths(),
      ]);
      const available = new Set(paths);
      return page.notes.filter((note) => note.date >= from && note.date <= to && isNotePath(note.path) && available.has(note.path))
        .slice(0, ARTIFACT_BRIDGE_LIMITS.rows).map((note) => ({ day: note.date, token: rememberNote(note.path, capability) }));
    }
    if (name === "note-preview") {
      const token = boundedString(args.token, 64);
      const note = token ? noteTokens.get(token) : undefined;
      if (!note || !options.hasPermission(note.source)) throw new Error("Choose a note from a query permission that is still enabled.");
      if (!await allowed(capability, "Allow this artifact to read the first lines of its notes?")) throw new Error("Permission denied.");
      const title = safeNoteTitle(note.path);
      return { title, text: plainNotePreview((await options.host.readNote(note.path)).source, title) };
    }
    if (name === "resurface-note") {
      const skip = args.skip === undefined ? 0 : args.skip;
      if (typeof skip !== "number" || !Number.isInteger(skip) || skip < 0 || skip > 10_000) throw new Error("Invalid position.");
      if (!await allowed(capability, "Allow this artifact to pick an older note from your vault?")) throw new Error("Permission denied.");
      const picks = await resurfaceOrder();
      if (!picks.length) return null;
      const pick = picks[skip % picks.length];
      return { token: rememberNote(pick.path, capability), title: safeNoteTitle(pick.path), reason: pick.reason, total: picks.length };
    }
    if (name === "frontmatter") {
      const token = boundedString(args.token, 64);
      const note = token ? noteTokens.get(token) : undefined;
      if (!note || !options.hasPermission(note.source)) throw new Error("Choose a note from a query permission that is still enabled.");
      if (!await allowed(capability, "Allow this artifact to read note properties?")) throw new Error("Permission denied.");
      const snapshot = await options.host.readNote(note.path);
      const properties = await options.host.properties(snapshot.source);
      return Object.fromEntries((properties.properties ?? []).slice(0, 40).map(([key, value]) => [clip(key, 100), value]));
    }
    // Bases are selected from host-listed paths. No arbitrary path or hidden file is accepted.
    const baseName = boundedString(args.name, 240);
    const rawView = args.view === undefined ? 0 : args.view;
    if (!baseName) throw new Error("A named base is required.");
    if (!/\.base$/i.test(baseName) || !pathVisible(baseName)) throw new Error("That base is unavailable.");
    if (typeof rawView !== "number" || !Number.isInteger(rawView) || rawView < 0 || rawView >= 20) throw new Error("Invalid Base view.");
    const view = rawView;
    if (!await allowed(capability, "Allow this artifact to query a named Base view?")) throw new Error("Permission denied.");
    if (!(await options.host.listPaths()).includes(baseName)) {
      throw new Error("That base is unavailable.");
    }
    const result = await options.host.queryBase(baseName, view);
    return { columns: result.columns.slice(0, 30).map(({ id, name: label }) => ({ id: clip(id, 100), name: clip(label, 100) })),
      rows: result.groups.flatMap((group) => group.rows).slice(0, ARTIFACT_BRIDGE_LIMITS.rows).map((row) => ({
        name: row.path.split("/").pop() ?? "", cells: row.cells.slice(0, 30),
      })) };
  }

  async function act(name: ArtifactAction, args: Record<string, unknown>, context: ArtifactBridgeContext) {
    if (!context?.trustedGesture) throw new Error("A trusted user gesture is required.");
    const capability: ArtifactCapability = `vault:action:${name}`;
    if (name === "set-daily-property" || name === "upsert-csv-row") {
      const api = vaultBinding();
      if (!api) throw new Error("The artifact declares no vault data scope.");
      const summary = name === "set-daily-property"
        ? "Allow this artifact to set one declared property on a daily note?"
        : "Allow this artifact to add or update one keyed CSV row?";
      if (!await allowed(capability, summary)) throw new Error("Permission denied.");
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
      if (!await allowed(capability, "Allow this artifact to open Tasks?")) throw new Error("Permission denied.");
      await options.onOpenTasks();
      return { opened: true };
    }
    if (name === "open-note") {
      const token = boundedString(args.token, 64), note = token ? noteTokens.get(token) : undefined;
      if (!note || !options.hasPermission(note.source) || !isNotePath(note.path) || !options.openNote) throw new Error("Choose a note from an active notes query.");
      if (!await allowed(capability, "Allow this card to open the note it just saved?")) throw new Error("Permission denied.");
      await options.host.readNote(note.path);
      await options.openNote(note.path);
      return { opened: true, title: safeNoteTitle(note.path) };
    }
    if (name === "open-daily") {
      if (!options.openNote) throw new Error("Note navigation is unavailable.");
      if (!await allowed(capability, "Allow this artifact to open today's daily note?")) throw new Error("Permission denied.");
      const entry = await todayEntry();
      if (!entry) throw new Error("Today's daily note does not exist yet.");
      await options.host.readNote(entry.path);
      await options.openNote(entry.path);
      return { opened: true, title: safeNoteTitle(entry.path) };
    }
    if (name === "create-daily") {
      if (!options.host.dailyNote || !options.openNote) throw new Error("Daily notes are unavailable.");
      if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
      if (!await allowed(capability, "Allow this artifact to create today's configured daily note?")) throw new Error("Permission denied.");
      if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
      const created = await options.host.dailyNote(options.today?.() ?? localDate(), options.dailySettings?.());
      const note = await options.host.readNote(created.path);
      await options.openNote(created.path);
      if (created.created) vaultChanged();
      return { created: created.created, title: safeNoteTitle(note.path), undoAvailable: false };
    }
    if (name === "capture-inbox") {
      const text = boundedString(args.text, 4_000)?.trim();
      if (!text || !options.host.createNote || !options.host.planPropertyEdit) {
        throw new Error("Inbox capture is unavailable or empty.");
      }
      if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
      if (!await allowed(capability, `Allow this artifact to capture “${clip(text, 120)}” in the Inbox?`)) throw new Error("Permission denied.");
      if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
      const createdAt = new Date().toISOString();
      const unique = `${createdAt.slice(11, 19).replace(/:/g, "-")}-${randomToken().slice(0, 6)}`;
      const title = captureTitle(text, createdAt, unique);
      // The Inbox view groups by property, but the file also belongs in
      // Inbox: a note captured from a card must be easy to find on disk.
      const receipt = await options.host.createNote({ title, folder: "Inbox", body: text });
      const initial = await options.host.readNote(receipt.path);
      const token = rememberNote(receipt.path, capability);
      if (receipt.revision && initial.revision !== receipt.revision) {
        vaultChanged();
        return { captured: true, inboxFiled: false, token, title: safeNoteTitle(receipt.path), undoAvailable: false,
          warning: "The new note changed before it could be added to Inbox, so it was left untouched." };
      }
      try {
        const patch = await options.host.planPropertyEdit(initial.source, { set: { inbox: "hearth", created: createdAt } });
        const saved = patch
          ? await options.host.editNote({ path: initial.path, revision: initial.revision, patches: [patch] })
          : initial;
        vaultChanged();
        if (options.host.deleteNote && receipt.revision && initial.revision === receipt.revision) {
          offerUndo(async () => {
            const undone = await options.host.deleteNote!({ path: saved.path, expectedRevision: saved.revision });
            vaultChanged();
            return undone;
          }, name);
        }
        vaultChanged();
        return { captured: true, inboxFiled: true, token: rememberNote(saved.path, capability), title: safeNoteTitle(saved.path), undoAvailable: !!(
          options.onUndoAvailable && options.host.deleteNote && receipt.revision && initial.revision === receipt.revision
        ) };
      } catch (error) {
        if (options.host.deleteNote && receipt.revision && initial.revision === receipt.revision) {
          try {
            await options.host.deleteNote({ path: receipt.path, expectedRevision: receipt.revision });
            vaultChanged();
            throw error;
          } catch (rollbackError) {
            if (rollbackError === error) throw error;
            vaultChanged();
            return { captured: true, inboxFiled: false, token, title: safeNoteTitle(receipt.path), undoAvailable: false,
              warning: "The capture note changed while Inbox was being updated. It was kept to protect your edits." };
          }
        }
        vaultChanged();
        return { captured: true, inboxFiled: false, token, title: safeNoteTitle(receipt.path), undoAvailable: false,
          warning: error instanceof Error ? `The capture note was saved, but Inbox metadata could not be added: ${clip(error.message, 180)}`
            : "The capture note was saved, but Inbox metadata could not be added." };
      }
    }
    if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
    if (name === "toggle-task") {
      if (!options.hasPermission("vault:query:tasks")) {
        taskTokens.clear();
        throw new Error("The task query permission is no longer enabled.");
      }
      const token = boundedString(args.token, 64), task = token ? taskTokens.get(token) : undefined;
      if (!task || !options.host.planTaskEdit && !options.host.planTaskCompletion) throw new Error("Choose a task returned by the tasks query.");
      const current = await options.host.readNote(task.path);
      if (current.revision !== task.revision) throw new Error("Task changed; query tasks again.");
      const done = task.status !== "done" && task.status !== "cancelled", today = options.today?.() ?? localDate();
      // The completion every surface shares: a repeating task also gets its
      // next occurrence. Hosts without that planner only change the status.
      const wire = options.host.planTaskCompletion ? await options.host.planTaskCompletion(current.source, task, done, today) : null;
      const patch = options.host.planTaskCompletion
        ? wire && foldCompletion({ startByte: wire.startByte, endByte: wire.endByte, replacement: wire.replacement }, wire.nextLine, current.source)[0]
        : await options.host.planTaskEdit!(current.source, task, { kind: "status", status: done ? "done" : "open", today });
      if (!patch) return { changed: false };
      if (!await allowed(capability, `Allow this artifact to toggle “${clip(task.text, 120)}”?`)) throw new Error("Permission denied.");
      if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
      const saved = await options.host.editNote({ path: task.path, revision: current.revision, patches: [patch] });
      const inverse = inversePatch(current.source, patch);
      offerUndo(async () => {
        const undone = await options.host.editNote({ path: saved.path, revision: saved.revision, patches: [inverse] });
        vaultChanged();
        return undone;
      }, name);
      vaultChanged();
      return { changed: true };
    }
    if (name === "append-daily") {
      const line = boundedString(args.line, 500);
      if (!line || /[\r\n]/.test(line) || !options.host.dailyNote || !options.host.planArtifactDailyAppend) throw new Error("A single daily-note line is required.");
      if (!await allowed(capability, `Allow this artifact to append “${clip(line, 120)}” to today's daily note?`)) throw new Error("Permission denied.");
      if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
      const daily = await options.host.dailyNote(options.today?.() ?? localDate(), options.dailySettings?.());
      const current = await options.host.readNote(daily.path);
      const patch = await options.host.planArtifactDailyAppend(current.source, line);
      const saved = await options.host.editNote({ path: daily.path, revision: current.revision, patches: [patch] });
      const inverse = inversePatch(current.source, patch);
      offerUndo(async () => {
        const undone = await options.host.editNote({ path: saved.path, revision: saved.revision, patches: [inverse] });
        vaultChanged();
        return undone;
      }, name);
      vaultChanged();
      return { added: true };
    }
    const title = boundedString(args.title, 120), template = boundedString(args.template, 160);
    if (!title || !template || /[/\\]/.test(template) || !options.host.createNote) throw new Error("A title and named template are required.");
    const folder = (await options.host.detectConventions()).templates_folder;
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
    if (!await allowed(capability, `Allow this artifact to create “${clip(title, 100)}” from template “${clip(template, 100)}”?`)) throw new Error("Permission denied.");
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
            "selected-note": [], "daily-note": [], "daily-notes": ["from", "to"], "note-preview": ["token"], "resurface-note": ["skip"], frontmatter: ["token"], base: ["name", "view"],
            "daily-properties": ["from", "to", "keys"], "csv-rows": ["from", "to", "columns"],
          };
          if (Object.keys(args).some((key) => !allowedKeys[input.name as ArtifactQuery].includes(key))) throw new Error("Invalid query arguments.");
          const data = await query(input.name as ArtifactQuery, args);
          if (bytes(data) > ARTIFACT_BRIDGE_LIMITS.replyBytes) throw new Error("Query result exceeds the size limit.");
          return { id, ok: true, data };
        }
        if (!actionNames.has(input.name as ArtifactAction)) throw new Error("Unknown action.");
        const actionKeys: Record<ArtifactAction, string[]> = {
          "append-daily": ["line"], "toggle-task": ["token"], "create-from-template": ["title", "template"],
          "open-note": ["token"], "open-daily": [], "create-daily": [], "capture-inbox": ["text"], "open-tasks": [],
          "set-daily-property": ["day", "key", "value"], "upsert-csv-row": ["key", "cells", "column", "value"],
        };
        if (Object.keys(args).some((key) => !actionKeys[input.name as ArtifactAction].includes(key))) throw new Error("Invalid action arguments.");
        return { id, ok: true, data: await act(input.name as ArtifactAction, args, context) };
      } catch (error) {
        return { id, ok: false, error: bridgeErrorText(error) };
      }
    },
    clearTokens() { taskTokens.clear(); noteTokens.clear(); },
  };
}