// The object notebook shell, as pure decisions: which left-panel modes a
// notebook kind shows, the Objects rows (one per type plus the file kinds),
// the typed New menu, the Databases list of a folder notebook, the words of
// a schema change confirmation, the property mapping of a type change, and
// the Inbox of an object notebook with the plan of each of its actions.
// Nothing here reads or writes the vault: the views gather paths and
// properties through the host and apply the plans through its methods.

import { dateLink } from "./units.ts";
import { typeColor } from "./type-color.ts";
import type { Json, NotebookKind, ObjectProperty, ObjectType, PathAsk, PathsFound, TypeChangeMode } from "./host";
import { findIn, MOST } from "./vault-paths.ts";
import { objectListName, templatesOf, typeHint } from "./object-props.ts";
import { shownName } from "./note-names.ts";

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

export type FileKind = "tables" | "drawings" | "canvases" | "artifacts" | "views" | "files";

export type ObjectRow =
  /** `label` names several of them, as a person says it: Books, People. */
  | { kind: "type"; id: string; label: string; icon: string; count: number; type: ObjectType }
  | { kind: "files"; id: FileKind; label: string; icon: string; count: number; type?: ObjectType };

const TEMPLATES = /^Templates\//;
const HIDDEN = /(^|\/)\./;

/** Types with their own place in the app: Tasks, Daily and the Inbox. */
export const APP_TYPES = ["Task", "Daily", "Inbox item"];

/** An artifact: an interactive page kept as its own file. */
export const isArtifactPath = (path: string) => /\.artifact\.html$/i.test(path);

