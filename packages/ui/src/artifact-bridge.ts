import type { DailySettings, FolderEntry, NoteHost, Patch, SearchHit, VaultTask } from "./host";
import type { ArtifactAction, ArtifactQuery, ArtifactCapability } from "./artifact-permissions";

/** Limits are deliberately small: bridge replies are delivered into a live frame. */
export const ARTIFACT_BRIDGE_LIMITS = { requestBytes: 16_384, replyBytes: 64_000, rows: 50, excerpt: 240 } as const;

export type ArtifactBridgeOptions = {
  host: NoteHost;
  artifactId: string;
  contentHash: string;
  vaultKey: string;
  canWrite: () => boolean | Promise<boolean>;
  hasPermission: (capability: ArtifactCapability) => boolean;
  /** Called only when the named permission has not yet been granted. Caller should record a grant on acceptance. */
  approveAction: (capability: ArtifactCapability, summary: string) => Promise<boolean>;
  /** Recent notes are supplied by the workspace, never by an artifact path. */
  recentNotes?: () => Promise<{ path: string; title: string }[]>;
  /** Called after a successful action with an undo token (if available). */
  onUndoAvailable?: (undo: () => Promise<unknown>) => void;
  today?: () => string;
  dailySettings?: () => DailySettings;
};

export type ArtifactBridgeContext = { trustedGesture: boolean };
export type ArtifactBridgeMessage = { id?: string | number; type: "query" | "action"; name: string; args?: Record<string, unknown> };
export type ArtifactBridgeReply = { id?: string | number; ok: true; data: unknown } | { id?: string | number; ok: false; error: string };

