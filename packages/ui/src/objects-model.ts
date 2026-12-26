import type { CreateObjectRequest, DetectedObjectCandidate, Json, ObjectBase, ObjectProperty, ObjectReceipt, ObjectType, PathAsk } from "./host";
import { t } from "./i18n.ts";
import { shownLink } from "./note-names.ts";

// Object types in the UI: the Settings form's state, the file it writes, the
// values a "New object" dialog sends, and the sentences for the core's codes.
// Pure logic; the core stays authoritative for every rule.

export const PROPERTY_KINDS = ["text", "number", "date", "checkbox", "list", "link"] as const;
export type PropertyKind = (typeof PROPERTY_KINDS)[number];

/** One property row of the type form; every field is text so inputs stay editable while half typed. */
export type PropertyForm = {
  key: string;
  kind: PropertyKind;
  /** The type a link points at; only used for links. */
  target: string;
  /** The default as typed: empty means none; "true"/"false" for checkboxes; comma-separated for lists. */
  defaultText: string;
};

/** The type form: the fields Settings → Objects edits. */
export type TypeForm = {
  name: string;
  icon: string;
  /** The plural/folder word ("Books"); derived from the name when blank. */
  plural: string;
  folder: string;
  /** Empty means the core's default, `{{title}}`. */
  fileName: string;
  /** The derived template path; the form never asks for it. */
  template: string;
  /** The body template text under the generated frontmatter. */
  body: string;
  properties: PropertyForm[];
};

