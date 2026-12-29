// The pure half of Bases: what a click means in the base's own language.
// Filters are expressions in the file (`status == "Done"`); the app shows
// them as property / operator / value rows. An expression that has no row
// form stays exactly as written and shows as a formula.

import type { BaseDefinition, BaseFilter, BaseLayout, BaseProperty, BaseResult, Json, ObjectType } from "./host";
import { longDate, monthYear, shortDate, weekday } from "./date-format.ts";
import { t } from "./i18n.ts";
import { shownLink } from "./note-names.ts";

export type ValueKind = BaseProperty["kind"] | "choice" | "file";

/** The property a column edits, or null for file facts and formulas. */
export function columnProperty(id: string): string | null {
  if (id.startsWith("note.")) return id.slice(5);
  if (id.startsWith("file.") || id.startsWith("formula.")) return null;
  return id;
}

/** `status` and `note.status` are one property; this is its one spelling. */
export function columnId(id: string): string {
  return columnProperty(id) === null || id.startsWith("note.") ? id : `note.${id}`;
}

/** A column id the way Obsidian writes it: a plain property without `note.`. */
export function fileColumn(id: string): string {
  const key = id.startsWith("note.") ? id.slice(5) : null;
  return key !== null && !/^(file|formula|note)\./.test(key) ? key : id;
}

export const sameColumn = (a: string, b: string): boolean => columnId(a) === columnId(b);

/** A row's value for a column, or for a property only the layout uses. */
export function cellOf(result: BaseResult, row: BaseResult["groups"][number]["rows"][number], id: string): Json {
  const index = result.columns.findIndex((column) => sameColumn(column.id, id));
  if (index >= 0) return row.cells[index];
  return Object.entries(row.fields ?? {}).find(([key]) => sameColumn(key, id))?.[1] ?? null;
}

// ---------------------------------------------------------------------------
// Properties

export type PropertyChoice = {
  id: string; name: string; kind: ValueKind; values: string[];
  /** A number shown as this many stars. */
  stars?: number;
  /** The type a link points at: the picker offers its objects. */
  target?: ObjectType;
  /** Several links: the value is a list. */
  many?: boolean;
  /** The icon beside its name, when its kind alone does not say enough. */
  icon?: string;
};

const FILE_FACTS: [string, string, ValueKind][] = [
  ["file.name", "Name", "file"], ["file.folder", "Folder", "text"], ["file.tags", "Tags in the note", "tags"],
  ["file.mtime", "Modified", "datetime"], ["file.ctime", "Created", "datetime"], ["file.links", "Links", "list"],
  ["file.backlinks", "Backlinks", "list"], ["file.size", "Size", "number"], ["file.ext", "File type", "text"],
  ["file.path", "Path", "text"],
];

const CHOICE_NAMES = /^(status|state|stage|phase|priority|type|kind|category|area|mood)$/i;

/** Text used as a fixed set of answers is picked, not typed. */
export function isChoice(property: Pick<BaseProperty, "id" | "kind" | "count" | "distinct">): boolean {
  if (property.kind !== "text" || property.distinct === 0) return false;
  const name = columnProperty(property.id) ?? "";
  return property.distinct <= 24
    && (CHOICE_NAMES.test(name) || (property.distinct <= 12 && property.count >= property.distinct * 2 && property.count >= 4));
}

const REGISTERED: Record<string, ValueKind> = {
  number: "number", checkbox: "checkbox", date: "date", datetime: "datetime",
  list: "list", multitext: "list", tags: "tags", aliases: "list",
};

