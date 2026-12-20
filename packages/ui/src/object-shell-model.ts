// The object notebook shell, as pure decisions: which left-panel modes a
// notebook kind shows, the Objects rows (one per type plus the file kinds),
// the typed New menu, the Databases list of a folder notebook, the words of
// a schema change confirmation, the property mapping of a type change, and
// the Inbox of an object notebook with the plan of each of its actions.
// Nothing here reads or writes the vault: the views gather paths and
// properties through the host and apply the plans through its methods.

import type { Json, NotebookKind, ObjectProperty, ObjectType, SchemaChange, SchemaChangePlan, TypeChangeMode } from "./host";

type Translate = (key: string, fallback: string, values?: Record<string, string | number>) => string;
const plain: Translate = (_key, fallback, values) =>
  fallback.replace(/\{(\w+)\}/g, (whole, name: string) => (values && name in values ? String(values[name]) : whole));

// ---------- Left panel modes ----------

export type PanelMode = "files" | "tags" | "databases" | "objects";

/**
 * The left panel's modes. An object notebook has no file explorer and no
 * Tags tree: Objects is its only mode. A folder notebook (or a host that
 * does not say) keeps Files and Tags, and lists its `.base` files under
 * Databases.
 */
export function panelModes(kind: NotebookKind | null | undefined, tags: boolean): PanelMode[] {
  if (kind === "objects") return ["objects"];
  return tags ? ["files", "tags", "databases"] : ["files", "databases"];
}

/** The mode to show: the stored one when the notebook offers it (the old "objects" word means Databases in a folder notebook). */
export function resolvePanelMode(stored: string | null, modes: PanelMode[]): PanelMode {
  const wanted = stored === "objects" && !modes.includes("objects") ? "databases" : stored;
  return modes.find((mode) => mode === wanted) ?? modes[0];
}

// ---------- Objects rows ----------

export type FileKind = "tables" | "drawings" | "canvases" | "views" | "files";

export type ObjectRow =
  | { kind: "type"; id: string; label: string; icon: string; count: number; type: ObjectType }
  | { kind: "files"; id: FileKind; label: string; icon: string; count: number; paths: string[]; type?: ObjectType };

const TEMPLATES = /^Templates\//;
const HIDDEN = /(^|\/)\./;

/** The file kind of a vault path in an object notebook, or null for a typed note or a template. */
export function fileKindOf(path: string): Exclude<FileKind, "files"> | "attachment" | null {
  if (TEMPLATES.test(path) || HIDDEN.test(path)) return null;
  if (/\.(csv|tsv)$/i.test(path)) return "tables";
  if (/\.excalidraw(\.md)?$/i.test(path)) return "drawings";
  if (/\.canvas$/i.test(path)) return "canvases";
  if (/\.base$/i.test(path)) return "views";
  if (/\.md$/i.test(path)) return null;
  return "attachment";
}

/** Notes directly in a type's folder (its folder is flat), never its template. */
export function objectsOfType(type: ObjectType, paths: readonly string[]): string[] {
  const folder = type.folder.replace(/\/+$/, "");
  if (!folder || folder.includes("{{")) return [];
  const prefix = `${folder}/`;
  return paths.filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes("/")
    && /\.md$/i.test(path) && !/\.excalidraw\.md$/i.test(path) && path !== type.template);
}

/**
 * One row per type (name, count, icon), then Tables, Drawings, Canvases,
 * Views and Files. The built-in File type is the Files row (its wrappers are
 * the File objects); the Templates folder is never counted or listed.
 */
