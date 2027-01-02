// The chat's tools for canvases, drawings, artifacts, objects and tasks: the
// same core planners and host calls the app and MCP use. Reads return at
// once; every write is a proposed change with a card.
import { companionPath } from "./companion.ts";
import { fileEdited } from "./file-dates.ts";
import { bytes, changeId, list, needs, patchChange, planReplace, record, removeCreated, resolvePath, str, type ProposedChange } from "./ai-change.ts";
import { findPaths, MOST, pathsOf } from "./vault-paths.ts";
import { ARTIFACT_RULES, DATA_RULES } from "./ai-artifact-rules.ts";
import type { ToolCall, ToolSpec } from "./ai-providers.ts";
import type { CanvasChange, CanvasNewEdge, CanvasNewNode, DailySettings, Json, NewTaskDetails, NoteHost, ObjectProperty, Patch, TaskFields, VaultTask } from "./host.ts";
import { fileKindOf, KIND_ASKS, objectAsk, objectsOfType } from "./object-shell-model.ts";
import { foldCompletion, localDate } from "./tasks-model.ts";
import { inTurns, projectsOf } from "./task-project.ts";

type Tool = { spec: ToolSpec; offered: (host: NoteHost) => unknown };
type Report = (activity: { kind: "read"; label: string; paths: string[] }) => void;

const text = { type: "string" }, number = { type: "number" };
const CARD = "The user sees it first.";
const place = { title: { type: "string", description: "The file's name without its extension" }, folder: { type: "string", description: "Folder path, \"\" for the root; a notebook of objects chooses its own" } };
const side = { type: "string", enum: ["top", "right", "bottom", "left"] };
const NODE = { type: "object", properties: { id: { type: "string", description: "Your own short id" }, type: { type: "string", enum: ["text", "file", "link", "group"] },
  text: { type: "string", description: "Markdown of a text card" }, file: { type: "string", description: "Vault path of a file card" }, url: text, label: { type: "string", description: "A group's title" },
  x: number, y: number, width: number, height: number, color: { type: "string", description: "\"1\" red, \"2\" orange, \"3\" yellow, \"4\" green, \"5\" cyan, \"6\" purple, or #RRGGBB" } }, required: ["id"] };
const EDGE = { type: "object", properties: { id: text, fromNode: text, toNode: text, fromSide: side, toSide: side, label: text, color: text }, required: ["fromNode", "toNode"] };
const ELEMENT = { type: "object", properties: { id: { type: "string", description: "Your own short id" }, type: { type: "string", enum: ["rectangle", "ellipse", "diamond", "text", "arrow", "line"] },
  x: number, y: number, width: number, height: number, text: { type: "string", description: "The label of a shape, or the words of a text element" },
  stroke_color: { type: "string", description: "#RRGGBB" }, background_color: { type: "string", description: "#RRGGBB or transparent" }, font_size: number,
  start: { type: "string", description: "Arrow or line: the element id it starts at" }, end: { type: "string", description: "Arrow or line: the element id it ends at" },
  points: { type: "array", items: { type: "array", items: number }, description: "Arrow or line without start and end: points relative to x, y" } } };
const TASK_FIELDS = { due: { type: "string", description: "YYYY-MM-DD" }, scheduled: { type: "string", description: "YYYY-MM-DD" }, start: { type: "string", description: "YYYY-MM-DD" },
  time: { type: "string", description: "HH:MM on the day of those dates" },
  priority: { type: "string", enum: ["highest", "high", "medium", "low", "lowest"] }, repeat: { type: "string", description: "For example: every week" } };
const THIS_TASK = { path: { type: "string", description: "The note the task is in" }, task: { type: "string", description: "The task's text as list_tasks gives it" },
  line: { type: "number", description: "Its line, when the note says the same task more than once" } };

const spec = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): ToolSpec =>
  ({ name, description, parameters: { type: "object", properties, ...(required.length ? { required } : {}) } });