/** Every property that can be shown, filtered or sorted by: the notes' own, formulas, then file facts. */
export function propertyChoices(result: BaseResult, registry: Record<string, string> = {}): PropertyChoice[] {
  const found = new Map<string, PropertyChoice>();
  const name = (id: string, fallback: string) => result.columns.find((column) => sameColumn(column.id, id))?.name ?? fallback;
  const registered = (key: string): ValueKind | undefined => REGISTERED[registry[key] ?? ""];
  for (const property of result.properties) {
    const key = columnProperty(property.id) ?? property.id;
    found.set(property.id, {
      id: property.id, name: property.name, values: property.values,
      kind: registered(key) ?? (isChoice(property) ? "choice" : property.kind),
    });
  }
  // A column whose property no note has yet still has a kind to edit.
  for (const column of result.columns) {
    const key = columnProperty(column.id);
    const id = columnId(column.id);
    if (key !== null && !found.has(id)) {
      found.set(id, { id, name: column.name, values: [], kind: registered(key) ?? (/^tags?$/i.test(key) ? "tags" : "text") });
    }
  }
  for (const formula of Object.keys(result.definition.formulas)) {
    const id = `formula.${formula}`;
    found.set(id, { id, name: name(id, formula), values: [], kind: result.kinds[id] ?? "text" });
  }
  for (const [id, label, kind] of FILE_FACTS) found.set(id, { id, name: name(id, t(`bases.${id}`, label)), values: [], kind });
  return [...found.values()];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

export function kindOfValue(value: Json | undefined): ValueKind | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "boolean") return "checkbox";
  if (typeof value === "number") return "number";
  if (Array.isArray(value)) return "list";
  if (typeof value !== "string") return null;
  if (DATE.test(value)) return "date";
  if (DATE_TIME.test(value)) return "datetime";
  return isLink(value) ? "link" : "text";
}

/** One wiki link and nothing else. */
export const isLink = (value: Json | undefined): value is string => typeof value === "string" && /^\[\[[^[\]]+\]\]$/.test(value.trim());

export const isBlank = (value: Json | undefined): boolean =>
  value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

const target = (link: string) => link.trim().replace(/^\[\[|\]\]$/g, "").split("|")[0].trim().toLowerCase();

/** What a card holds once it is dropped in another column: of several links only the one it was under changes. */
export function movedValue(value: Json | undefined, from: Json, to: Json, many = false): Json {
  const links = Array.isArray(value) && value.some((item) => typeof item === "string" && isLink(item));
  if (!links && !many) return isBlank(to) ? null : to;
  const items = Array.isArray(value) ? value : isBlank(value) ? [] : [value!];
  const same = (a: Json, b: Json) => typeof a === "string" && typeof b === "string" && isLink(a) && isLink(b) ? target(a) === target(b) : JSON.stringify(a) === JSON.stringify(b);
  // The new one takes the place of the old one, or comes last.
  const at = items.findIndex((item) => same(item, from));
  const rest = items.flatMap((item, index) => index === at ? isBlank(to) ? [] : [to] : same(item, from) || same(item, to) ? [] : [item]);
  if (at < 0 && !isBlank(to)) rest.push(to);
  return rest.length ? rest : null;
}

// ---------------------------------------------------------------------------
// Filters

export type FilterOp =
  | "is" | "isNot" | "contains" | "notContains" | "startsWith" | "endsWith"
  | "gt" | "lt" | "gte" | "lte" | "empty" | "notEmpty" | "checked" | "unchecked"
  | "hasTag" | "notHasTag" | "inFolder" | "notInFolder" | "linksTo" | "notLinksTo";

/** One condition. `source` is the expression it was read from, kept as written until it is changed. */
export type FilterRow = { type: "row"; property: string; op: FilterOp; value: string; source?: string };
export type FilterCode = { type: "code"; source: string };
export type FilterGroup = { type: "group"; match: "and" | "or" | "not"; items: FilterNode[] };
export type FilterNode = FilterRow | FilterCode | FilterGroup;

export const NO_VALUE: ReadonlySet<FilterOp> = new Set(["empty", "notEmpty", "checked", "unchecked"]);

/** The operators a kind of property offers, the usual one first. */
export function operatorsFor(id: string, kind: ValueKind, many = false): FilterOp[] {
  if (many) return ["contains", "notContains", "empty", "notEmpty"];
  if (id === "file.tags") return ["hasTag", "notHasTag"];
  if (id === "file.folder") return ["inFolder", "notInFolder", "is", "isNot"];
  if (id === "file.links") return ["linksTo", "notLinksTo"];
  switch (kind) {
    case "checkbox": return ["checked", "unchecked"];
    case "number": return ["is", "isNot", "gt", "gte", "lt", "lte", "empty", "notEmpty"];
    case "date": case "datetime": return ["is", "lt", "lte", "gt", "gte", "empty", "notEmpty"];
    case "list": case "tags": return ["contains", "notContains", "empty", "notEmpty"];
    case "choice": return ["is", "isNot", "contains", "notContains", "empty", "notEmpty"];
    default: return ["contains", "notContains", "is", "isNot", "startsWith", "endsWith", "empty", "notEmpty"];
  }
}