export function objectRows(types: readonly ObjectType[], paths: readonly string[], t: Translate = plain): ObjectRow[] {
  const visible = paths.filter((path) => !TEMPLATES.test(path) && !HIDDEN.test(path));
  const fileType = types.find((type) => type.name === "File");
  const rows: ObjectRow[] = types.filter((type) => type !== fileType).map((type) => ({
    kind: "type", id: `type:${type.name}`, label: type.name, icon: type.icon,
    count: objectsOfType(type, visible).length, type,
  }));
  const of = (kind: Exclude<FileKind, "files">) => visible.filter((path) => fileKindOf(path) === kind).sort(byName);
  const files = fileType ? objectsOfType(fileType, visible)
    : visible.filter((path) => fileKindOf(path) === "attachment");
  rows.push(
    { kind: "files", id: "tables", label: t("objects.tables", "Tables"), icon: "table", count: of("tables").length, paths: of("tables") },
    { kind: "files", id: "drawings", label: t("objects.drawings", "Drawings"), icon: "drawing", count: of("drawings").length, paths: of("drawings") },
    { kind: "files", id: "canvases", label: t("objects.canvases", "Canvases"), icon: "canvas", count: of("canvases").length, paths: of("canvases") },
    { kind: "files", id: "views", label: t("objects.views", "Views"), icon: "objects", count: of("views").length, paths: of("views") },
    { kind: "files", id: "files", label: t("objects.files", "Files"), icon: "file", count: files.length,
      paths: [...files].sort(byName), ...(fileType ? { type: fileType } : {}) },
  );
  return rows;
}

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function byName(a: string, b: string): number {
  return fileName(a).localeCompare(fileName(b)) || a.localeCompare(b);
}

/** A row's display name: the file name without the extensions the kind implies. */
export function objectFileTitle(path: string): string {
  return fileName(path).replace(/\.excalidraw\.md$|\.(md|csv|tsv|canvas|base|excalidraw)$/i, "");
}

/**
 * What an object notebook's switcher shows beside a path: the object's type
 * (by its type folder) or its file kind; null for a template, which is a
 * type's definition and not an object to open.
 */
export function objectTypeLabel(path: string, types: readonly ObjectType[], t: Translate = plain): string | null {
  if (TEMPLATES.test(path)) return null;
  const kind = fileKindOf(path);
  if (kind === "tables") return t("objects.table", "Table");
  if (kind === "drawings") return t("objects.drawing", "Drawing");
  if (kind === "canvases") return t("objects.canvas", "Canvas");
  if (kind === "views") return t("objects.view", "View");
  if (kind === "attachment") return t("objects.file", "File");
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  return types.find((type) => type.folder === folder)?.name ?? t("objects.untyped", "Note");
}

// ---------- New menu ----------

export type NewEntry =
  | { kind: "type"; type: string; icon: string; label: string }
  | { kind: "table" | "drawing" | "canvas"; label: string; icon: string };

/**
 * The New menu of an object notebook: "New <type>" for every type, the last
 * used type first (else Note), then a table, a drawing and a canvas. There is
 * no untyped note and no folder; File objects come from importing a file.
 */
export function newMenuEntries(types: readonly ObjectType[], lastUsed: string | null, extras: { drawing: boolean; files: boolean },
  t: Translate = plain): NewEntry[] {
  const usable = types.filter((type) => type.name !== "File");
  const first = usable.find((type) => type.name === lastUsed) ?? usable.find((type) => type.name === "Note");
  const ordered = first ? [first, ...usable.filter((type) => type !== first)] : usable;
  const entries: NewEntry[] = ordered.map((type) => ({
    kind: "type", type: type.name, icon: type.icon, label: t("objects.newType", "New {type}", { type: type.name }),
  }));
  if (extras.files) entries.push({ kind: "table", label: t("objects.newTable", "New table"), icon: "table" });
  if (extras.drawing) entries.push({ kind: "drawing", label: t("objects.newDrawing", "New drawing"), icon: "drawing" });
  if (extras.files) entries.push({ kind: "canvas", label: t("objects.newCanvas", "New canvas"), icon: "canvas" });
  return entries;
}

/** The bytes a new table or canvas starts with; both are created through the File import. */
export function newFileSeed(kind: "table" | "canvas"): { name: string; text: string } {
  return kind === "table"
    ? { name: "New table.csv", text: "Name,Notes\n,\n" }
    : { name: "New canvas.canvas", text: "{\"nodes\":[],\"edges\":[]}\n" };
}

// ---------- Databases (folder notebooks) ----------

export type DatabaseRow = { path: string; label: string; detail: string };

/**
 * Every `.base` file once, by name. When two bases share a name, each shows
 * its folder so the person can tell them apart.
 */