/** The plural a type name gets when a person does not say one. */
export function pluralOf(name: string): string {
  const trimmed = name.trim();
  if (trimmed.toLowerCase() === "person") return "People";
  if (/[^aeiou]y$/i.test(trimmed)) return `${trimmed.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/i.test(trimmed)) return `${trimmed}es`;
  return `${trimmed}s`;
}

export const DEFAULT_FILE_NAME = "{{title}}";

export function emptyTypeForm(): TypeForm {
  return { name: "", icon: "file", plural: "", folder: "", fileName: "", template: "", body: "", properties: [] };
}

export function emptyPropertyForm(): PropertyForm {
  return { key: "", kind: "text", target: "", defaultText: "" };
}

/** A default value as the text a form field shows. */
export function defaultToText(kind: PropertyKind, value: Json | undefined): string {
  if (value === undefined || value === null) return "";
  if (kind === "list") return Array.isArray(value) ? value.map(String).join(", ") : String(value);
  return String(value);
}

/** Splits a comma-separated list; blank items are dropped. */
export function splitList(text: string): string[] {
  return text.split(",").map((item) => item.trim()).filter(Boolean);
}

/** A form default as a JSON value, or undefined when the field is empty. Never throws: a bad number stays text for the core to refuse. */
export function defaultFromText(kind: PropertyKind, text: string): Json | undefined {
  const value = text.trim();
  if (!value) return undefined;
  switch (kind) {
    case "number": {
      const number = Number(value);
      return Number.isFinite(number) ? number : value;
    }
    case "checkbox": return value === "true" ? true : value === "false" ? false : value;
    case "list": return splitList(value);
    default: return text;
  }
}

export function formFromType(type: ObjectType): TypeForm {
  return {
    name: type.name,
    icon: type.icon,
    plural: type.plural ?? pluralOf(type.name),
    folder: type.folder,
    fileName: type.file_name === DEFAULT_FILE_NAME ? "" : type.file_name,
    template: type.template,
    body: "",
    properties: type.properties.map((property) => ({
      key: property.key,
      kind: property.kind,
      target: property.target ?? "",
      defaultText: defaultToText(property.kind, property.default),
    })),
  };
}

/** The type as a definition carries it: a new type leaves out what the core defaults. */
export type TypeSource = Omit<ObjectType, "base" | "view" | "file_name" | "folder"> & {
  folder?: string;
  file_name?: string;
  base?: string;
  view?: ObjectType["view"];
};

function propertyFromForm(form: PropertyForm): ObjectProperty {
  const property: ObjectProperty = { key: form.key.trim(), kind: form.kind };
  if (form.kind === "link" && form.target.trim()) property.target = form.target.trim();
  const value = defaultFromText(form.kind, form.defaultText);
  if (value !== undefined) property.default = value;
  return property;
}

/**
 * The type for the file. A type being edited keeps its base and view, except
 * that a base and view name which followed the old type name follow the new
 * one, and view columns and sort drop properties that were removed.
 */
export function typeFromForm(form: TypeForm, original?: ObjectType): TypeSource {
  const properties = form.properties.map(propertyFromForm);
  const type: TypeSource = {
    name: form.name.trim(),
    icon: form.icon.trim() || "file",
    plural: form.plural.trim() || pluralOf(form.name),
    folder: form.folder.trim(),
    template: form.template.trim() || original?.template || `Templates/${form.name.trim()}.md`,
    properties,
  } as TypeSource;
  // An empty folder means the vault root: the core's default, so the file leaves it out.
  if (!type.folder) Reflect.deleteProperty(type, "folder");
  if (form.fileName.trim()) type.file_name = form.fileName.trim();
  if (!original) return type;

  if (original.base !== `${original.name}.base`) type.base = original.base;
  const keys = new Set(properties.map((property) => property.key));
  const oldKeys = original.properties.map((property) => property.key);
  const followedProperties = oldKeys.length > 0 && oldKeys.every((key) => original.view.columns.includes(key))
    && original.view.columns.every((column) => oldKeys.includes(column));
  const columns = followedProperties
    ? properties.map((property) => property.key)
    : original.view.columns.filter((column) => column === "file.name" || keys.has(column));
  const sort = original.view.sort.filter((entry) => entry.property === "file.name" || keys.has(entry.property));
  const view: ObjectType["view"] = { kind: original.view.kind, columns, sort };
  if (original.view.name !== undefined && original.view.name !== original.name) view.name = original.view.name;
  // Columns and sort that equal the defaults stay explicit only when they were.
  type.view = view;
  return type;
}

/** The text of `.frostflake/types.json` for these types. */
export function serializeTypes(types: (ObjectType | TypeSource)[]): string {
  return JSON.stringify({ version: 1, types }, null, 2) + "\n";
}

/** Replaces the type called `originalName` (or appends when it is null). */
export function withType(types: ObjectType[], originalName: string | null, next: TypeSource): (ObjectType | TypeSource)[] {
  if (originalName === null) return [...types, next];
  return types.map((type) => (type.name === originalName ? next : type));
}

/** The types without `name`. The core refuses a file in which a link still points at it. */
export function withoutType(types: ObjectType[], name: string): ObjectType[] {
  return types.filter((type) => type.name !== name);
}

/** The types whose link properties point at `name`: removing it would break them. */
export function linkedFrom(types: ObjectType[], name: string): string[] {
  return types
    .filter((type) => type.name !== name && type.properties.some((property) => property.kind === "link" && property.target === name))
    .map((type) => type.name);
}

/** Quick feedback before the core checks; null when nothing is obviously wrong. */
export function precheckType(form: TypeForm): string | null {
  if (!form.name.trim()) return "Give the type a name.";
  if (form.plural.trim() && !/^[A-Za-z0-9 _-]+$/.test(form.plural.trim())) return "The plural must be a plain folder name, such as Books.";
  if (form.properties.some((property) => !property.key.trim())) return "Every property needs a key.";
  return null;
}

/**
 * The value a property takes when a definition is edited. The New object
 * dialog does not use it: a preset is shown as grey example text there.
 */
export function initialInput(property: ObjectProperty): string | boolean {
  if (property.kind === "checkbox") return property.default === true;
  return defaultToText(property.kind, property.default);
}

/** Grey example text for a New object field: the type's preset, never a value. */
export function inputPlaceholder(property: ObjectProperty): string {
  const preset = defaultToText(property.kind, property.default);
  if (preset) return preset;
  if (property.kind === "list") return t("objects.listExample", "a, b, c");
  if (property.kind === "link") return property.target
    ? t("objects.linkExample", "A {type} note", { type: property.target })
    : t("objects.linkExamplePlain", "A note");
  return "";
}

/**
 * Every input of the New object dialog starts empty, so an untouched form
 * never looks like stored data. An unchecked box has no value until the user
 * changes it; the core still applies the type's own preset.
 */
export function startingInputs(type: ObjectType | undefined): Record<string, string | boolean | undefined> {
  return type ? Object.fromEntries(type.properties.map((property) =>
    [property.key, property.kind === "checkbox" ? undefined : ""])) : {};
}

/**
 * The type the New object dialog shows: the chosen one while it exists, else
 * the requested type, else the first. The types can arrive after the dialog
 * opens, so an empty choice is filled in once they do.
 */
export function startingTypeName(types: ObjectType[], initialType: string | null, current: string): string {
  if (types.some((type) => type.name === current)) return current;
  return types.find((type) => type.name === initialType)?.name ?? types[0]?.name ?? current;
}

/**
 * The property values `createObject` sends: text by kind. Empty inputs are
 * left out so the template or the type's default applies; an unchecked box
 * that was never touched is left out too, while an explicit uncheck sends
 * "false".
 */
export function propertyValues(type: ObjectType, inputs: Record<string, string | boolean | undefined>): Record<string, string> {
  const values: Record<string, string> = {};
  for (const property of type.properties) {
    const input = inputs[property.key];
    if (property.kind === "checkbox") {
      if (input === undefined) continue;
      values[property.key] = input === true || input === "true" ? "true" : "false";
      continue;
    }
    const text = typeof input === "string" ? input.trim() : "";
    if (!text) continue;
    values[property.key] = property.kind === "list" ? splitList(text).join(", ") : text;
  }
  return values;
}

/** Quick feedback for the New object dialog. */
export function precheckObject(title: string): string | null {
  return title.trim() ? null : "Give the object a title.";
}

/** The status line after an object was created, with what happened to its base. */
export function createdSentence(receipt: Pick<ObjectReceipt, "path" | "base">): string {
  const { path, base } = receipt;
  return `Created ${path}. ${baseSentence(base)}`.trim();
}

/** The same in an object notebook, which speaks of objects and never of files. */
export function createdObjectSentence(receipt: Pick<ObjectReceipt, "path">): string {
  return t("bases.created", "Created “{name}”.", { name: (receipt.path.split("/").pop() ?? receipt.path).replace(/\.md$/i, "") });
}

export function baseSentence(base: Pick<ObjectBase, "status" | "path" | "message">): string {
  switch (base.status) {
    case "created": return `Its base ${base.path} was created.`;
    case "unchanged": return "";
    case "base_modified": return `The base ${base.path} was edited by hand, so it was left as it is.`;
    case "failed": return `The base could not be written: ${base.message ?? "unknown error"}`;
  }
}

/**
 * The title of an object created straight from a type. A second note of the
 * same kind gets a number, so a click never fails on an existing file name.
 * `New <type>` is a stable key with an English default, not a sentence in the
 * component.
 */
export function newObjectTitle(typeName: string, paths: string[] = []): string {
  const base = t("objects.newTitle", "New {type}", { type: typeName });
  const taken = new Set(paths.map((path) => (path.split("/").pop() ?? path).replace(/\.md$/i, "").toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  let number = 2;
  while (taken.has(`${base} ${number}`.toLowerCase())) number += 1;
  return `${base} ${number}`;
}

/**
 * One revision-checked host request for a direct object: its type and a
 * unique title. No property values are sent, so the type's template renders
 * its own presets and leaves the rest empty for the properties card. The
 * object-aware host path is required here: a note template renderer refuses
 * declared-property variables such as `{% if status %}` (Knap conditionals).
 */
export function directCreateRequest(type: ObjectType, paths: string[] = []): CreateObjectRequest {
  return { type: type.name, title: newObjectTitle(type.name, paths) };
}

/**
 * Selects the note's own title heading once the editor has mounted it, so the
 * person can type the real title straight away. The pending frames cover a
 * note that mounts asynchronously; injecting the DOM keeps this pure enough
 * for the unit tests and avoids touching the editor's own state.
 */
export function selectCreatedTitle(
  title: string,
  doc: Pick<Document, "querySelectorAll" | "createRange">,
  win: Pick<Window, "getSelection">,
  schedule: (fn: () => void) => void,
): void {
  const selector = ".ProseMirror [data-unit='heading'], .ProseMirror h1";
  let frames = 0;
  const tick = () => {
    const heading = Array.from(doc.querySelectorAll<HTMLElement>(selector))
      .find((node) => (node.textContent ?? "").trim() === title);
    if (heading) {
      heading.closest<HTMLElement>("[contenteditable='true']")?.focus();
      const range = doc.createRange();
      range.selectNodeContents(heading);
      const selection = win.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      // The editor asserts its own caret on mount; re-assert for a few frames.
      if (++frames < 3) schedule(tick);
      return;
    }
    if (++frames < 600) schedule(tick);
  };
  schedule(tick);
}

type Shaped = {
  kind?: string;
  code?: string;
  message?: string;
  property?: string;
  expected_kind?: string;
  given?: string;
} | null;

type Sentence = string | ((error: NonNullable<Shaped>) => string);

const SENTENCES: Record<string, Sentence> = {
  invalid_json: "types.json is not valid:",
  unsupported_version: "This types.json has a version this app does not support:",
  invalid_type: "This type definition is not valid:",
  unknown_type: "This vault has no such object type:",
  missing_template: "The template note could not be used:",
  invalid_template: "The template is not valid:",
  invalid_title: "The title cannot be used as a file name:",
  unsafe_path: "That name or folder would leave the vault or hide the note:",
  exists: "A note with this name already exists:",
  equivalent_exists: "A note whose name differs only by capitals or accents already exists:",
  equivalent_folder_exists: "A folder whose name differs only by capitals or accents already exists:",
  property_kind_mismatch: (error) => {
    const sentence = error.message?.trim();
    if (sentence) return sentence;
    const label = (error.property ?? "")
      .split(/[_-]+/)
      .filter(Boolean)
      .map((word) => word[0]!.toUpperCase() + word.slice(1))
      .join(" ");
    const kind = error.expected_kind ?? "value";
    return kind === "text"
      ? `${label || "This property"} must be text.`
      : `${label || "This property"} must be a ${kind}.`;
  },
};

/** A readable sentence for the core's stable codes (docs/objects.md); other errors keep their own message. */
export function objectErrorMessage(error: unknown): string {
  const shaped = error as Shaped;
  if (shaped?.kind === "conflict") return "types.json changed on disk. Reload and try again.";
  const code = shaped?.code;
  if (code === "read_only") return "This vault is open read-only.";
  if (code === "out_of_scope") return "This vault or folder cannot be written to from here.";
  if (code && SENTENCES[code]) {
    const sentence = SENTENCES[code]!;
    if (typeof sentence === "function") return sentence(shaped!);
    const message = shaped?.message?.trim();
    return message ? `${sentence} ${message}` : sentence.replace(/:$/, ".");
  }
  if (shaped?.message) return shaped.message;
  if (error instanceof Error) return error.message || "Something went wrong. Try again.";
  if (typeof error === "string" && error) return error;
  return "Something went wrong. Try again.";
}

/** Whether the error is the file-changed-on-disk conflict, which Settings answers with a Reload button. */
export function isTypesConflict(error: unknown): boolean {
  return (error as Shaped)?.kind === "conflict";
}

/** The icon token as a known icon name, or null. */
export function knownIcon(token: string, names: readonly string[]): string | null {
  return names.includes(token) ? token : null;
}

// ---- Refine pass: beginner helpers (kind labels, rename following, typed
// property rows, link suggestions, bulk edits, detected-candidate adoption).
// Pure logic; the core stays authoritative for every rule it checks.

export type ConventionsLike = { object_candidates: DetectedObjectCandidate[] };

/** Plain words for a declared kind, for selects and dialogs. */
export function kindLabel(kind: PropertyKind): string {
  switch (kind) {
    case "text": return "Text";
    case "number": return "Number";
    case "date": return "Date";
    case "checkbox": return "Yes/no";
    case "list": return "List";
    case "link": return "Link to a type";
  }
}

/** A link property without a target type that exists, caught before the core runs. */
export function precheckLinkTarget(form: TypeForm, types: ObjectType[]): string | null {
  const known = new Set(types.map((type) => type.name));
  // The type being edited keeps its own name available as a target.
  if (form.name.trim()) known.add(form.name.trim());
  for (const property of form.properties) {
    if (property.kind !== "link") continue;
    const target = property.target.trim();
    if (!target) return `Property ${property.key.trim() || "(no key yet)"} needs a target type.`;
    if (!known.has(target)) return `Property ${property.key.trim() || "(no key yet)"} points at ${target}, which is not a declared type.`;
  }
  return null;
}

/** The types with every link target that named `from` retargeted to `to`. */
export function renameFollowTypes(types: ObjectType[], from: string, to: string): ObjectType[] {
  if (from === to) return [...types];
  return types.map((type) => ({
    ...type,
    name: type.name === from ? to : type.name,
    properties: type.properties.map((property) => (
      property.kind === "link" && property.target === from ? { ...property, target: to } : property
    )),
  }));
}

/**
 * A note's source with its frontmatter `type:` line renamed, byte for byte
 * everywhere else (quotes, CRLF and comments survive). A note without that
 * exact type value is returned unchanged.
 */
export function renameNote(source: string, from: string, to: string): string {
  if (from === to) return source;
  const lines = source.split(/(\r\n|\n)/);
  // Find the frontmatter block: first line ---, then key lines until ---/...
  let open = -1;
  for (let i = 0; i < lines.length; i += 2) {
    const content = lines[i].replace(/\r$/, "");
    if (content === "---") { open = i; break; }
    if (content.trim() !== "") break;
  }
  if (open < 0) return source;
  for (let i = open + 2; i < lines.length; i += 2) {
    const raw = lines[i];
    const content = raw.replace(/\r$/, "");
    if (content === "---" || content === "...") break;
    const match = content.match(/^type:\s*(.*)$/);
    if (!match) continue;
    const rest = match[1].trim();
    const quoted = rest.startsWith('"') || rest.startsWith("'");
    const value = quoted ? rest.slice(1, -1) : rest;
    if (value !== from) return source;
    const prefix = raw.slice(0, raw.length - content.length);
    const colon = content.indexOf(":");
    const head = content.slice(0, colon + 1);
    const indent = content.slice(colon + 1).match(/^\s*/)?.[0] ?? " ";
    const quote = quoted ? rest[0] : "";
    lines[i] = `${prefix}${head}${indent}${quote}${to}${quote}`;
    return lines.join("");
  }
  return source;
}

function yamlScalarText(value: string): string {
  // Mirrors pkm-template's yaml_scalar: plain when it stays one YAML token.
  const keyword = ["true", "false", "yes", "no", "on", "off", "null", "~", "y", "n"].includes(value.toLowerCase());
  const allowed = new Set(" _-./:,()'".split(""));
  const plain = !keyword
    && value.length > 0
    && value[0] !== " "
    && !value.endsWith(" ")
    && !value.includes(": ")
    && !value.includes(" #")
    && [...value].every((character) => /[A-Za-z0-9\u00C0-\uFFFF]/.test(character) || allowed.has(character));
  return plain ? value : JSON.stringify(value);
}

/**
 * The base text `plan_type_base` renders for a type, mirrored so the app can
 * plan a missing base and recognise the generated text after a rename. The
 * core's `ensure_type_base` stays authoritative for the write itself; this
 * text must match it byte for byte (asserted in the model tests).
 */
export function planTypeBaseText(kind: ObjectType): string {
  const filter = `type == "${kind.name}" && file.ext == "md"`;
  let out = `filters: '${filter.replace(/'/g, "''")}'\n`;
  out += "views:\n";
  out += `  - type: ${kind.view.kind}\n`;
  out += `    name: ${yamlScalarText(kind.view.name ?? kind.name)}\n`;
  out += "    order:\n      - file.name\n";
  for (const column of kind.view.columns) out += `      - ${yamlScalarText(column)}\n`;
  if (kind.view.sort.length === 0) {
    out += "    sort: []\n";
  } else {
    out += "    sort:\n";
    for (const sort of kind.view.sort) {
      out += `      - property: ${yamlScalarText(sort.property)}\n`;
      out += `        direction: ${sort.descending ? "DESC" : "ASC"}\n`;
    }
  }
  return out;
}