export function operatorLabel(op: FilterOp, kind: ValueKind): string {
  const date = kind === "date" || kind === "datetime";
  switch (op) {
    case "is": return kind === "number" ? "=" : t("bases.op.is", "is");
    case "isNot": return kind === "number" ? "≠" : t("bases.op.isNot", "is not");
    case "contains": return t("bases.op.contains", "contains");
    case "notContains": return t("bases.op.notContains", "does not contain");
    case "startsWith": return t("bases.op.startsWith", "starts with");
    case "endsWith": return t("bases.op.endsWith", "ends with");
    case "gt": return date ? t("bases.op.after", "is after") : ">";
    case "gte": return date ? t("bases.op.onOrAfter", "is on or after") : "≥";
    case "lt": return date ? t("bases.op.before", "is before") : "<";
    case "lte": return date ? t("bases.op.onOrBefore", "is on or before") : "≤";
    case "empty": return t("bases.op.empty", "is empty");
    case "notEmpty": return t("bases.op.notEmpty", "is not empty");
    case "checked": return t("bases.op.checked", "is checked");
    case "unchecked": return t("bases.op.unchecked", "is not checked");
    case "hasTag": return t("bases.op.hasTag", "include");
    case "notHasTag": return t("bases.op.notHasTag", "do not include");
    case "inFolder": return t("bases.op.inFolder", "is in");
    case "notInFolder": return t("bases.op.notInFolder", "is not in");
    case "linksTo": return t("bases.op.linksTo", "go to");
    default: return t("bases.op.notLinksTo", "do not go to");
  }
}

const NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const RESERVED = new Set(["true", "false", "null", "this", "file", "note", "formula", "value", "index", "acc", "values"]);

/** A column id as the expression language names it: `status`, `note["due date"]`. */
export function propertyExpression(id: string): string {
  const key = columnProperty(id);
  if (key !== null) return NAME.test(key) && !RESERVED.has(key) ? key : `note[${JSON.stringify(key)}]`;
  const formula = id.startsWith("formula.") ? id.slice(8) : null;
  return formula !== null && !NAME.test(formula) ? `formula[${JSON.stringify(formula)}]` : id;
}

function readProperty(text: string): string | null {
  const source = text.trim();
  const indexed = /^(note|formula)\[\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*\]$/.exec(source);
  if (indexed) {
    const key = readText(indexed[2]);
    return key === null ? null : `${indexed[1]}.${key}`;
  }
  const dotted = /^(note|formula|file)\.([\p{L}_][\p{L}\p{N}_]*)$/u.exec(source);
  if (dotted) return source;
  return NAME.test(source) && !RESERVED.has(source) ? `note.${source}` : null;
}

/** A quoted text of the language, or null when it is something else. */
function readText(source: string): string | null {
  const quote = source[0];
  if ((quote !== '"' && quote !== "'") || source.length < 2 || !source.endsWith(quote)) return null;
  let out = "";
  for (let at = 1; at < source.length - 1; at += 1) {
    if (source[at] === quote) return null;
    if (source[at] !== "\\") { out += source[at]; continue; }
    at += 1;
    if (at >= source.length - 1) return null;
    out += source[at] === "n" ? "\n" : source[at] === "t" ? "\t" : source[at];
  }
  return out;
}

const writeText = (text: string): string =>
  `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\t/g, "\\t")}"`;

/** A day relative to today, stored as `today+7` in a row and as a formula in the file. */
const RELATIVE = /^today(?:([+-])(\d+))?$/;

export function relativeDays(value: string): number | null {
  const match = RELATIVE.exec(value);
  if (!match) return null;
  return match[2] ? Number(match[2]) * (match[1] === "-" ? -1 : 1) : 0;
}

export function relativeLabel(days: number): string {
  if (days === 0) return t("bases.today", "today");
  if (days === 1) return t("bases.tomorrow", "tomorrow");
  if (days === -1) return t("bases.yesterday", "yesterday");
  return days > 0 ? t("bases.inDays", "{days} days from now", { days }) : t("bases.daysAgo", "{days} days ago", { days: -days });
}