export const VAULT_READS: Tool[] = [
  { offered: () => true, spec: spec("list_files", "The canvases, drawings, artifacts, tables and views in the vault, by kind.",
    { kind: { type: "string", enum: ["canvases", "drawings", "artifacts", "tables", "views"] } }) },
  { offered: () => true, spec: spec("read_canvas", "Read a canvas: its cards and connections with their ids and places.", { path: text }, ["path"]) },
  { offered: (host) => host.drawingElements, spec: spec("read_drawing", "Read an Excalidraw drawing: its elements with their ids, places and texts.", { path: text }, ["path"]) },
  { offered: (host) => host.readArtifact, spec: spec("read_artifact", "Read the page of an artifact file and the data it saved.", { path: text }, ["path"]) },
  { offered: (host) => host.objectTypes, spec: spec("list_object_types", "The vault's object types with their properties.") },
  { offered: (host) => host.objectTypes, spec: spec("list_objects", "The objects of one type with their properties.", { type: text }, ["type"]) },
  { offered: (host) => host.queryTasks, spec: spec("query_tasks", "Tasks by a query, one condition per line, for example: not done / due before 2026-01-31 / priority is high / sort by due.", { query: text }, ["query"]) },
];

export const VAULT_WRITES: Tool[] = [
  { offered: (host) => host.importAttachment, spec: spec("create_canvas", `Create a canvas with cards and connections. Leave about 60 px between cards; a text card of a few words is about 260 × 80. ${CARD}`,
    { ...place, nodes: { type: "array", items: NODE }, edges: { type: "array", items: EDGE } }, ["title", "nodes"]) },
  { offered: () => true, spec: spec("change_canvas", `Change a canvas after reading it. The changes apply in order, all or none. ${CARD}`, { path: text, changes: { type: "array", items: { type: "object", properties: {
    op: { type: "string", enum: ["add", "edit", "move", "remove", "connect", "disconnect", "reconnect", "edit_edge"] },
    node: { ...NODE, description: "add: the new card; reconnect: the id of the card the end moves to" }, edge: { ...EDGE, description: "connect: the new connection" },
    id: { type: "string", description: "edit, remove, disconnect, reconnect, edit_edge: the card or connection" }, ids: { type: "array", items: text, description: "move: the cards" }, dx: number, dy: number,
    text, x: number, y: number, width: number, height: number, color: text, label: text, end: { type: "string", enum: ["from", "to"] }, side }, required: ["op"] } } }, ["path", "changes"]) },
  { offered: (host) => host.createDrawing && host.drawingElements, spec: spec("create_drawing", `Create an Excalidraw drawing. Give shapes ids and bind arrows with start and end. ${CARD}`,
    { ...place, elements: { type: "array", items: ELEMENT } }, ["title", "elements"]) },
  { offered: (host) => host.drawingElements, spec: spec("edit_drawing", `Change an Excalidraw drawing after reading it. The changes apply in order, all or none. ${CARD}`,
    { path: text, changes: { type: "array", items: { type: "object", properties: { op: { type: "string", enum: ["add", "update", "delete"] }, id: { type: "string", description: "update, delete: the element" }, element: ELEMENT }, required: ["op"] } } }, ["path", "changes"]) },
  { offered: (host) => host.importAttachment && host.readArtifact, spec: spec("create_artifact", `Create an artifact: an interactive page kept as its own file, which opens on the whole panel. It is test-run first; when the test finds problems you get them instead and call the tool again. ${CARD}\nRules:\n${ARTIFACT_RULES}\n${DATA_RULES}`,
    { ...place, html: text }, ["title", "html"]) },
  { offered: (host) => host.readArtifact, spec: spec("replace_in_artifact", `Replace one exact passage of an artifact's page after reading it. \`find\` must occur exactly once. The result is test-run first. ${CARD}`,
    { path: text, find: text, replace: text }, ["path", "find", "replace"]) },
  { offered: (host) => host.createObject, spec: spec("create_object", `Create an object of a type the vault has (see list_object_types). ${CARD}`,
    { type: text, title: text, properties: { type: "object", description: "Declared properties as text; dates YYYY-MM-DD" } }, ["type", "title"]) },
  { offered: () => true, spec: spec("set_properties", `Set or remove properties of a note or object. ${CARD}`,
    { path: text, set: { type: "object", description: "Names and values" }, remove: { type: "array", items: text } }, ["path"]) },
  { offered: (host) => host.createObjectType, spec: spec("create_object_type", "Create a new object type, for example Recipe. The user is always asked first.",
    { name: text, plural: text, icon: { type: "string", description: "A simple icon name such as book, star or tag" }, properties: { type: "array", items: { type: "object", properties: { key: text, kind: { type: "string", enum: ["text", "number", "date", "checkbox", "list", "link"], description: "text with choices is one choice, such as a status; list is several values" },
      target: { type: "string", description: "The type a link points at; left out, any note" }, choices: { type: "array", items: text, description: "text only: the options offered" } }, required: ["key", "kind"] } } }, ["name"]) },
  { offered: (host) => host.addTask && host.newTaskLine, spec: spec("add_task", `Add a task at the end of a note, or to today's daily note without one. To place it under a heading, write the line \"- [ ] Text #task\" with replace_in_note. ${CARD}`,
    { text, path: { type: "string", description: "The note; leave out for today's daily note" }, ...TASK_FIELDS, tags: { type: "array", items: text }, detail: { type: "string", description: "More text, kept indented under the task" } }, ["text"]) },
  { offered: (host) => host.planTaskEdit && host.noteTasks, spec: spec("edit_task", `Change a task's text, detail or fields; an empty string removes a field. ${CARD}`, { ...THIS_TASK, text: { type: "string", description: "The new text" }, detail: { type: "string", description: "All of the text indented under the task" }, ...TASK_FIELDS }, ["path", "task"]) },
  { offered: (host) => host.planTaskEdit && host.noteTasks, spec: spec("complete_task", `Mark a task done, or open again. A repeating task gets its next one. ${CARD}`, { ...THIS_TASK, done: { type: "boolean", description: "false opens it again" } }, ["path", "task"]) },
];