export type DeclaredRow = { key: string; value: Json; declared?: ObjectProperty; missing: boolean };

/** The properties card's rows: declared properties (missing ones included) in
 * declaration order after `type`, then any undeclared keys as stored. */
export function declaredRows(
  type: ObjectType | undefined,
  properties: [string, Json][],
): DeclaredRow[] {
  const present = new Map(properties);
  const rows: DeclaredRow[] = [];
  if (present.has("type")) rows.push({ key: "type", value: present.get("type") as Json, missing: false });
  if (type) {
    for (const property of type.properties) {
      rows.push({
        key: property.key,
        value: present.get(property.key) ?? null,
        declared: property,
        missing: !present.has(property.key),
      });
    }
  }
  for (const [key, value] of properties) {
    if (key === "type") continue;
    if (type?.properties.some((property) => property.key === key)) continue;
    rows.push({ key, value, missing: false });
  }
  return rows;
}

/** The declared properties a note does not carry yet. */
export function missingDeclared(type: ObjectType, properties: [string, Json][]): ObjectProperty[] {
  const present = new Set(properties.map(([key]) => key));
  return type.properties.filter((property) => !present.has(property.key));
}

/**
 * The note title a link property's value names, whether the value is a plain
 * title or an Obsidian wikilink (`[[Folder/Name|Label#Heading]]`). Suggestions
 * are titles, so comparing the raw frontmatter string would always look broken.
 */
