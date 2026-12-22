// What the AI may do in the vault. Reads run at once through the same host
// calls the app uses. Every write is a proposed change: it is shown to the
// user and applied through the revision-checked host write only when the
// write mode allows it (read-only offers no write tools at all).
import type { AiWriteMode } from "./ai-config.ts";
import type { ToolCall, ToolSpec } from "./ai-providers.ts";
import type { NoteHost } from "./host.ts";

export type ChangePreview = { path: string; before: string; after: string };

export type ProposedChange = {
  id: string;
  /** One line for the card, e.g. "Edit Projects/Plan.md". */
  title: string;
  preview: ChangePreview;
  /** Applies the change; the returned function reverses it, or null when it cannot be reversed safely. */
  apply(): Promise<(() => Promise<void>) | null>;
  /** Whether apply() returns an Undo; changes without one always ask first. */
  reversible: boolean;
};

export type ChangeDecision = { applied: true; path: string } | { applied: false; reason: string };

/** Shows the user a change and waits: it is written only when they apply it. */
export type Approver = (change: ProposedChange) => Promise<ChangeDecision>;

export type Activity =
  | { kind: "read"; label: string; paths: string[] }
  | { kind: "change"; label: string; change: ProposedChange };

export type ToolContext = {
  host: NoteHost;
  mode: AiWriteMode;
  approve: Approver;
  /** Reports what a tool is doing, for the activity rows. */
  report?: (activity: Activity) => void;
  /** Called after a change was written, so views reload. */
  changed?: (path: string) => void;
};

const READ_LIMIT = 20_000;
const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;

let changeSeq = 0;
const changeId = () => `change-${Date.now().toString(36)}-${(changeSeq++).toString(36)}`;

function str(value: unknown): string { return typeof value === "string" ? value : value == null ? "" : String(value); }