export function json(value: unknown) { return JSON.stringify(value); }

export const taskFacts = (task: VaultTask) => ({ path: task.path, line: task.line, text: task.text, status: task.status, ...(task.detail ? { detail: task.detail } : {}), due: task.due, scheduled: task.scheduled,
  priority: task.priority, repeat: task.repeat, ...(task.tags.length ? { tags: task.tags } : {}) });
/** Tasks as the model reads them, each with the project it belongs to; for a page also the revision of their note. */
export async function taskRows(host: NoteHost, tasks: readonly VaultTask[], revisions = false) {
  const projects = await projectsOf(host, tasks);
  return tasks.map((task, at) => ({ ...taskFacts(task), ...(projects[at] ? { project: projects[at] } : {}), ...(revisions ? { revision: task.revision } : {}) }));
}

const KINDS = { canvas: /\.canvas$/i, drawing: /\.excalidraw(\.md)?$/i, artifact: /\.html$/i };
const EXTENSION = /\.(canvas|excalidraw\.md|excalidraw|artifact\.html|html)$/i;
const LIMIT = 40_000;
const cut = (value: string, whole = false) => !whole && value.length > LIMIT ? `${value.slice(0, LIMIT)}\n[…cut: it is longer]` : value;

const bareName = (path: string) => path.replace(EXTENSION, "").toLowerCase();

/** The one file of a kind the model named, by path or by name. */
export async function resolveFile(host: NoteHost, named: string, kind: keyof typeof KINDS): Promise<string> {
  const wanted = named.trim().replace(/^\[\[|\]\]$/g, "").split("|")[0].replace(/^\/+/, "");
  const files = (await pathsOf(host, { names: [wanted, bareName(wanted)] })).filter((path) => KINDS[kind].test(path) && !path.split("/").some((part) => part.startsWith(".")));
  const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  const found = files.includes(wanted) ? [wanted] : files.filter((path) => bareName(path) === bareName(wanted));
  const matches = found.length ? found : files.filter((path) => bareName(base(path)) === bareName(wanted));
  needs(matches.length, `No ${kind} matches “${named}”. Use list_files to find it.`);
  needs(matches.length === 1, `More than one ${kind} is named “${named}”: ${matches.slice(0, 5).join(", ")}. Give the whole path.`);
  return matches[0];
}

export async function noteAt(host: NoteHost, named: unknown): Promise<string> {
  const path = await resolvePath(host, str(named));
  needs(path, `No note matches “${str(named)}”.`);
  return path;
}

/** The one task in a note the model means. */
export async function taskAt(host: NoteHost, args: Record<string, unknown>) {
  const path = await noteAt(host, args.path);
  const note = await host.readNote(path);
  const filter = await host.taskFilter?.() ?? "#task";
  const wanted = str(args.task).trim();
  const same = (await host.noteTasks!(note.source, path, filter)).filter((task) => task.text.trim() === wanted);
  const found = same.length > 1 && args.line !== undefined ? same.filter((task) => task.line === Number(args.line)) : same;
  needs(found.length, `${path} has no task “${wanted}”. List the tasks again and use the text exactly.`);
  needs(found.length === 1, `${path} has this task ${found.length} times. Say which line.`);
  return { path, note, filter, task: { ...found[0], revision: note.revision } as VaultTask };
}