function readValue(source: string): { value: string; literal: "text" | "number" | "bool" | "date" } | null {
  const text = source.trim();
  const quoted = readText(text);
  if (quoted !== null) return { value: quoted, literal: "text" };
  if (/^-?\d+(\.\d+)?$/.test(text)) return { value: text, literal: "number" };
  if (text === "true" || text === "false") return { value: text, literal: "bool" };
  const relative = /^today\(\)(?:\s*([+-])\s*"(\d+)\s*(?:d|day|days)")?$/.exec(text);
  if (relative) return { value: relative[2] ? `today${relative[1]}${Number(relative[2])}` : "today", literal: "date" };
  const date = /^date\(\s*("[^"]*"|'[^']*')\s*\)$/.exec(text);
  const day = date ? readText(date[1]) : null;
  return day !== null ? { value: day, literal: "date" } : null;
}

const COMPARE: Record<string, FilterOp> = { "==": "is", "!=": "isNot", ">": "gt", "<": "lt", ">=": "gte", "<=": "lte" };
const METHODS: Record<string, [FilterOp, FilterOp | null]> = {
  contains: ["contains", "notContains"], startsWith: ["startsWith", null], endsWith: ["endsWith", null],
};
const FILE_METHODS: Record<string, [string, FilterOp, FilterOp]> = {
  hasTag: ["file.tags", "hasTag", "notHasTag"], inFolder: ["file.folder", "inFolder", "notInFolder"],
  hasLink: ["file.links", "linksTo", "notLinksTo"],
};

/** Reads one expression as a row, or as code when no row says exactly the same. */
export function readExpression(source: string): FilterRow | FilterCode {
  const code: FilterCode = { type: "code", source };
  const text = source.trim();
  const row = (property: string, op: FilterOp, value = ""): FilterRow => ({ type: "row", property, op, value, source });
  const negated = text.startsWith("!") && !text.startsWith("!=");
  const call = /^(.*?)\.(\w+)\(([^()]*(?:\([^()]*\)[^()]*)*)\)$/s.exec(negated ? text.slice(1).trim() : text);
  if (call) {
    const [, target, method, argument] = call;
    if (target === "file" && FILE_METHODS[method]) {
      const [property, yes, no] = FILE_METHODS[method];
      const value = readText(argument.trim());
      return value ? row(property, negated ? no : yes, value) : code;
    }
    const property = readProperty(target);
    if (property === null) return code;
    if (method === "isEmpty" && !argument.trim()) return row(property, negated ? "notEmpty" : "empty");
    const ops = METHODS[method];
    const value = ops ? readText(argument.trim()) : null;
    const op = ops?.[negated ? 1 : 0];
    return op && value ? row(property, op, value) : code;
  }
  if (negated) return code;
  const compared = /^(note\[(?:"[^"]*"|'[^']*')\]|formula\[(?:"[^"]*"|'[^']*')\]|[\p{L}\p{N}_.]+)\s*(==|!=|>=|<=|>|<)\s*(.+)$/su.exec(text);
  if (!compared) return code;
  const property = readProperty(compared[1]);
  const value = readValue(compared[3]);
  if (property === null || !value || value.value === "") return code;
  const op = COMPARE[compared[2]];
  if (value.literal === "bool") {
    if (op === "is" && value.value === "true") return row(property, "checked");
    if (op === "isNot" && value.value === "true") return row(property, "unchecked");
    return code;
  }
  return row(property, op, value.value);
}

/** One row as an expression; null while it still needs a value. */
export function writeRow(row: FilterRow, kind: ValueKind): string | null {
  if (row.source !== undefined) return row.source;
  const property = propertyExpression(row.property);
  const value = row.value.trim();
  if (!NO_VALUE.has(row.op) && !value) return null;
  switch (row.op) {
    case "empty": return `${property}.isEmpty()`;
    case "notEmpty": return `!${property}.isEmpty()`;
    case "checked": return `${property} == true`;
    // A note without the property is not checked either.
    case "unchecked": return `${property} != true`;
    case "contains": return `${property}.contains(${writeText(value)})`;
    case "notContains": return `!${property}.contains(${writeText(value)})`;
    case "startsWith": return `${property}.startsWith(${writeText(value)})`;
    case "endsWith": return `${property}.endsWith(${writeText(value)})`;
    case "hasTag": return `file.hasTag(${writeText(value.replace(/^#/, ""))})`;
    case "notHasTag": return `!file.hasTag(${writeText(value.replace(/^#/, ""))})`;
    case "inFolder": return `file.inFolder(${writeText(value)})`;
    case "notInFolder": return `!file.inFolder(${writeText(value)})`;
    case "linksTo": return `file.hasLink(${writeText(value)})`;
    case "notLinksTo": return `!file.hasLink(${writeText(value)})`;
    default: break;
  }
  const sign = Object.entries(COMPARE).find(([, op]) => op === row.op)?.[0] ?? "==";
  if (kind === "number") return Number.isFinite(Number(value)) ? `${property} ${sign} ${Number(value)}` : null;
  if (kind === "date" || kind === "datetime") {
    const days = relativeDays(value);
    if (days !== null) return `${property} ${sign} today()${days === 0 ? "" : ` ${days < 0 ? "-" : "+"} "${Math.abs(days)} days"`}`;
    return DATE.test(value) || DATE_TIME.test(value) ? `${property} ${sign} date(${writeText(value)})` : null;
  }
  return `${property} ${sign} ${writeText(value)}`;
}

/** The filter tree of the file as an editable group; a lone expression is a group of one. */
export function readFilter(filter: BaseFilter | null): FilterGroup {
  if (filter === null) return { type: "group", match: "and", items: [] };
  if (typeof filter === "string") return { type: "group", match: "and", items: conjuncts(filter).map(readExpression) };
  return readNode(filter) as FilterGroup;
}

/** `a && b` as its parts, so that each is a condition of its own; anything with `||` beside it stays whole. */
function conjuncts(source: string): string[] {
  const parts: string[] = [];
  let quote = "", depth = 0, from = 0;
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at];
    if (quote) {
      if (char === "\\") at += 1;
      else if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    // A regular expression may hold quotes and brackets: not worth guessing.
    else if (char === "/" && !/[\w)\]]\s*$/.test(source.slice(0, at))) return [source];
    else if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) depth -= 1;
    else if (depth === 0 && source.startsWith("||", at)) return [source];
    else if (depth === 0 && source.startsWith("&&", at)) { parts.push(source.slice(from, at)); from = at + 2; at += 1; }
  }
  parts.push(source.slice(from));
  const trimmed = parts.map((part) => part.trim());
  return parts.length === 1 || quote || depth !== 0 || trimmed.some((part) => !part) ? [source] : trimmed;
}