const queryNames = new Set<ArtifactQuery>(["tasks", "search", "recent-notes", "frontmatter", "base"]);
const actionNames = new Set<ArtifactAction>(["append-daily", "toggle-task", "create-from-template"]);
const enc = new TextEncoder();
const bytes = (value: unknown) => enc.encode(JSON.stringify(value)).length;
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const boundedString = (value: unknown, max: number) => typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
const pathVisible = (path: string) => !path.split("/").some((part) => part.startsWith("."));
const clip = (value: string, limit: number) => value.length > limit ? value.slice(0, limit) : value;
function localDate(): string {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function inversePatch(source: string, patch: Patch): Patch {
  const sourceBytes = enc.encode(source), replacementBytes = enc.encode(patch.replacement);
  return { startByte: patch.startByte, endByte: patch.startByte + replacementBytes.length,
    replacement: new TextDecoder().decode(sourceBytes.slice(patch.startByte, patch.endByte)) };
}

function safeHit(hit: SearchHit) { return { title: clip(hit.title, 160), excerpt: clip(hit.excerpt, ARTIFACT_BRIDGE_LIMITS.excerpt) }; }
function safeTask(task: VaultTask, token: string) {
  return { token, text: clip(task.text, 500), status: task.status, due: task.due ?? null, priority: task.priority ?? null };
}
function randomToken(): string {
  const data = new Uint8Array(16);
  if (!globalThis.crypto?.getRandomValues) throw new Error("Secure bridge tokens are unavailable.");
  globalThis.crypto.getRandomValues(data);
  return [...data].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/**
 * Creates a per-frame bridge. Task tokens live only for this dispatcher and
 * resolve to core-produced task records; artifact messages never carry paths
 * or byte ranges for writes.
 */
export function createArtifactBridge(options: ArtifactBridgeOptions) {
  const taskTokens = new Map<string, VaultTask>();
  const noteTokens = new Map<string, string>();

  async function allowed(capability: ArtifactCapability, summary: string): Promise<boolean> {
    if (options.hasPermission(capability)) return true;
    if (!await options.approveAction(capability, summary)) return false;
    return options.hasPermission(capability);
  }
  function rememberTask(task: VaultTask) {
    const token = randomToken(); taskTokens.set(token, task);
    // Keep only the most recent query's useful bounded working set.
    if (taskTokens.size > ARTIFACT_BRIDGE_LIMITS.rows) taskTokens.delete(taskTokens.keys().next().value!);
    return token;
  }
  function rememberNote(path: string) {
    const token = randomToken(); noteTokens.set(token, path);
    if (noteTokens.size > ARTIFACT_BRIDGE_LIMITS.rows) noteTokens.delete(noteTokens.keys().next().value!);
    return token;
  }
  async function query(name: ArtifactQuery, args: Record<string, unknown>) {
    const capability: ArtifactCapability = `vault:query:${name}`;
    if (!await allowed(capability, `Allow this artifact to query ${name}?`)) throw new Error("Permission denied.");
    if (name === "tasks") {
      if (!options.host.queryTasks) throw new Error("Task queries are unavailable.");
      const source = boundedString(args.query, 2_000);
      if (!source) throw new Error("A task query is required.");
      const result = await options.host.queryTasks(source, options.today?.());
      return result.tasks.slice(0, ARTIFACT_BRIDGE_LIMITS.rows).map((task) => safeTask(task, rememberTask(task)));
    }
    if (name === "search") {
      const text = boundedString(args.text, 300);
      if (!text) throw new Error("Search text is required.");
      const result = await options.host.search(text, null, null);
      return result.hits.filter((hit) => pathVisible(hit.path)).slice(0, ARTIFACT_BRIDGE_LIMITS.rows).map((hit) => {
        const token = rememberNote(hit.path); return { token, ...safeHit(hit) };
      });
    }
    if (name === "recent-notes") {
      if (!options.recentNotes) throw new Error("Recent notes are unavailable.");
      const recent = await options.recentNotes();
      return recent.filter((note) => pathVisible(note.path)).slice(0, ARTIFACT_BRIDGE_LIMITS.rows).map((note) => ({
        token: rememberNote(note.path), title: clip(note.title, 160),
      }));
    }
    if (name === "frontmatter") {
      const token = boundedString(args.token, 64);
      const path = token ? noteTokens.get(token) : undefined;
      if (!path) throw new Error("Choose a note returned by search or recent notes.");
      const snapshot = await options.host.readNote(path);
      const properties = await options.host.properties(snapshot.source);
      return Object.fromEntries((properties.properties ?? []).slice(0, 40).map(([key, value]) => [clip(key, 100), value]));
    }
    // Bases are selected from host-listed paths. No arbitrary path or hidden file is accepted.
    const baseName = boundedString(args.name, 240);
    const view = Number.isInteger(args.view) && (args.view as number) >= 0 && (args.view as number) < 20 ? args.view as number : 0;
    if (!baseName) throw new Error("A named base is required.");
    if (!/\.base$/i.test(baseName) || !pathVisible(baseName) || !(await options.host.listPaths()).includes(baseName)) {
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
    if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
    if (name === "toggle-task") {
      const token = boundedString(args.token, 64), task = token ? taskTokens.get(token) : undefined;
      if (!task || !options.host.planTaskEdit) throw new Error("Choose a task returned by the tasks query.");
      const current = await options.host.readNote(task.path);
      if (current.revision !== task.revision) throw new Error("Task changed; query tasks again.");
      const patch = await options.host.planTaskEdit(current.source, task, {
        kind: "status", status: task.status === "done" || task.status === "cancelled" ? "open" : "done",
        today: options.today?.() ?? localDate(),
      });
      if (!patch) return { changed: false };
      if (!await allowed(capability, `Allow this artifact to toggle “${clip(task.text, 120)}”?`)) throw new Error("Permission denied.");
      if (!(await options.canWrite()) || !(await options.host.capabilities()).write) throw new Error("The vault is read-only.");
      const saved = await options.host.editNote({ path: task.path, revision: current.revision, patches: [patch] });
      const inverse = inversePatch(current.source, patch);
      options.onUndoAvailable?.(async () => options.host.editNote({ path: saved.path, revision: saved.revision, patches: [inverse] }));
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
      options.onUndoAvailable?.(async () => options.host.editNote({ path: saved.path, revision: saved.revision, patches: [inverse] }));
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
      options.onUndoAvailable?.(() => options.host.deleteNote!({ path: saved.path, expectedRevision }));
    }
    return { created: true, title };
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
            tasks: ["query"], search: ["text"], "recent-notes": [], frontmatter: ["token"], base: ["name", "view"],
          };
          if (Object.keys(args).some((key) => !allowedKeys[input.name as ArtifactQuery].includes(key))) throw new Error("Invalid query arguments.");
          const data = await query(input.name as ArtifactQuery, args);
          if (bytes(data) > ARTIFACT_BRIDGE_LIMITS.replyBytes) throw new Error("Query result exceeds the size limit.");
          return { id, ok: true, data };
        }
        if (!actionNames.has(input.name as ArtifactAction)) throw new Error("Unknown action.");
        const actionKeys: Record<ArtifactAction, string[]> = {
          "append-daily": ["line"], "toggle-task": ["token"], "create-from-template": ["title", "template"],
        };
        if (Object.keys(args).some((key) => !actionKeys[input.name as ArtifactAction].includes(key))) throw new Error("Invalid action arguments.");
        return { id, ok: true, data: await act(input.name as ArtifactAction, args, context) };
      } catch (error) {
        return { id, ok: false, error: error instanceof Error ? error.message : "Bridge request failed." };
      }
    },
    clearTokens() { taskTokens.clear(); noteTokens.clear(); },
  };
}