export async function runVaultRead(call: ToolCall, context: { host: NoteHost; report?: Report; whole?: boolean }): Promise<string | null> {
  const { host, whole } = context;
  const { args } = call;
  const read = (label: string, paths: string[] = []) => context.report?.({ kind: "read", label, paths });
  switch (call.name) {
    case "list_files": {
      const kind = str(args.kind);
      const found: Record<string, string[]> = {};
      const asked = await findPaths(host, KIND_ASKS);
      for (const path of asked.flatMap(({ paths }) => paths)) {
        const of = fileKindOf(path);
        if (of && of !== "attachment" && (!kind || of === kind)) (found[of] ??= []).push(path);
      }
      read(`Listed ${kind || "files"}`);
      return json(Object.fromEntries(Object.entries(found).map(([name, paths]) => [name, whole ? paths : paths.slice(0, 200)])));
    }
    case "read_canvas": {
      const path = await resolveFile(host, str(args.path), "canvas");
      const note = await host.readNote(path);
      read("Read", [path]);
      let canvas: { nodes?: unknown; edges?: unknown };
      try { canvas = JSON.parse(note.source || "{}"); } catch { return `${path} is not a readable canvas.`; }
      return cut(json({ path, nodes: canvas.nodes ?? [], edges: canvas.edges ?? [] }), whole);
    }
    case "read_drawing": {
      const path = await resolveFile(host, str(args.path), "drawing");
      const { scene } = await host.readDrawing(path, (await host.readNote(path)).source);
      const { elements } = await host.drawingElements!({ scene });
      read("Read", [path]);
      return cut(json({ path, elements }), whole);
    }
    case "read_artifact": {
      const path = await resolveFile(host, str(args.path), "artifact");
      const artifact = await host.readArtifact!(path, { kind: "file" });
      read("Read", [path]);
      return cut(`${path}\n\n${artifact.source}${artifact.records.length ? `\n\nSaved data: ${json(artifact.records.slice(-50))}` : ""}`);
    }
    case "list_object_types": {
      const { types } = await host.objectTypes!();
      read("Looked at the object types");
      return json(types.map(({ name, folder, properties }) => ({ name, folder, properties })));
    }
    case "list_objects": {
      const { types } = await host.objectTypes!();
      const type = types.find((item) => item.name.toLowerCase() === str(args.type).trim().toLowerCase());
      needs(type, `There is no type “${str(args.type)}”. The types are: ${types.map((item) => item.name).join(", ") || "none"}.`);
      const [found] = await findPaths(host, [{ ...objectAsk(type), limit: whole ? MOST : 2_000 }]);
      const paths = objectsOfType(type, found.paths);
      const total = paths.length + found.total - found.paths.length;
      const rows = await inTurns(whole ? paths : paths.slice(0, 60), async (path) => {
        const { properties } = await host.properties((await host.readNote(path)).source);
        return { path, properties: Object.fromEntries(properties ?? []) };
      });
      read(`Listed the objects of type ${type.name}`);
      return cut(json({ total, objects: rows }), whole);
    }
    case "query_tasks": {
      const found = await host.queryTasks!(str(args.query), localDate(new Date()));
      read("Looked up tasks");
      return json({ total: found.total ?? found.tasks.length, tasks: await taskRows(host, whole ? found.tasks : found.tasks.slice(0, 100), whole) });
    }
  }
  return null;
}