export function databaseRows(paths: readonly string[]): DatabaseRow[] {
  const bases = [...new Set(paths.filter((path) => /\.base$/i.test(path) && !HIDDEN.test(path)))].sort(byName);
  const names = new Map<string, number>();
  for (const path of bases) {
    const key = objectFileTitle(path).toLowerCase();
    names.set(key, (names.get(key) ?? 0) + 1);
  }
  return bases.map((path) => {
    const label = objectFileTitle(path);
    const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    const repeated = (names.get(label.toLowerCase()) ?? 0) > 1;
    return { path, label, detail: repeated ? (folder || "/") : "" };
  });
}

// ---------- Schema change confirmation ----------

export type SchemaSummary = { title: string; sentence: string; valueNote: string; count: number; withValues: number };

function countNoun(count: number, type: ObjectType): string {
  return count === 1 ? type.name : (type.plural ?? type.name);
}

/**
 * The exact words of a schema change confirmation, from the preview: how
 * many objects of the type change, whether the template changes, and for a
 * remove or rename how many of them hold a value that leaves the key.
 */
export function schemaChangeSummary(type: ObjectType, change: SchemaChange, plan: SchemaChangePlan, t: Translate = plain): SchemaSummary {
  const template = type.template_path ?? type.template;
  const changed = plan.files.filter((file) => file.splice !== null);
  const templateChanged = changed.some((file) => file.path === template);
  const objects = changed.filter((file) => file.path !== template);
  const count = objects.length;
  const withValues = objects.filter((file) => hasValue(file.former_value)).length;
  const values = { count, type: type.name, noun: countNoun(count, type), key: change.key,
    to: change.action === "rename" ? change.to : "" };
  const target = templateChanged
    ? (count ? t("objects.schemaTargetBoth", "{count} {noun} and the {type} template", values)
      : t("objects.schemaTargetTemplate", "the {type} template", values))
    : t("objects.schemaTargetObjects", "{count} {noun}", values);
  const sentence = change.action === "add"
    ? t("objects.schemaAdds", "Adds {key} to {target}.", { ...values, target })
    : change.action === "remove"
      ? t("objects.schemaRemoves", "Removes {key} from {target}.", { ...values, target })
      : t("objects.schemaRenames", "Renames {key} to {to} in {target}.", { ...values, target });
  const valueNote = change.action === "add" ? ""
    : withValues === 0 ? t("objects.schemaNoValues", "None of them has a value for {key}.", values)
      : change.action === "remove"
        ? t("objects.schemaRemoveValues", "{withValues} of them have a value for {key}; after this it is kept only in version history.", { ...values, withValues })
        : t("objects.schemaRenameValues", "{withValues} of them have a value for {key}; it moves to {to}.", { ...values, withValues });
  const title = change.action === "add" ? t("objects.schemaAddTitle", "Add a property to {type}", values)
    : change.action === "remove" ? t("objects.schemaRemoveTitle", "Remove a property from {type}", values)
      : t("objects.schemaRenameTitle", "Rename a property of {type}", values);
  return { title, sentence, valueNote, count, withValues };
}

function hasValue(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/** A plain sentence for a refused schema or type operation; never the internal error code. */
export function operationProblem(error: unknown, t: Translate = plain): string {
  const failure = error as { code?: string; kind?: string; message?: string } | null;
  const code = failure?.code ?? failure?.kind ?? "";
  if (code === "conflict" || code === "stale" || code === "stale_preview" || code === "changed") {
    return t("objects.opChanged", "A note changed since this was prepared, so nothing was changed. Review it again.");
  }
  if (code === "invalid_receipt") return t("objects.opUndoGone", "This change can no longer be undone here. Nothing was changed.");
  if (code === "property_kind_mismatch") return t("objects.opKind", "A value does not fit the property it would move to. Nothing was changed.");
  if (code === "duplicate_destination_property") return t("objects.opDuplicate", "Two properties would go to the same place. Choose one of them. Nothing was changed.");
  if (code === "exists" || code === "equivalent_exists") return t("objects.opExists", "An object with this name already exists there. Nothing was changed.");
  if (code === "read_only") return t("objects.readOnly", "This vault is open read-only.");
  if (code === "property_exists" || code === "duplicate_property") return t("objects.opPropertyExists", "This type already has that property. Nothing was changed.");
  if (code === "unknown_property") return t("objects.opUnknownProperty", "This type has no such property. Nothing was changed.");
  return t("objects.opFailed", "This could not be done, so nothing was changed.");
}

/** A property key a person may add or rename to: a plain YAML key that is not reserved. */
export function propertyKeyProblem(key: string, existing: readonly string[], t: Translate = plain): string {
  const clean = key.trim();
  if (!clean) return t("objects.keyEmpty", "Give the property a name.");
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_ -]*$/u.test(clean)) return t("objects.keyChars", "Use letters, numbers, spaces, - or _ in a property name.");
  if (clean === "type" || clean === "frostflake") return t("objects.keyReserved", "{key} is used by Frostflake itself.", { key: clean });
  if (existing.includes(clean)) return t("objects.opPropertyExists", "This type already has that property. Nothing was changed.");
  return "";
}