export function linkValueTitle(value: string): string {
  let text = value.trim();
  if (text.startsWith("[[") && text.endsWith("]]")) text = text.slice(2, -2).trim();
  text = text.split("|")[0].split("#")[0].trim();
  const last = shownLink(text);
  return last.replace(/\.md$/i, "").trim();
}

/**
 * Titles a link property can point at: the top-level notes of the target
 * type's folder when it has no variables (the create dialog's rule).
 */
export const linkSuggestions = (paths: string[], types: ObjectType[], property: ObjectProperty): string[] =>
  linkTitles(paths, types, property).slice(0, 200);

/** Every one of them that is among the paths. */
export function linkTitles(
  paths: string[],
  types: ObjectType[],
  property: ObjectProperty,
): string[] {
  if (property.kind !== "link" || !property.target) return [];
  const target = types.find((type) => type.name === property.target);
  if (!target || target.folder.includes("{{")) return [];
  const prefix = target.folder ? `${target.folder}/` : "";
  return paths
    .filter((path) => /\.md$/i.test(path) && path.startsWith(prefix) && !path.slice(prefix.length).includes("/"))
    .map((path) => path.slice(prefix.length).replace(/\.md$/i, ""))
    .sort((a, b) => a.localeCompare(b));
}

/** Asks for what they can point at, and for those `named` in the note; null without a folder of their own. */
export function linkAsks(types: ObjectType[], property: ObjectProperty, named: string[]): PathAsk[] {
  const target = property.kind === "link" && property.target ? types.find((type) => type.name === property.target) : undefined;
  if (!target || target.folder.includes("{{")) return [];
  const ask: PathAsk = { folder: target.folder, direct: true, endings: [".md"] };
  return [ask, { ...ask, names: named }];
}