/** The file kind of a vault path in an object notebook, or null for a typed note or a template. */
export function fileKindOf(path: string): Exclude<FileKind, "files"> | "attachment" | null {
  if (TEMPLATES.test(path) || HIDDEN.test(path)) return null;
  if (/\.(csv|tsv)$/i.test(path)) return "tables";
  if (/\.excalidraw(\.md)?$/i.test(path)) return "drawings";
  if (/\.canvas$/i.test(path)) return "canvases";
  if (isArtifactPath(path)) return "artifacts";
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

/** What a kind of file is called, and its sign. */
export function fileKindLabel(kind: FileKind, t: Translate = plain): { label: string; icon: string } {
  switch (kind) {
    case "tables": return { label: t("objects.tables", "Tables"), icon: "table" };
    case "drawings": return { label: t("objects.drawings", "Drawings"), icon: "drawing" };
    case "canvases": return { label: t("objects.canvases", "Canvases"), icon: "canvas" };
    case "artifacts": return { label: t("objects.artifacts", "Artifacts"), icon: "artifact" };
    case "views": return { label: t("objects.views", "Views"), icon: "objects" };
    case "files": return { label: t("objects.files", "Files"), icon: "file" };
  }
}

/** Asks for the objects of a type; its own template may be among them. */
export function objectAsk(type: ObjectType): PathAsk {
  const folder = type.folder.replace(/\/+$/, "");
  return !folder || folder.includes("{{") ? { names: [], limit: 0 }
    : { folder, direct: true, endings: [".md"], without: [".excalidraw.md"], outside: "Templates", limit: 0 };
}
/** Asks whether the template is one of those files; null when it lies elsewhere. */
const templateAsk = (type: ObjectType): PathAsk | null => type.template && type.template.startsWith(`${type.folder.replace(/\/+$/, "")}/`)
  ? { ...objectAsk(type), names: [type.template], limit: MOST } : null;

const WRITTEN = { tables: [".csv", ".tsv"], drawings: [".excalidraw", ".excalidraw.md"], canvases: [".canvas"], artifacts: [".artifact.html"], views: [".base"] };
const KINDS = Object.keys(WRITTEN) as (keyof typeof WRITTEN)[];
/** Asks for the files of each kind that the app writes. */
export const KIND_ASKS: PathAsk[] = KINDS.map((kind) => ({ endings: WRITTEN[kind], outside: "Templates", limit: 200 }));
const LOOSE: PathAsk = { without: [...Object.values(WRITTEN).flat(), ".md"], outside: "Templates", limit: 0 };
/** Asks for every base. */
export const BASES: PathAsk = { endings: [".base"], limit: MOST };

/** What `objectRows` has to know of the vault. */
export const objectAsks = (types: readonly ObjectType[]): PathAsk[] => [LOOSE, BASES, ...KIND_ASKS, ...types.flatMap((type) => [objectAsk(type), templateAsk(type) ?? []].flat())];

/**
 * One row per type (name, count, icon), then Tables, Drawings, Canvases,
 * Artifacts, Views and Files. The built-in File type is the Files row (its wrappers are
 * the File objects); the Templates folder is never counted or listed.
 * `found` answers one of `objectAsks`.
 */
export function objectRowsOf(types: readonly ObjectType[], found: (ask: PathAsk) => PathsFound, t: Translate = plain): ObjectRow[] {
  const fileType = types.find((type) => type.name === "File");
  const own = types.filter((type) => type !== fileType);
  const count = (type: ObjectType) => {
    const template = templateAsk(type);
    return found(objectAsk(type)).total - (template && found(template).paths.includes(type.template) ? 1 : 0);
  };
  // What the app fills by itself comes after what a person makes.
  const last = (type: ObjectType) => APP_TYPES.indexOf(type.name);
  return [
    ...[...own].sort((a, b) => last(a) - last(b)).map((type): ObjectRow => ({
      kind: "type", id: `type:${type.name}`, label: objectListName(type, t), icon: type.icon, count: count(type), type,
    })),
    ...KINDS.map((id, index): ObjectRow => ({ kind: "files", id, ...fileKindLabel(id, t), count: found(KIND_ASKS[index]).total })),
    { kind: "files", id: "files", ...fileKindLabel("files", t), count: fileType ? count(fileType) : found(LOOSE).total, ...(fileType ? { type: fileType } : {}) },
  ];
}
/** Whether a row's number is known: a type may come after the first answer, and one that is not counted yet is not empty. */
export const isCounted = (row: ObjectRow, knows: (ask: PathAsk) => boolean): boolean => knows(row.type ? objectAsk(row.type) : LOOSE);
/**
 * The rows with something in them, and the empty ones that wait in a fold.
 * Which row is open has no say: a click must not move what was clicked. A
 * notebook with nothing in it yet has no fold: all of it is empty.
 */
export function foldedRows(rows: readonly ObjectRow[], counted: (row: ObjectRow) => boolean): { filled: ObjectRow[]; empty: ObjectRow[] } {
  const waiting = (row: ObjectRow) => counted(row) && row.count === 0;
  const bare = rows.every((row) => row.kind === "files" || waiting(row));
  const filled = rows.filter((row) => !waiting(row) || bare);
  return { filled, empty: rows.filter((row) => !filled.includes(row)) };
}
export const objectRows = (types: readonly ObjectType[], paths: readonly string[], t: Translate = plain): ObjectRow[] =>
  objectRowsOf(types, (ask) => findIn(paths.filter((path) => !HIDDEN.test(path)), ask), t);

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function byName(a: string, b: string): number {
  return fileName(a).localeCompare(fileName(b)) || a.localeCompare(b);
}

/** A row's display name: the file name without the extensions the kind implies, or a capture's title. */
export function objectFileTitle(path: string): string {
  return shownName(path);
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
  if (kind === "artifacts") return t("objects.artifact", "Artifact");
  if (kind === "views") return types.some((type) => type.base === path) ? t("objects.allOfType", "All of a type") : t("objects.view", "View");
  if (kind === "attachment") return t("objects.file", "File");
  return objectTypeOf(path, types)?.name ?? t("objects.untyped", "Note");
}

/** What a link names, as `linkTypes` looks for it. */
export const linkKey = (target: string): string => target.split("#")[0].trim().replace(/\.md$/i, "").toLowerCase();

/** Finds the type a link leads to, by path or by name. Objects of one name but of different types give none. */
export function linkTypes(paths: readonly string[], types: readonly ObjectType[]): (target: string) => ObjectType | undefined {
  const found = new Map<string, ObjectType | undefined>();
  for (const path of paths) {
    const type = objectTypeOf(path, types);
    const full = path.replace(/\.md$/i, "").toLowerCase();
    const name = full.slice(full.lastIndexOf("/") + 1);
    if (full !== name) found.set(full, type);
    found.set(name, found.has(name) && found.get(name) !== type ? undefined : type);
  }
  return (target) => found.get(linkKey(target));
}

const named = (text: string) => text.normalize("NFC").toLowerCase();
const leafOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The names to ask the vault for, to know what these links lead to. */
export const linkNames = (keys: readonly string[]): string[] => [...new Set(keys.flatMap((key) => [key, leafOf(key)]))].filter(Boolean);

/** Which of these links lead to no file. A day is never one: its note is made when it is opened. */
export function missingLinks(keys: readonly string[], paths: readonly string[]): Set<string> {
  const files = new Map<string, string[]>();
  for (const path of paths) {
    const full = named(path), leaf = leafOf(full);
    for (const name of new Set([leaf, leaf.replace(/\.[^.]*$/, "")])) files.set(name, [...(files.get(name) ?? []), full]);
  }
  return new Set(keys.filter((key) => {
    const target = named(key).replace(/^\/+/, "");
    if (!target || dateLink(target)) return false;
    const found = files.get(leafOf(target)) ?? [];
    return !(target.includes("/") ? found.some((path) => [target, `${target}.md`].some((name) => path === name || path.endsWith(`/${name}`))) : found.length);
  }));
}

/** Files a link can name that are no notes: they cannot be made from a link. */
export const linksFile = (target: string): boolean =>
  /\.(png|jpe?g|gif|webp|svg|avif|pdf|canvas|csv|tsv|xlsx?|docx?|pptx?|base|excalidraw|html?|txt|json|zip|mp3|m4a|wav|ogg|flac|mp4|webm|mov|mkv)$/i.test(target.split("#")[0].trim());

/** The type of the object at `path`, by its folder, or the type whose overview it is. A template is neither. */
export function objectTypeOf(path: string, types: readonly ObjectType[]): ObjectType | undefined {
  if (TEMPLATES.test(path)) return undefined;
  if (!/\.md$/i.test(path)) return types.find((type) => type.base === path);
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  return types.find((type) => type.folder === folder);
}

// ---------- New menu ----------

export type FurtherTemplates = Partial<Record<NewEntry["kind"], string[]>>;

export type NewEntry =
  | { kind: "type"; type: string; icon: string; color?: string; label: string; hint: string;
      /** Starts from another template of the type. */
      template?: string }
  | { kind: "table" | "drawing" | "canvas" | "artifact" | "recording" | "newType"; label: string; icon: string; color?: undefined; hint?: string;
      /** Starts from another template of the kind. */
      template?: string };

/**
 * The New menu of an object notebook: every type with a line about what it
 * holds, the last used first (else Note), each followed by its further
 * templates; then a table, a drawing, a canvas, an artifact and a new type. The types the
 * app has its own place for come last. File objects come from importing one.
 */
export function newMenuEntries(types: readonly ObjectType[], lastUsed: string | null, extras: { drawing: boolean; files: boolean; recording?: boolean; types?: boolean; /** The further templates of the kinds of files. */ templates?: FurtherTemplates },
  t: Translate = plain): NewEntry[] {
  const usable = types.filter((type) => type.name !== "File" && type.name !== "Inbox item");
  const first = usable.find((type) => type.name === lastUsed) ?? usable.find((type) => type.name === "Note");
  const rank = (type: ObjectType) => type === first ? -2 : APP_TYPES.indexOf(type.name);
  const entries: NewEntry[] = [...usable].sort((a, b) => rank(a) - rank(b)).flatMap((type): NewEntry[] => [
    { kind: "type", type: type.name, icon: type.icon, color: typeColor(type), label: type.name, hint: typeHint(type) },
    ...templatesOf(type).slice(1).map((template): NewEntry => ({ kind: "type", type: type.name, icon: type.icon, color: typeColor(type), template,
      label: template === type.template ? t("objects.basicTemplate", "{type}, basic", { type: type.name }) : objectFileTitle(template), hint: t("objects.fromTemplate", "{type}, from your template", { type: type.name }) })),
  ]);
  entries.push(...newFileEntries(extras, t));
  if (extras.types) entries.push({ kind: "newType", label: t("objects.newTypeTitle", "New type"), icon: "plus", hint: t("objects.newTypeHint", "Ready-made, or your own") });
  return entries;
}

/** The files that are no notes: a table, a drawing, a canvas and an artifact. */
export function newFileEntries(extras: { drawing: boolean; files: boolean; recording?: boolean; templates?: FurtherTemplates }, t: Translate = plain): NewEntry[] {
  const entries: NewEntry[] = [
    ...(extras.files ? [{ kind: "table" as const, label: t("objects.table", "Table"), icon: "table" }] : []),
    ...(extras.drawing ? [{ kind: "drawing" as const, label: t("objects.drawing", "Drawing"), icon: "drawing" }] : []),
    ...(extras.files ? [{ kind: "canvas" as const, label: t("objects.canvas", "Canvas"), icon: "canvas" },
      { kind: "artifact" as const, label: t("objects.artifact", "Artifact"), icon: "artifact", hint: t("objects.artifactHint", "A small interactive page") }] : []),
    ...(extras.recording ? [{ kind: "recording" as const, label: t("slash.record", "Record audio"), icon: "microphone" }] : []),
  ];
  return entries.flatMap((entry) => [entry, ...(extras.templates?.[entry.kind] ?? []).map((template): NewEntry => ({ ...entry, template,
    label: objectFileTitle(template), hint: t("objects.fromTemplate", "{type}, from your template", { type: entry.label }) } as NewEntry))]);
}

/** The bytes a new table, canvas or artifact starts with; all are created through the File import. */
export function newFileSeed(kind: "table" | "canvas" | "artifact"): { name: string; text: string } {
  if (kind === "artifact") return { name: "New artifact.artifact.html", text: NEW_ARTIFACT };
  return kind === "table"
    ? { name: "New table.csv", text: "Name,Notes\n,\n" }
    : { name: "New canvas.canvas", text: "{\"nodes\":[],\"edges\":[]}\n" };
}

/** A small working page to start from. */
const NEW_ARTIFACT = `<!doctype html>
<meta charset="utf-8">
<title>New artifact</title>
<main id="app">
  <h2>New artifact</h2>
  <p data-ui="lead">Ask AI to build something here, or write the page yourself with Edit code.</p>
  <div data-ui="actions"><button data-ui="primary" id="count">Count: 0</button></div>
</main>
<script>
  let count = 0;
  document.querySelector("#count").addEventListener("click", (event) => {
    count += 1;
    event.target.textContent = "Count: " + count;
  });
</script>
`;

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

// ---------- Refusals ----------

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
  if (code === "exists" || code === "case_collision") return t("objects.opExists", "This name is already taken. Nothing was changed.");
  if (code === "read_only") return t("objects.readOnly", "This vault is open read-only.");
  if (code === "property_exists" || code === "duplicate_property") return t("objects.opPropertyExists", "This type already has that property. Nothing was changed.");
  if (code === "property_kind_conflict") return t("objects.opKindConflict", "Another type has a property of this name and another kind. Choose another name. Nothing was changed.");
  if (code === "type_in_use") return t("objects.opInUse", "Another type links to this one. Remove or change that property first. Nothing was changed.");
  if (code === "invalid_type" || code === "invalid_name") return t("objects.opName", "This name cannot be used. Leave out signs such as / or [. Nothing was changed.");
  if (code === "invalid_choices") return t("objects.opChoices", "Two options have the same name, or one is too long. Nothing was changed.");
  if (code === "unsupported_frontmatter_layout" || code === "invalid_frontmatter") return t("objects.opLayout", "The properties of one note are written in a way that cannot be changed safely, so nothing was changed.");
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