// ---------- Type change mapping ----------

export type MappingRow = { from: string; value: Json; to: string | null };
export type MappingState = { mode: "map" | "template"; rows: MappingRow[] };

const CAPTURE_KEYS = new Set(["type", "frostflake", "processed", "processed_to", "source", "inbox"]);

/**
 * The starting mapping: each old property goes to the new type's property of
 * the same name, else it is dropped. `type` and the definition block are not
 * properties to map; an Inbox item's processing fields stay behind.
 */
export function initialMapping(properties: readonly [string, Json][], destination: ObjectType): MappingState {
  const keys = new Set(destination.properties.map((property) => property.key));
  const rows = properties.filter(([key]) => !CAPTURE_KEYS.has(key))
    .map(([from, value]) => ({ from, value, to: keys.has(from) ? from : null }));
  return { mode: "map", rows };
}

/** Points one old property at a new one (or drops it); a destination taken by another row is freed there. */
export function remap(state: MappingState, from: string, to: string | null): MappingState {
  return {
    ...state,
    rows: state.rows.map((row) => row.from === from ? { ...row, to }
      : to !== null && row.to === to ? { ...row, to: null } : row),
  };
}

/** The core's mode for the mapping; a dropped property is named with null so the preview says so. */
export function mappingMode(state: MappingState): TypeChangeMode {
  if (state.mode === "template") return { mode: "template" };
  return { mode: "map", mapping: Object.fromEntries(state.rows.map((row) => [row.from, row.to])) };
}

/** Kept and dropped counts for the dialog's summary line. */
export function mappingCounts(state: MappingState): { kept: number; dropped: number } {
  if (state.mode === "template") return { kept: 0, dropped: state.rows.length };
  const kept = state.rows.filter((row) => row.to !== null).length;
  return { kept, dropped: state.rows.length - kept };
}

/** A property value as text for `createObject`, which takes declared values as text. */
export function valueText(value: Json): string {
  if (value === null) return "";
  if (Array.isArray(value)) return value.map((item) => valueText(item)).filter(Boolean).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** The new object's property values from the mapping (only kept, non-empty values). */
export function mappedProperties(state: MappingState, destination: ObjectType): Record<string, string> {
  if (state.mode === "template") return {};
  const declared = new Set(destination.properties.map((property: ObjectProperty) => property.key));
  const out: Record<string, string> = {};
  for (const row of state.rows) {
    if (row.to === null || !declared.has(row.to)) continue;
    const text = valueText(row.value);
    if (text) out[row.to] = text;
  }
  return out;
}

// ---------- Object notebook Inbox ----------

export type InboxItem = {
  path: string;
  title: string;
  source: string;
  created: string;
  preview: string;
  processed: boolean;
  /** The `processed_to` link target (without brackets), or "" when none. */
  processedTo: string;
};

function prop(properties: readonly [string, Json][], key: string): Json | undefined {
  return properties.find(([name]) => name === key)?.[1];
}

function text(value: Json | undefined): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

/** The target of a `[[...]]` link value, without its alias or heading. */
export function linkTarget(value: Json | undefined): string {
  const raw = text(value);
  const match = raw.match(/^\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]$/);
  return match ? match[1].trim() : "";
}