export type BulkValue =
  | { kind: "text"; text: string }
  | { kind: "number"; text: string }
  | { kind: "date"; text: string }
  | { kind: "checkbox"; checked: boolean }
  | { kind: "list"; text: string }
  | { kind: "link"; text: string };

export type BulkEditItem = { path: string; set: Record<string, Json> };

/** One property edit per row for a bulk value, or nothing when the value does
 * not match its kind (the core would refuse it per note anyway). */
export function bulkEditPlan(
  rows: { path: string }[],
  edit: { property: string; value: BulkValue },
): BulkEditItem[] {
  const { property, value } = edit;
  let json: Json;
  switch (value.kind) {
    case "checkbox": json = value.checked; break;
    case "number": {
      const trimmed = value.text.trim();
      const number = Number(trimmed);
      if (!trimmed || !Number.isFinite(number)) return [];
      json = number;
      break;
    }
    case "date": {
      const trimmed = value.text.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return [];
      const [year, month, day] = trimmed.split("-").map(Number);
      const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month! - 1] ?? 0;
      if (!(month >= 1 && month <= 12 && day >= 1 && day <= days)) return [];
      json = trimmed;
      break;
    }
    case "list": json = splitList(value.text); break;
    default: json = value.text.trim();
  }
  return rows.map((row) => ({ path: row.path, set: { [property]: json } }));
}