function readNode(filter: BaseFilter): FilterNode {
  if (typeof filter === "string") return readExpression(filter);
  const [match, items] = Object.entries(filter)[0] as ["and" | "or" | "not", BaseFilter[]];
  return { type: "group", match, items: items.flatMap((item) =>
    match === "and" && typeof item === "string" ? conjuncts(item).map(readExpression) : [readNode(item)]) };
}

/** The group for the file; rows without a value yet and empty groups are left out. */
export function writeFilter(group: FilterGroup, kindOf: (id: string) => ValueKind): BaseFilter | null {
  const items: BaseFilter[] = [];
  for (const node of group.items) {
    const written = node.type === "group" ? writeFilter(node, kindOf)
      : node.type === "code" ? node.source.trim() || null : writeRow(node, kindOf(node.property));
    if (written !== null) items.push(written);
  }
  if (!items.length) return null;
  return group.match === "or" ? { or: items } : group.match === "not" ? { not: items } : { and: items };
}

export function countFilters(filter: BaseFilter | null): number {
  if (filter === null) return 0;
  if (typeof filter === "string") return 1;
  return Object.values(filter)[0].reduce((sum: number, item: BaseFilter) => sum + countFilters(item), 0);
}

/** What a condition says, for a chip: "Status is Done". */
export function filterLabel(node: FilterNode, choices: PropertyChoice[]): string {
  if (node.type === "code") return node.source;
  if (node.type === "group") {
    const joiner = node.match === "or" ? ` ${t("bases.or", "or")} ` : ` ${t("bases.and", "and")} `;
    const inner = node.items.map((item) => filterLabel(item, choices)).join(joiner);
    return node.match === "not" ? t("bases.noneOf", "Not: {items}", { items: inner }) : inner;
  }
  const choice = choices.find((item) => sameColumn(item.id, node.property));
  const kind = choice?.kind ?? "text";
  const name = choice?.name ?? columnProperty(node.property) ?? node.property;
  const label = operatorLabel(node.op, kind);
  if (NO_VALUE.has(node.op)) return `${name} ${label}`;
  const days = kind === "date" || kind === "datetime" ? relativeDays(node.value) : null;
  return `${name} ${label} ${days === null ? plainLink(node.value) : relativeLabel(days)}`;
}