const READ_TOOLS: ToolSpec[] = [
  { name: "search_notes", description: "Full-text and semantic search over the vault. Returns paths, titles and excerpts.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "read_note", description: "Read one note (Markdown) by its vault path or name.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
  { name: "list_folder", description: "List the notes and folders in a folder (\"\" is the vault root).",
    parameters: { type: "object", properties: { folder: { type: "string" } } } },
  { name: "note_links", description: "The notes that link to a note (backlinks) and the notes it links to.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
  { name: "list_tags", description: "All tags in the vault with how many notes carry each.",
    parameters: { type: "object", properties: {} } },
  { name: "notes_with_tag", description: "The notes carrying a tag (nested tags included).",
    parameters: { type: "object", properties: { tag: { type: "string" } }, required: ["tag"] } },
  { name: "list_tasks", description: "Open tasks across the vault with their notes and due dates.",
    parameters: { type: "object", properties: { include_done: { type: "boolean" } } } },
];

const WRITE_TOOLS: ToolSpec[] = [
  { name: "create_note", description: "Create a new note. The user sees it before it is written.",
    parameters: { type: "object", properties: {
      title: { type: "string", description: "The note's name without .md" },
      folder: { type: "string", description: "Folder path, \"\" for the root" },
      body: { type: "string", description: "Markdown content" },
    }, required: ["title", "body"] } },
  { name: "replace_in_note", description: "Replace one exact passage of a note. `find` must occur exactly once; keep it short but unique. The user sees the change first.",
    parameters: { type: "object", properties: {
      path: { type: "string" }, find: { type: "string" }, replace: { type: "string" },
    }, required: ["path", "find", "replace"] } },
  { name: "append_to_note", description: "Add Markdown at the end of a note. The user sees it first.",
    parameters: { type: "object", properties: { path: { type: "string" }, text: { type: "string" } }, required: ["path", "text"] } },
  { name: "move_note", description: "Rename or move a note; links to it are updated. The user sees it first.",
    parameters: { type: "object", properties: { path: { type: "string" }, new_path: { type: "string" } }, required: ["path", "new_path"] } },
];

const WRITE_NAMES = new Set(WRITE_TOOLS.map((tool) => tool.name));

const WRITES_OFF = "Writing is turned off for the AI in Settings. Tell the user what you would change instead.";
const DECLINED = "The user did not apply this change (declined).";
// Names no note: the app may have resolved the model's "Hub" to a full path it never saw.
const APPLIED = "Done: the user applied this change.";

/**
 * Whether a tool's result can carry vault content and so needs the user's
 * consent before the model gets it: every read, and every write outcome but
 * the fixed ones. A failure can name a note path or describe the note, so it
 * is asked about.
 */
export function resultCarriesVaultContent(name: string, result: string): boolean {
  if (!WRITE_NAMES.has(name)) return true;
  return !(result === WRITES_OFF || result === DECLINED || result === APPLIED);
}

/** The tools offered for a host and write mode. */
export function toolSpecs(host: NoteHost, mode: AiWriteMode): ToolSpec[] {
  const reads = READ_TOOLS.filter((tool) =>
    (tool.name !== "list_tags" || host.tagTree) && (tool.name !== "notes_with_tag" || host.tagNotes)
    && (tool.name !== "list_tasks" || host.listTasks));
  if (mode === "read") return reads;
  const writes = WRITE_TOOLS.filter((tool) =>
    (tool.name !== "create_note" || host.createNote) && (tool.name !== "move_note" || host.moveNote));
  return [...reads, ...writes];
}

/** A vault path for what the model named: the path itself, with `.md` added, or a unique note name. */
export async function resolvePath(host: NoteHost, named: string): Promise<string | null> {
  const wanted = named.trim().replace(/^\/+/, "").replace(/^\[\[|\]\]$/g, "").split("|")[0].split("#")[0];
  if (!wanted) return null;
  const paths = await host.listPaths();
  const set = new Set(paths);
  if (set.has(wanted)) return wanted;
  if (set.has(`${wanted}.md`)) return `${wanted}.md`;
  const lower = wanted.toLowerCase().replace(/\.md$/, "");
  const byName = paths.filter((path) => (path.split("/").pop() ?? "").toLowerCase().replace(/\.md$/, "") === lower);
  if (byName.length === 1) return byName[0];
  const byPath = paths.filter((path) => path.toLowerCase().replace(/\.md$/, "") === lower);
  return byPath.length === 1 ? byPath[0] : null;
}

/** The byte patch that replaces `find` (which must occur exactly once) in `source`. */
export function planReplace(source: string, find: string, replace: string):
  { ok: true; startByte: number; endByte: number; index: number } | { ok: false; reason: string } {
  if (!find) return { ok: false, reason: "`find` is empty." };
  const first = source.indexOf(find);
  if (first < 0) return { ok: false, reason: "The passage was not found in the note. Read the note again and quote it exactly." };
  if (source.indexOf(find, first + 1) >= 0) return { ok: false, reason: "The passage occurs more than once. Quote a longer, unique passage." };
  const startByte = bytes(source.slice(0, first));
  return { ok: true, startByte, endByte: startByte + bytes(find), index: first };
}

/** A few lines around a range, for the change card. */
function around(source: string, start: number, end: number, lines = 2): string {
  let from = start;
  for (let n = 0; n <= lines && from > 0; n++) from = source.lastIndexOf("\n", from - 1) < 0 ? 0 : source.lastIndexOf("\n", from - 1);
  let to = end;
  for (let n = 0; n <= lines && to >= 0 && to < source.length; n++) { const next = source.indexOf("\n", to + 1); to = next < 0 ? source.length : next; }
  return source.slice(from === 0 ? 0 : from + 1, to < 0 ? source.length : to);
}

function needs(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(what);
}

/** A change that edits a note with one patch and can be reversed while nobody else changed it. */
function patchChange(host: NoteHost, path: string, revision: string, source: string,
  startByte: number, endByte: number, replacement: string, title: string, preview: ChangePreview): ProposedChange {
  return {
    id: changeId(), title, preview, reversible: true,
    async apply() {
      const current = await host.readNote(path);
      needs(current.revision === revision, `${path} changed since this was proposed; nothing was written.`);
      const removed = new TextDecoder().decode(encoder.encode(source).slice(startByte, endByte));
      const saved = await host.editNote({ path, revision, patches: [{ startByte, endByte, replacement }] });
      return async () => {
        const now = await host.readNote(path);
        needs(now.revision === saved.revision, `${path} changed after the AI edit; undo it in the note's history instead.`);
        await host.editNote({ path, revision: saved.revision, patches: [{ startByte, endByte: startByte + bytes(replacement), replacement: removed }] });
      };
    },
  };
}

async function proposeWrite(call: ToolCall, context: ToolContext): Promise<ProposedChange> {
  const { host } = context;
  const args = call.args;
  switch (call.name) {
    case "create_note": {
      needs(host.createNote, "This vault cannot create notes.");
      const title = str(args.title).trim();
      needs(title && !/[\\/:*?"<>|]/.test(title), "The title is empty or has a character a file name cannot hold.");
      const folder = str(args.folder).trim().replace(/^\/+|\/+$/g, "");
      const body = str(args.body);
      const path = `${folder ? `${folder}/` : ""}${title}.md`;
      return {
        id: changeId(), title: `Create ${path}`, preview: { path, before: "", after: body }, reversible: !!host.deleteNote,
        async apply() {
          const receipt = await host.createNote!({ title, folder: folder || undefined, body });
          const created = receipt.path;
          const revision = receipt.revision ?? (await host.readNote(created)).revision;
          if (!host.deleteNote) return null;
          return async () => {
            const now = await host.readNote(created);
            needs(now.revision === revision, `${created} changed after it was created; delete it yourself if you no longer want it.`);
            await host.deleteNote!({ path: created, expectedRevision: revision });
          };
        },
      };
    }
    case "replace_in_note": {
      const path = await resolvePath(host, str(args.path));
      needs(path, `No note matches “${str(args.path)}”.`);
      const note = await host.readNote(path);
      const find = str(args.find);
      const replace = str(args.replace);
      const plan = planReplace(note.source, find, replace);
      needs(plan.ok, plan.ok ? "" : plan.reason);
      const before = around(note.source, plan.index, plan.index + find.length);
      const after = note.source.slice(0, plan.index) + replace + note.source.slice(plan.index + find.length);
      return patchChange(host, path, note.revision, note.source, plan.startByte, plan.endByte, replace, `Edit ${path}`,
        { path, before, after: around(after, plan.index, plan.index + replace.length) });
    }
    case "append_to_note": {
      const path = await resolvePath(host, str(args.path));
      needs(path, `No note matches “${str(args.path)}”.`);
      const note = await host.readNote(path);
      const text = str(args.text);
      needs(text.trim(), "Nothing to add.");
      const joiner = note.source === "" || note.source.endsWith("\n\n") ? "" : note.source.endsWith("\n") ? "\n" : "\n\n";
      const addition = `${joiner}${text}${text.endsWith("\n") ? "" : "\n"}`;
      const end = bytes(note.source);
      // Nothing is removed: the card shows only what is added.
      return patchChange(host, path, note.revision, note.source, end, end, addition, `Add to ${path}`,
        { path, before: "", after: text.replace(/\n+$/, "") });
    }
    case "move_note": {
      needs(host.moveNote, "This vault cannot move notes.");
      const path = await resolvePath(host, str(args.path));
      needs(path, `No note matches “${str(args.path)}”.`);
      let target = str(args.new_path).trim().replace(/^\/+/, "");
      needs(target, "The new path is empty.");
      if (!/\.[a-z0-9]+$/i.test(target)) target += ".md";
      const paths = new Set(await host.listPaths());
      needs(!paths.has(target), `${target} already exists.`);
      const note = await host.readNote(path);
      return {
        id: changeId(), title: `Move ${path} → ${target}`, preview: { path, before: path, after: target }, reversible: true,
        async apply() {
          const now = await host.readNote(path);
          needs(now.revision === note.revision, `${path} changed since this was proposed; nothing was moved.`);
          const moved = await host.moveNote!(path, note.revision, target);
          return async () => { await host.moveNote!(moved.path, moved.revision, path); };
        },
      };
    }
  }
  throw new Error(`Unknown tool ${call.name}.`);
}

function json(value: unknown) { return JSON.stringify(value); }

/** Runs one tool call and returns what the model reads back. Failures become text the model can act on. */
export async function runTool(call: ToolCall, context: ToolContext): Promise<string> {
  const { host } = context;
  const args = call.args;
  try {
    if (WRITE_NAMES.has(call.name)) {
      if (context.mode === "read") return WRITES_OFF;
      const change = await proposeWrite(call, context);
      context.report?.({ kind: "change", label: change.title, change });
      const decision = await context.approve(change);
      if (!decision.applied) return decision.reason === "declined" ? DECLINED : `The user did not apply this change (${decision.reason}).`;
      context.changed?.(decision.path);
      return APPLIED;
    }
    switch (call.name) {
      case "search_notes": {
        const query = str(args.query);
        const page = await host.search(query);
        const hits = page.hits.slice(0, 8);
        context.report?.({ kind: "read", label: `Searched “${query}”`, paths: hits.map((hit) => hit.path) });
        return json(hits.length ? hits.map(({ path, title, excerpt }) => ({ path, title, excerpt })) : "No matches.");
      }
      case "read_note": {
        const path = await resolvePath(host, str(args.path));
        if (!path) return `No note matches “${str(args.path)}”. Use search_notes or list_folder to find it.`;
        const note = await host.readNote(path);
        context.report?.({ kind: "read", label: "Read", paths: [path] });
        const cut = note.source.length > READ_LIMIT;
        return `${path}\n\n${cut ? `${note.source.slice(0, READ_LIMIT)}\n\n[…cut: the note is longer]` : note.source}`;
      }
      case "list_folder": {
        const folder = str(args.folder).replace(/^\/+|\/+$/g, "");
        const page = await host.listFolder(folder);
        context.report?.({ kind: "read", label: `Listed ${folder || "the vault root"}`, paths: [] });
        return json(page.entries.slice(0, 200).map((entry) => ({ kind: entry.kind, path: entry.path })));
      }
      case "note_links": {
        const path = await resolvePath(host, str(args.path));
        if (!path) return `No note matches “${str(args.path)}”.`;
        const graph = await host.graph(path, 1);
        const center = graph.nodes.findIndex((node) => node.id === path);
        const back = graph.edges.filter((edge) => edge.target === center && edge.source !== center).map((edge) => graph.nodes[edge.source]?.id);
        const out = graph.edges.filter((edge) => edge.source === center && edge.target !== center).map((edge) => graph.nodes[edge.target]?.id);
        context.report?.({ kind: "read", label: "Looked at the links of", paths: [path] });
        return json({ backlinks: [...new Set(back)].filter(Boolean), links: [...new Set(out)].filter(Boolean) });
      }
      case "list_tags": {
        const tree = await host.tagTree!();
        const flat: { tag: string; notes: number }[] = [];
        const walk = (tags: typeof tree.tags) => tags.forEach((tag) => { flat.push({ tag: tag.name, notes: tag.total_notes }); walk(tag.children); });
        walk(tree.tags);
        context.report?.({ kind: "read", label: "Listed tags", paths: [] });
        return json(flat.slice(0, 300));
      }
      case "notes_with_tag": {
        const tag = str(args.tag).replace(/^#/, "");
        const notes = await host.tagNotes!(tag);
        context.report?.({ kind: "read", label: `Notes tagged #${tag}`, paths: notes.slice(0, 20) });
        return json(notes.slice(0, 200));
      }
      case "list_tasks": {
        const tasks = await host.listTasks!({ globalFilter: await host.taskFilter?.() || null });
        const shown = tasks.filter((task) => args.include_done || (task.status !== "done" && task.status !== "cancelled")).slice(0, 100);
        context.report?.({ kind: "read", label: "Listed tasks", paths: [] });
        return json(shown.map((task) => ({ path: task.path, text: task.text, status: task.status, due: task.due })));
      }
    }
    return `There is no tool named ${call.name}.`;
  } catch (error) {
    return `Failed: ${(error as Error)?.message ?? String(error)}`;
  }
}