/** The folder and the safe name of a new file. */
function fileFor(args: Record<string, unknown>, extension: string) {
  const title = str(args.title).trim().replace(EXTENSION, "").trim();
  needs(title && !/[\\/:*?"<>|#^[\]]/.test(title) && !title.startsWith("."), "The title is empty or has a character a file name cannot hold.");
  const folder = str(args.folder).trim().replace(/^\/+|\/+$/g, "");
  return { name: `${title}${extension}`, folder, path: `${folder ? `${folder}/` : ""}${title}${extension}` };
}

/** A new file through the same import a dropped file takes: it never overwrites, and may get another free name. */
function newFile(host: NoteHost, { name, folder, path }: ReturnType<typeof fileFor>, content: string, after: string): ProposedChange {
  const preview = { path, before: "", after };
  return { id: changeId(), title: `Create ${path}`, preview, reversible: !!host.deleteNote, creates: true,
    async apply() {
      const saved = await host.importAttachment!({ name, folder, bytes: new TextEncoder().encode(content) });
      preview.path = saved.path;
      if (companionPath(saved.path)) fileEdited(host, saved.path, true);
      return removeCreated(host, saved.path, (await host.readNote(saved.path)).revision);
    } };
}

const quote = (value: unknown) => { const words = str(value).replace(/\s+/g, " ").trim(); return words ? `“${words.length > 80 ? `${words.slice(0, 79)}…` : words}”` : ""; };
const cardLine = (node: Record<string, unknown>) => `${str(node.type) || "text"} ${quote(node.text ?? node.file ?? node.url ?? node.label) || str(node.id)}`;

/** A card with what the model may leave out filled in. */
function newNode(value: unknown, index: number): CanvasNewNode {
  const node = record(value);
  const type = str(node.type) || (node.file ? "file" : node.url ? "link" : "text");
  const size = type === "group" ? [600, 400] : type === "file" ? [400, 400] : [260, 80];
  const whole = (given: unknown, other: number) => Number.isFinite(Number(given)) && given !== null && given !== undefined && given !== "" ? Math.round(Number(given)) : other;
  const id = str(node.id).trim();
  needs(id, "Every card needs an id.");
  return { id, type, x: whole(node.x, index % 4 * 320), y: whole(node.y, Math.floor(index / 4) * 140), width: whole(node.width, size[0]), height: whole(node.height, size[1]),
    ...(node.color ? { color: str(node.color) } : {}), ...(type === "text" ? { text: str(node.text) } : type === "file" ? { file: str(node.file) }
      : type === "link" ? { url: str(node.url) } : node.label ? { label: str(node.label) } : {}) } as CanvasNewNode;
}

function newEdge(value: unknown, taken: Set<string>): CanvasNewEdge {
  const edge = record(value);
  let id = str(edge.id).trim() || `${str(edge.fromNode)}-${str(edge.toNode)}`;
  if (!edge.id) for (let n = 2; taken.has(id); n++) id = `${str(edge.fromNode)}-${str(edge.toNode)}-${n}`;
  taken.add(id);
  const kept = Object.fromEntries(["fromSide", "toSide", "label", "color"].flatMap((key) => edge[key] ? [[key, str(edge[key])]] : []));
  return { id, fromNode: str(edge.fromNode), toNode: str(edge.toNode), ...kept };
}

type Canvas = { nodes?: Record<string, unknown>[]; edges?: Record<string, unknown>[] };
const parsed = (source: string): Canvas => { try { return JSON.parse(source || "{}") as Canvas; } catch { throw new Error("The canvas could not be read."); } };

async function applied(host: NoteHost, source: string, changes: CanvasChange[]): Promise<{ patch: Patch; result: string }> {
  const patch = await host.planCanvasChanges(source, changes).catch((error: { message?: string }) => { throw new Error(error?.message ?? "The canvas could not be changed."); });
  needs(patch, "Nothing would change.");
  return { patch, result: spliced(source, patch) };
}

export function spliced(source: string, patch: Patch): string {
  const all = new TextEncoder().encode(source), decode = (part: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(part);
  return decode(all.slice(0, patch.startByte)) + patch.replacement + decode(all.slice(patch.endByte));
}

/** The lines that differ between two lists, for a card that would otherwise show JSON. */
function differences(before: string[], after: string[]) {
  const left = [...before], added: string[] = [];
  for (const line of after) { const at = left.indexOf(line); if (at < 0) added.push(line); else left.splice(at, 1); }
  return { before: left.join("\n"), after: added.join("\n") || (left.length ? "(removed)" : "") };
}

function canvasLines(canvas: Canvas): string[] {
  const nodes = canvas.nodes ?? [];
  const name = (id: unknown) => { const node = nodes.find((item) => item.id === id); return node ? quote(node.text ?? node.file ?? node.url ?? node.label) || str(id) : str(id); };
  return [...nodes.map((node) => `${cardLine(node)} at ${node.x}, ${node.y}, ${node.width} × ${node.height}${node.color ? `, color ${node.color}` : ""}`),
    ...(canvas.edges ?? []).map((edge) => `${name(edge.fromNode)} → ${name(edge.toNode)}${edge.label ? ` ${quote(edge.label)}` : ""}${edge.color ? `, color ${edge.color}` : ""}`)];
}

function drawingLines(elements: Json[]): string[] {
  const all = elements.map(record);
  const name = (id: unknown) => { const element = all.find((item) => item.id === id); return quote(element?.text) || str(id); };
  return all.filter((element) => !element.container).map((element) => `${element.type} ${element.start || element.end ? `${name(element.start)} → ${name(element.end)}` : quote(element.text)} at ${Math.round(Number(element.x))}, ${Math.round(Number(element.y))}, ${Math.round(Number(element.width))} × ${Math.round(Number(element.height))}, ${element.stroke_color} on ${element.background_color}`);
}

const patchOf = (host: NoteHost, path: string, note: { source: string; revision: string }, patch: Patch, title: string, before: string, after: string) =>
  patchChange(host, path, note.revision, note.source, patch.startByte, patch.endByte, patch.replacement, title, { path, before, after });

function taskFields(args: Record<string, unknown>, empty: boolean): TaskFields {
  const fields: TaskFields = {};
  for (const key of ["due", "scheduled", "start", "time", "priority", "repeat"] as const) {
    if (args[key] === undefined) continue;
    const value = str(args[key]).trim();
    if (value) fields[key] = value; else if (empty) fields[key] = null;
  }
  return fields;
}

const lineOf = (source: string, at: number, end: number) => new TextDecoder().decode(new TextEncoder().encode(source).slice(at, end));

export async function proposeVaultWrite(call: ToolCall, { host, daily }: { host: NoteHost; daily?: DailySettings }): Promise<ProposedChange> {
  const { args } = call;
  const tool = VAULT_WRITES.find((item) => item.spec.name === call.name);
  needs(tool, `Unknown tool ${call.name}.`);
  needs(tool.offered(host), "This vault cannot do that.");
  switch (call.name) {
    case "create_canvas": {
      const file = fileFor(args, ".canvas");
      const taken = new Set<string>();
      const changes: CanvasChange[] = [...list(args.nodes).map((node, index) => ({ op: "add" as const, node: newNode(node, index) })),
        ...list(args.edges).map((edge) => ({ op: "connect" as const, edge: newEdge(edge, taken) }))];
      needs(changes.length, "The canvas needs at least one card.");
      const { result } = await applied(host, "{\"nodes\":[],\"edges\":[]}\n", changes);
      return newFile(host, file, result, canvasLines(parsed(result)).join("\n"));
    }
    case "change_canvas": {
      const path = await resolveFile(host, str(args.path), "canvas");
      const note = await host.readNote(path);
      const was = parsed(note.source);
      const taken = new Set((was.edges ?? []).map((edge) => str(edge.id)));
      const changes = list(args.changes).map((value, index) => {
        const change = record(value);
        if (change.op === "add") return { op: "add", node: newNode(change.node, (was.nodes?.length ?? 0) + index) };
        if (change.op === "connect") return { op: "connect", edge: newEdge(change.edge, taken) };
        if (change.op === "reconnect") return { ...change, node: typeof change.node === "string" ? change.node : str(record(change.node).id) };
        // An empty string takes the color or label away.
        return Object.fromEntries(Object.entries(change).map(([key, item]) => [key, item === "" && (key === "color" || (key === "label" && change.op === "edit_edge")) ? null : item]));
      }) as CanvasChange[];
      needs(changes.length, "Nothing to change.");
      const { patch, result } = await applied(host, note.source, changes);
      const shown = differences(canvasLines(was), canvasLines(parsed(result)));
      const change = patchOf(host, path, note, patch, `Edit ${path}`, shown.before, shown.after);
      return changes.some((item) => item.op === "remove" || item.op === "disconnect") ? { ...change, ask: true } : change;
    }
    case "create_drawing": {
      const file = fileFor(args, ".excalidraw.md");
      const elements = list<Json>(args.elements);
      needs(elements.length, "The drawing needs at least one element.");
      const made = await host.drawingElements!({ ops: elements.map((element) => ({ op: "add", element })), seed: file.path });
      const preview = { path: file.path, before: "", after: drawingLines(made.elements).join("\n") };
      return { id: changeId(), title: `Create ${file.path}`, preview, reversible: !!host.deleteNote, creates: true,
        async apply() {
          const saved = await host.createDrawing!(file.path, made.scene);
          preview.path = saved.path;
          return removeCreated(host, saved.path, saved.revision);
        } };
    }
    case "edit_drawing": {
      const path = await resolveFile(host, str(args.path), "drawing");
      const note = await host.readNote(path);
      const { scene } = await host.readDrawing(path, note.source);
      const ops = list(args.changes).map((value): Json => {
        const { op, id, element, ...rest } = record(value) as Record<string, Json>;
        return op === "add" ? { op, element: element ?? { id, ...rest } } : op === "delete" ? { op, id }
          // The element's kind cannot change, and its id is the one above.
          : { op, ...rest, ...Object.fromEntries(Object.entries(record(element)).filter(([key]) => key !== "id" && key !== "type")) as Record<string, Json>, id: id ?? record(element).id as Json };
      });
      needs(ops.length, "Nothing to change.");
      const was = await host.drawingElements!({ scene });
      const made = await host.drawingElements!({ scene, ops, seed: note.revision });
      const patch = await host.planDrawingSave(path, note.source, made.scene);
      needs(patch, "Nothing would change.");
      const shown = differences(drawingLines(was.elements), drawingLines(made.elements));
      const change = patchOf(host, path, note, patch, `Edit ${path}`, shown.before, shown.after);
      return ops.some((op) => record(op).op === "delete") ? { ...change, ask: true } : change;
    }
    case "create_artifact": {
      const html = str(args.html);
      needs(html.trim() && html.length <= 500_000, "The page is empty or too long.");
      return { ...newFile(host, fileFor(args, ".artifact.html"), html, html), page: html };
    }
    case "replace_in_artifact": {
      const path = await resolveFile(host, str(args.path), "artifact");
      const note = await host.readNote(path);
      const find = str(args.find), replace = str(args.replace);
      const plan = planReplace(note.source, find, replace);
      needs(plan.ok, plan.ok ? "" : plan.reason);
      const states = [...note.source.matchAll(/<script\b[^>]*data-frostflake-state[\s\S]*?<\/script\s*>/gi)];
      needs(states.every((state) => plan.index + find.length <= state.index || plan.index >= state.index + state[0].length), "That passage is the artifact's saved data, not its page.");
      const change = patchOf(host, path, note, { startByte: plan.startByte, endByte: plan.startByte + bytes(find), replacement: replace }, `Edit ${path}`, find, replace);
      return { ...change, ...(replace.trim() ? {} : { ask: true }), page: note.source.slice(0, plan.index) + replace + note.source.slice(plan.index + find.length) };
    }
    case "create_object": {
      const { types } = await host.objectTypes!();
      const type = types.find((item) => item.name.toLowerCase() === str(args.type).trim().toLowerCase());
      needs(type, `There is no type “${str(args.type)}”. The types are: ${types.map((item) => item.name).join(", ") || "none"}.`);
      const title = str(args.title).trim();
      needs(title, "The title is empty.");
      const properties = Object.fromEntries(Object.entries(record(args.properties)).map(([key, value]) => [key, Array.isArray(value) ? value.map(str).join(", ") : str(value)]));
      const unknown = Object.keys(properties).filter((key) => !type.properties.some((property) => property.key === key));
      needs(!unknown.length, `${type.name} has no property ${unknown.join(", ")}. It has: ${type.properties.map((property) => property.key).join(", ") || "none"}.`);
      const folder = type.folder.includes("{{") ? "" : type.folder.replace(/\/+$/, "");
      const preview = { path: `${folder ? `${folder}/` : ""}${title}.md`, before: "", after: [title, ...Object.entries(properties).map(([key, value]) => `${key}: ${value}`)].join("\n") };
      return { id: changeId(), title: `Create ${type.name} “${title}”`, preview, reversible: !!host.deleteNote, creates: true,
        async apply() {
          const saved = await host.createObject!({ type: type.name, title, properties });
          preview.path = saved.path;
          return removeCreated(host, saved.path, saved.revision);
        } };
    }
    case "set_properties": {
      const path = await noteAt(host, args.path);
      const note = await host.readNote(path);
      const set = record(args.set) as Record<string, Json>, remove = list<string>(args.remove).map(str);
      const patch = await host.planPropertyEdit(note.source, { set, remove }).catch((error: { message?: string }) => { throw new Error(error?.message ?? "The properties could not be changed."); });
      needs(patch, "Nothing would change.");
      const now = new Map((await host.properties(note.source)).properties ?? []);
      const say = (key: string, value: Json | undefined) => value === undefined ? "" : `${key}: ${typeof value === "string" ? value : json(value)}`;
      const keys = [...Object.keys(set), ...remove];
      return patchOf(host, path, note, patch, `Edit ${path}`, keys.map((key) => say(key, now.get(key))).filter(Boolean).join("\n"),
        [...Object.keys(set).map((key) => say(key, set[key])), ...remove.map((key) => `(${key} removed)`)].join("\n"));
    }
    case "create_object_type": {
      const name = str(args.name).trim();
      needs(name, "The type needs a name.");
      const properties = list(args.properties).map((value) => { const { key, kind, target, choices } = record(value);
        return { key: str(key), kind: str(kind) || "text", ...(target ? { target: str(target) } : {}), ...(list(choices).length ? { choices: list(choices).map(str) } : {}) } as ObjectProperty; });
      const preview = { path: name, before: "", after: [name, ...properties.map((property) => `${property.key} (${property.kind}${property.target ? ` to ${property.target}` : ""})`)].join("\n") };
      return { id: changeId(), title: `New type ${name}`, preview, reversible: false,
        async apply() {
          const made = await host.createObjectType!({ name, properties, ...(str(args.plural) ? { plural: str(args.plural) } : {}), ...(str(args.icon) ? { icon: str(args.icon) } : {}) });
          preview.path = made.template_path;
          return null;
        } };
    }
    case "add_task": {
      const words = str(args.text).replace(/\s+/g, " ").trim();
      needs(words, "The task is empty.");
      const details: NewTaskDetails = { fields: taskFields(args, false), ...(list(args.tags).length ? { tags: list(args.tags).map((tag) => str(tag).replace(/^#/, "")) } : {}),
        ...(str(args.detail).trim() ? { under: str(args.detail) } : {}) };
      const today = localDate(new Date());
      const line = await host.newTaskLine!(words, details, await host.taskFilter?.() ?? "#task", today);
      if (str(args.path).trim()) {
        const path = await noteAt(host, args.path);
        const note = await host.readNote(path);
        const end = bytes(note.source);
        const eol = note.source.includes("\r\n") ? "\r\n" : "\n";
        return patchOf(host, path, note, { startByte: end, endByte: end, replacement: `${note.source && !note.source.endsWith("\n") ? eol : ""}${line.replace(/\n/g, eol)}${eol}` }, `Add a task to ${path}`, "", line);
      }
      const preview = { path: "today's daily note", before: "", after: line };
      return { id: changeId(), title: "Add a task to today's daily note", preview, reversible: true,
        async apply() {
          const saved = await host.addTask!(words, undefined, daily, details);
          preview.path = saved.path;
          return async () => {
            const now = await host.readNote(saved.path);
            needs(now.revision === saved.revision, `${saved.path} changed after the task was added; remove the task there.`);
            await host.editNote({ path: saved.path, revision: saved.revision, patches: [{ startByte: saved.start_byte, endByte: saved.end_byte, replacement: "" }] });
          };
        } };
    }
    case "edit_task":
    case "complete_task": {
      const { path, note, filter, task } = await taskAt(host, args);
      const today = localDate(new Date());
      const done = call.name === "complete_task";
      const said = str(args.text).replace(/\s+/g, " ").trim(), fields = taskFields(args, true);
      const detail = done || args.detail === undefined ? undefined : str(args.detail);
      needs(done || said || detail !== undefined || Object.keys(fields).length, "Say what changes: the text, the detail or a field.");
      const wire = await host.planTaskEdit!(note.source, task, { kind: "update", today, filter,
        ...(done ? { status: args.done === false ? "open" : "done" } : { ...(said ? { text: said } : {}), ...(detail === undefined ? {} : { detail }), ...(Object.keys(fields).length ? { fields } : {}) }) })
        .catch((error: { message?: string; code?: string }) => { throw new Error(error?.message ?? error?.code ?? "The task could not be changed."); });
      needs(wire, "Nothing would change.");
      const patch = foldCompletion(wire, wire.nextLine, note.source)[0];
      const result = spliced(note.source, patch);
      const start = task.object ? patch.startByte : Math.min(task.start_byte, patch.startByte);
      const end = task.object ? patch.endByte : Math.max(task.end_byte, patch.endByte);
      return patchOf(host, path, note, patch, done ? `${args.done === false ? "Open again" : "Complete"} “${task.text}”` : `Edit the task “${task.text}”`,
        lineOf(note.source, start, end).trim(), lineOf(result, start, end + bytes(result) - bytes(note.source)).trim());
    }
  }
  throw new Error(`Unknown tool ${call.name}.`);
}
