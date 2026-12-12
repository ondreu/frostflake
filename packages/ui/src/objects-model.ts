import type { Json, ObjectBase, ObjectProperty, ObjectReceipt, ObjectType } from "./host";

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
  folder: string;
  /** Empty means the core's default, `{{title}}`. */
  fileName: string;
  template: string;
  properties: PropertyForm[];
};

export const DEFAULT_FILE_NAME = "{{title}}";

export function emptyTypeForm(): TypeForm {
  return { name: "", icon: "file", folder: "", fileName: "", template: "", properties: [] };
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
    folder: type.folder,
    fileName: type.file_name === DEFAULT_FILE_NAME ? "" : type.file_name,
    template: type.template,
    properties: type.properties.map((property) => ({
      key: property.key,
      kind: property.kind,
      target: property.target ?? "",
      defaultText: defaultToText(property.kind, property.default),
    })),
  };
}

/** The type as the file stores it: a new type leaves out what the core defaults. */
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
    folder: form.folder.trim(),
    template: form.template.trim(),
    properties,
  };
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
  if (!form.template.trim()) return "Give the type a template note path, for example Templates/Person.md.";
  if (form.properties.some((property) => !property.key.trim())) return "Every property needs a key.";
  return null;
}

/** The value a property input starts with in the New object dialog. */
export function initialInput(property: ObjectProperty): string | boolean {
  if (property.kind === "checkbox") return property.default === true;
  return defaultToText(property.kind, property.default);
}

/** Every input of the New object dialog as it starts for a type: the type's defaults; none without a type. */
export function startingInputs(type: ObjectType | undefined): Record<string, string | boolean> {
  return type ? Object.fromEntries(type.properties.map((property) => [property.key, initialInput(property)])) : {};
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
 * left out so the template or the type's default applies; a checkbox always
 * sends its state.
 */
export function propertyValues(type: ObjectType, inputs: Record<string, string | boolean>): Record<string, string> {
  const values: Record<string, string> = {};
  for (const property of type.properties) {
    const input = inputs[property.key];
    if (property.kind === "checkbox") {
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

export function baseSentence(base: Pick<ObjectBase, "status" | "path" | "message">): string {
  switch (base.status) {
    case "created": return `Its base ${base.path} was created.`;
    case "unchanged": return "";
    case "base_modified": return `The base ${base.path} was edited by hand, so it was left as it is.`;
    case "failed": return `The base could not be written: ${base.message ?? "unknown error"}`;
  }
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