/** What was typed for a filter as its value: the name of a linked note stands for the link. */
export function filterValue(text: string, values: readonly string[], many = false): string {
  const name = text.trim();
  if (!name || isLink(text)) return text;
  return values.find((value) => isLink(value) && plainLink(value).toLowerCase() === name.toLowerCase()) ?? (many ? `[[${name}]]` : text);
}

/** `[[Folder/Note|Shown]]` as the words a reader sees. */
export function plainLink(text: string): string {
  const inner = /^\[\[([^[\]]+)\]\]$/.exec(text.trim())?.[1];
  if (!inner) return text;
  const pipe = inner.indexOf("|");
  if (pipe >= 0) return inner.slice(pipe + 1).trim();
  return shownLink(inner.split("#")[0]).replace(/\.md$/i, "");
}

// ---------------------------------------------------------------------------
// A new note that belongs in the view

export type NewNotePlan = {
  folder: string;
  properties: Record<string, Json>;
  /** Conditions the app cannot fulfil: the note may not show in the view. */
  unmet: FilterNode[];
};

/** Folder, tags and properties that make a new note match the view's filters and its group. */
export function planNewNote(
  definition: BaseDefinition, choices: PropertyChoice[], today: string, preset: Record<string, Json> = {},
): NewNotePlan {
  const kindOf = (id: string) => choices.find((choice) => sameColumn(choice.id, id))?.kind ?? "text";
  const plan: NewNotePlan = { folder: "", properties: {}, unmet: [] };
  fulfil(readFilter(definition.baseFilters), plan, kindOf, today);
  fulfil(readFilter(definition.filters), plan, kindOf, today);
  for (const [id, value] of Object.entries(preset)) {
    const key = columnProperty(id);
    if (key !== null && !isBlank(value)) plan.properties[key] = value;
  }
  // The preset may give what a condition was missing.
  plan.unmet = plan.unmet.filter((node) => !(node.type === "row" && node.op === "notEmpty"
    && !isBlank(plan.properties[columnProperty(node.property) ?? ""])));
  return plan;
}