/** The type form for a detected candidate: its folder and common properties
 * (the `type`/`category` keys that detected it are not properties). */
export function candidateTypeForm(candidate: DetectedObjectCandidate): TypeForm {
  return {
    name: candidate.name,
    icon: "file",
    plural: pluralOf(candidate.name),
    folder: candidate.folder,
    fileName: "",
    template: candidate.template ?? `Templates/${candidate.name}.md`,
    body: "",
    properties: candidate.common_properties
      .filter((hint) => hint.name !== "type" && hint.name !== "category")
      .map((hint) => ({
        key: hint.name,
        kind: (hint.kind === "checkbox" || hint.kind === "date" || hint.kind === "number" || hint.kind === "list"
          ? hint.kind : "text") as PropertyKind,
        target: "",
        defaultText: "",
      })),
  };
}

/** Detected candidates the vault does not declare as types yet. */
export function adoptableCandidates(
  found: ConventionsLike | null,
  types: ObjectType[],
): DetectedObjectCandidate[] {
  if (!found) return [];
  const declared = new Set(types.map((type) => type.name.toLowerCase()));
  return found.object_candidates.filter((candidate) => !declared.has(candidate.name.toLowerCase()));
}
/**
 * True for a note directly inside the configured templates folder. Template
 * files are shapes, not objects, so Bases and Objects views must not list them.
 */
export function isTemplatePath(path: string, templatesFolder: string | null | undefined): boolean {
  const folder = templatesFolder?.replace(/^\/+|\/+$/g, "").trim();
  if (!folder) return false;
  const normalized = path.replace(/^\/+/, "");
  const slash = normalized.lastIndexOf("/");
  if (slash < 0) return false;
  return normalized.slice(0, slash).toLowerCase() === folder.toLowerCase() && /\.md$/i.test(normalized);
}