/** An object notebook's Inbox item, or null for any other note. */
export function toInboxItem(candidate: { path: string; properties: [string, Json][]; preview?: string }): InboxItem | null {
  if (text(prop(candidate.properties, "type")) !== "Inbox item") return null;
  const flag = prop(candidate.properties, "processed");
  const processed = flag === true || (typeof flag === "string" && flag.trim().toLowerCase() === "true");
  const name = candidate.path.slice(candidate.path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  return {
    path: candidate.path,
    title: text(prop(candidate.properties, "title")) || name,
    source: text(prop(candidate.properties, "source")) || text(prop(candidate.properties, "inbox")),
    created: text(prop(candidate.properties, "created")),
    preview: candidate.preview ?? "",
    processed,
    processedTo: linkTarget(prop(candidate.properties, "processed_to")),
  };
}

function newer(a: InboxItem, b: InboxItem): number {
  if (a.created !== b.created) {
    if (!a.created) return 1;
    if (!b.created) return -1;
    return a.created < b.created ? 1 : -1;
  }
  return a.path < b.path ? 1 : a.path > b.path ? -1 : 0;
}

/** Unprocessed items first (newest first), processed ones below (newest first). */
export function inboxOrder(candidates: readonly { path: string; properties: [string, Json][]; preview?: string }[]): { open: InboxItem[]; processed: InboxItem[] } {
  const items = candidates.map(toInboxItem).filter((item): item is InboxItem => item !== null);
  return {
    open: items.filter((item) => !item.processed).sort(newer),
    processed: items.filter((item) => item.processed).sort(newer),
  };
}

/** A wikilink to a vault path, as `processed_to` stores it (no `.md`). */
export function wikilink(path: string): string {
  return `[[${path.replace(/\.md$/i, "")}]]`;
}

export type InboxAction =
  | { kind: "convert"; type: string }
  | { kind: "append"; target: string }
  | { kind: "processed" };

export type InboxPlan = {
  /** The item's properties after the action. */
  mark: { set: Record<string, Json> };
  /** For Append: the text added at the end of the target. */
  append?: string;
};

/** The heading an appended capture goes under: the day it was appended. */
export function appendHeading(day: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `## ${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

/**
 * The text added at the end of `target` for an appended capture: a blank
 * line, a dated heading and the capture's body, ending in one line break.
 * The target's own line endings are kept.
 */
export function appendText(target: string, body: string, day: Date): string {
  const eol = target.includes("\r\n") ? "\r\n" : "\n";
  const lead = !target ? "" : target.endsWith("\n") ? eol : `${eol}${eol}`;
  const content = body.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "").split("\n").join(eol);
  return `${lead}${appendHeading(day)}${eol}${eol}${content}${content ? eol : ""}`;
}

/** The captured text added below a converted object's own body, keeping its line endings. */
export function convertBodyText(target: string, body: string, title = ""): string {
  const eol = target.includes("\r\n") ? "\r\n" : "\n";
  let lines = body.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "").split("\n");
  // The new object already opens with its own `# Title`: the capture's same heading is not repeated.
  if (title && lines[0]?.replace(/^#\s+/, "").trim() === title.trim() && /^#\s/.test(lines[0])) {
    lines = lines.slice(1);
    while (lines.length && !lines[0].trim()) lines.shift();
  }
  const content = lines.join(eol);
  if (!content.trim()) return "";
  const lead = !target ? "" : target.endsWith("\n") ? eol : `${eol}${eol}`;
  return `${lead}${content}${eol}`;
}

/** What each Inbox action does to the item (and, for Append, to the target). */
export function planInboxAction(action: InboxAction, result: { path?: string; body?: string; target?: string; day?: Date } = {}): InboxPlan {
  if (action.kind === "processed") return { mark: { set: { processed: true } } };
  const to = action.kind === "append" ? action.target : result.path ?? "";
  const mark = { set: { processed: true, processed_to: wikilink(to) } as Record<string, Json> };
  if (action.kind === "append") {
    return { mark, append: appendText(result.target ?? "", result.body ?? "", result.day ?? new Date()) };
  }
  return { mark };
}

/**
 * The patch that puts a note's earlier bytes back over its current text: one
 * whole-file replacement, applied only at the revision our own write left.
 */
export function restorePatch(current: string, earlier: string): { startByte: number; endByte: number; replacement: string } {
  return { startByte: 0, endByte: new TextEncoder().encode(current).length, replacement: earlier };
}

/** A title for the converted object: the item's title, else its first line. */
export function convertTitle(item: { title: string; preview: string }): string {
  return (item.title || item.preview || "Untitled").split(/\r?\n/)[0].slice(0, 120).trim() || "Untitled";
}