function fulfil(node: FilterNode, plan: NewNotePlan, kindOf: (id: string) => ValueKind, today: string): void {
  if (node.type === "code") {
    if (!/^file\.ext(\.lower\(\))?\s*==\s*["']md["']$/.test(node.source.trim())) plan.unmet.push(node);
    return;
  }
  if (node.type === "group") {
    if (node.match === "and") node.items.forEach((item) => fulfil(item, plan, kindOf, today));
    if (node.match === "or" && node.items.length) {
      // One of them is enough: the first that can be met in full.
      const tries = node.items.map((item) => {
        const copy: NewNotePlan = { folder: plan.folder, properties: { ...plan.properties }, unmet: [] };
        fulfil(item, copy, kindOf, today);
        return copy;
      });
      const best = tries.find((copy) => copy.unmet.length === 0) ?? tries[0];
      plan.folder = best.folder;
      plan.properties = best.properties;
      plan.unmet.push(...best.unmet);
    }
    // "None of": a note that is given nothing matches none of them.
    return;
  }
  const key = columnProperty(node.property);
  const kind = kindOf(node.property);
  const add = (name: string, item: string) => {
    const now = plan.properties[name];
    const list = Array.isArray(now) ? now : isBlank(now) ? [] : [now];
    plan.properties[name] = list.includes(item) ? list : [...list, item];
  };
  switch (node.op) {
    case "inFolder":
      if (!plan.folder || node.value.startsWith(`${plan.folder}/`)) plan.folder = node.value.replace(/^\/+|\/+$/g, "");
      return;
    case "hasTag": add("tags", node.value.replace(/^#/, "")); return;
    case "checked": if (key !== null) { plan.properties[key] = true; return; } break;
    case "contains":
      if (key !== null && (kind === "tags" || kind === "list")) { add(key, node.value); return; }
      break;
    case "is":
      if (node.property === "file.folder") { plan.folder = node.value; return; }
      if (node.property === "file.ext" && node.value === "md") return;
      if (key !== null) {
        const days = kind === "date" || kind === "datetime" ? relativeDays(node.value) : null;
        plan.properties[key] = kind === "number" ? Number(node.value) : days === null ? node.value : addDays(today, days);
        return;
      }
      break;
    // Nothing is set, so none of these is broken.
    case "isNot": case "empty": case "unchecked": case "notContains": case "notHasTag": case "notInFolder": case "notLinksTo": return;
    default: break;
  }
  plan.unmet.push(node);
}

/** The type the shared filters ask for, to name the button: "New project". */
export function newNoteLabel(definition: BaseDefinition): string {
  const find = (group: FilterGroup): string | null => {
    if (group.match !== "and") return null;
    for (const node of group.items) {
      if (node.type === "row" && node.op === "is" && columnProperty(node.property) === "type" && node.value) return node.value;
    }
    return null;
  };
  const type = find(readFilter(definition.baseFilters)) ?? find(readFilter(definition.filters));
  return type && /^[\p{L}\p{N} _-]{1,24}$/u.test(type)
    ? t("bases.newOfType", "New {type}", { type: type.toLowerCase() }) : t("bases.newNote", "New note");
}

// ---------------------------------------------------------------------------
// Layouts, names, summaries

export const LAYOUTS: { layout: BaseLayout; label: string; icon: "table" | "board" | "matrix" | "list" | "image" | "calendar" | "timeline" }[] = [
  { layout: "table", label: "Table", icon: "table" },
  { layout: "board", label: "Board", icon: "board" },
  { layout: "calendar", label: "Calendar", icon: "calendar" },
  { layout: "cards", label: "Cards", icon: "matrix" },
  { layout: "gallery", label: "Gallery", icon: "image" },
  { layout: "list", label: "List", icon: "list" },
  { layout: "timeline", label: "Timeline", icon: "timeline" },
];

/** A name no other view of the base has. */
export function freeName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((item) => item.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  const stem = name.replace(/ \d+$/, "");
  let number = 2;
  while (used.has(`${stem} ${number}`.toLowerCase())) number += 1;
  return `${stem} ${number}`;
}

const SUMMARY_LABELS: Record<string, string> = {
  Sum: "Sum", Average: "Average", Median: "Median", Min: "Smallest", Max: "Largest", Range: "Range",
  Stddev: "Standard deviation", Earliest: "Earliest", Latest: "Latest", Checked: "Checked", Unchecked: "Not checked",
  Filled: "Filled in", Empty: "Empty", Unique: "Different values",
};

export const summaryLabel = (name: string): string => SUMMARY_LABELS[name] ? t(`bases.summary.${name}`, SUMMARY_LABELS[name]) : name;

export function summariesFor(kind: ValueKind): string[] {
  const any = ["Filled", "Empty", "Unique"];
  if (kind === "number") return ["Sum", "Average", "Median", "Min", "Max", "Range", "Stddev", ...any];
  if (kind === "date" || kind === "datetime") return ["Earliest", "Latest", "Range", ...any];
  return kind === "checkbox" ? ["Checked", "Unchecked", ...any] : any;
}

/** The best guess for what a layout needs, so that switching to it shows something at once. */
export function layoutDefaults(layout: BaseLayout, definition: BaseDefinition, choices: PropertyChoice[]): {
  groupBy?: { property: string; ascending: boolean }; dateField?: string; endField?: string; coverImage?: string;
} {
  const own = choices.filter((choice) => columnProperty(choice.id) !== null);
  const named = (pattern: RegExp, kinds: ValueKind[]) =>
    own.find((choice) => kinds.includes(choice.kind) && pattern.test(columnProperty(choice.id)!))
    ?? own.find((choice) => kinds.includes(choice.kind));
  if (layout === "board" && (!definition.groupBy || columnProperty(definition.groupBy) === null)) {
    const group = named(/^(status|state|stage|phase)$/i, ["choice"]);
    return group ? { groupBy: { property: group.id, ascending: true } } : {};
  }
  if ((layout === "calendar" || layout === "timeline") && !definition.dateField) {
    const pattern = layout === "timeline" ? /start|begin|from/i : /due|date|deadline|when/i;
    const start = named(pattern, ["date", "datetime"]);
    const end = layout === "timeline"
      ? own.find((choice) => choice.id !== start?.id && ["date", "datetime"].includes(choice.kind)
        && /end|due|until|to|deadline|finish/i.test(columnProperty(choice.id)!)) : undefined;
    return { ...(start ? { dateField: start.id } : {}), ...(end ? { endField: end.id } : {}) };
  }
  if (layout === "gallery" && !definition.coverImage) {
    const cover = own.find((choice) => /cover|image|photo|picture|banner|thumbnail/i.test(columnProperty(choice.id)!));
    return cover ? { coverImage: cover.id } : {};
  }
  return {};
}

export type Tone = "slate" | "green" | "sand" | "moss" | "clay" | "frost";
const TONES: [RegExp, Tone][] = [
  [/^(done|finished|complete[d]?|closed|published|read|hotovo|yes)$/i, "green"],
  [/^(in progress|active|doing|started|reading|open|ongoing)$/i, "slate"],
  [/^(waiting|blocked|on hold|paused|review|medium|soon)$/i, "sand"],
  [/^(idea|planned|to ?do|backlog|new|later|next|low)$/i, "moss"],
  [/^(cancell?ed|overdue|failed|urgent|high|archived|dropped|critical)$/i, "clay"],
];
/** A choice keeps its colour everywhere; well-known words get the expected one. */
export function toneOf(value: string): Tone {
  const known = TONES.find(([pattern]) => pattern.test(value.trim()))?.[1];
  if (known) return known;
  let hash = 0;
  for (const char of value.toLowerCase()) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return (["slate", "sand", "moss", "frost", "green"] as const)[hash % 5];
}

// ---------------------------------------------------------------------------
// Dates

/** Today in the user's time zone. */
export function todayIso(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function dayOf(value: Json | undefined): string | null {
  return typeof value === "string" ? /^\d{4}-\d{2}-\d{2}(?=$|T)/.exec(value)?.[0] ?? null : null;
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The same day another month, or that month's last day. */
export function addMonths(day: string, months: number): string {
  const [year, month, date] = day.split("-").map(Number);
  const last = new Date(Date.UTC(year, month - 1 + months + 1, 0));
  return new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), Math.min(date, last.getUTCDate()), 12)).toISOString().slice(0, 10);
}

export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** The Monday on or before a day. */
export function weekStart(day: string): string {
  return addDays(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));
}

/** The whole weeks that show a month: five or six rows, Monday first. */
export function monthDays(day: string): string[] {
  const first = `${day.slice(0, 7)}-01`;
  const start = weekStart(first);
  const end = addDays(weekStart(addDays(addMonths(first, 1), -1)), 6);
  return Array.from({ length: daysBetween(start, end) + 1 }, (_, index) => addDays(start, index));
}

export const monthLabel = (day: string): string => monthYear(day);
export const weekdayLabel = (day: string): string => weekday(day, "short");
export const longDay = (day: string): string => longDate(day);

/** The short date, with the year when it is another one, and the time when there is one. */
export function dateLabel(value: string, today = todayIso()): string {
  const day = value.slice(0, 10);
  const text = shortDate(day, day.slice(0, 4) !== today.slice(0, 4));
  const time = value.length > 10 ? value.slice(11, 16) : "";
  return time ? `${text}, ${time}` : text;
}

export function numberLabel(value: number): string {
  // A year is not "2,026": digits are grouped from ten thousand up.
  return new Intl.NumberFormat("en", { maximumFractionDigits: 6, useGrouping: Math.abs(value) >= 10_000 })
    .format(value).replace(/,/g, "\u202f");
}

/** A cell as the plain text a copy or an export carries. */
export function cellText(value: Json | undefined): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(cellText).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return typeof value === "string" ? plainLink(value) : String(value);
}

const mdLine = (cells: string[]) => `| ${cells.map((text) => text.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ")).join(" | ")} |`;

/** The head of a view as a Markdown table, for pasting into a note or a spreadsheet; its rows come after it. */
export const markdownHead = (columns: BaseResult["columns"]): string =>
  `${mdLine(columns.map((column) => column.name))}\n${mdLine(columns.map(() => "---"))}`;
export const markdownRow = (row: { cells: Json[] }): string => mdLine(row.cells.map((value) => typeof value === "string" ? value : cellText(value)));
