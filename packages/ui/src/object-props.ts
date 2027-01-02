// What an object's properties look like to a person: their names, their
// kinds (a choice is text with options, stars are a number), the control
// each one gets, and the words of a warning before one is removed. Pure.

import { FILE_DATES } from "./file-dates.ts";
import { isKindType } from "./file-kind-type.ts";
import type { BaseRow, Json, NoteHost, ObjectProperty, ObjectType, SchemaChange, SchemaChangePlan } from "./host";
import { linkTarget } from "./link-name.ts";
import { columnId, columnProperty, dateLabel, isBlank, plainLink, type PropertyChoice, type ValueKind } from "./base-model.ts";
import { t } from "./i18n.ts";
import type { IconName } from "./icons";
import { titleOf } from "./note-names.ts";

export type PropertyLook = "text" | "choice" | "number" | "stars" | "date" | "checkbox" | "list" | "link";

export const LOOKS: { look: PropertyLook; label: string }[] = [
  { look: "text", label: "Text" }, { look: "choice", label: "Choice" }, { look: "date", label: "Date" },
  { look: "link", label: "Link" }, { look: "stars", label: "Stars" }, { look: "number", label: "Number" },
  { look: "checkbox", label: "Yes or no" }, { look: "list", label: "List" },
];

export const LOOK_ICONS: Record<PropertyLook, IconName> = {
  text: "type", choice: "choice", number: "hash", stars: "star", date: "calendar", checkbox: "tasks", list: "list", link: "link",
};

export const lookLabel = (look: PropertyLook): string => t(`objects.look.${look}`, LOOKS.find((item) => item.look === look)!.label);

export function lookOf(property: Pick<ObjectProperty, "kind" | "choices" | "stars">): PropertyLook {
  if (property.kind === "text" && property.choices) return "choice";
  if (property.kind === "number" && property.stars) return "stars";
  return property.kind;
}

/** `due_date` reads as "Due date"; the stored name stays as it is. */
export function propertyLabel(key: string): string {
  if (key === "url") return t("objects.url", "Web address");
  const words = key.replace(/[_-]+/g, " ").trim() || key;
  return words.charAt(0).toLocaleUpperCase() + words.slice(1);
}

/** The stored name for what a person typed: "Due date" is kept lower-case, like the names the app starts with. */
export function propertyKey(label: string): string {
  const text = label.trim().replace(/\s+/g, " ");
  return text.charAt(0).toLocaleLowerCase() + text.slice(1);
}

/** The day a daily note is about: the app writes it, as it does `created` and `updated`. */
export const isDayOf = (type: Pick<ObjectType, "name">, key: string): boolean => type.name === "Daily" && key === "date";
/** The properties of a type as its settings show them: the day is one of a daily note's own, also where the template does not name it. */
export const withOwnDay = (type: ObjectType): ObjectType => isKindType(type)
  // A table, drawing or canvas has its dates like any object; they are no part of what a person set up for the kind.
  ? type.files === "artifacts" ? type : { ...type, properties: [...type.properties, ...FILE_DATES.filter(({ key }) => !type.properties.some((property) => property.key === key))] }
  : type.name !== "Daily" || type.properties.some((property) => property.key === "date") ? type
  : { ...type, properties: [{ key: "date", kind: "date" } as ObjectProperty, ...type.properties] };

/** What a property is, in a few words: "Choice · 3", "Link to Person". */
export function propertyDetail(property: ObjectProperty, type?: Pick<ObjectType, "name">): string {
  if (property.auto || type && isDayOf(type, property.key)) return t("objects.autoDate", "Filled in for you");
  const look = lookOf(property);
  if (look === "choice") return t("objects.choiceCount", "Choice · {count}", { count: property.choices!.length });
  if (look === "link" && !property.target) return property.many ? t("objects.linksToAny", "Links to anything") : t("objects.linkToAny", "Link to anything");
  if (look === "link") return property.many ? t("objects.linksTo", "Links to {type}", { type: property.target! }) : t("objects.linkTo", "Link to {type}", { type: property.target! });
  return lookLabel(look);
}

export const typePlural = (type: ObjectType): string => type.plural || type.name;

/**
 * The type's name over a list of its objects. "Tasks" is the page of every open
 * task in every note; the Task type's own list holds pages, so it says so.
 */
export const objectListName = (type: ObjectType, translate: typeof t = t): string =>
  type.name === "Task" && typePlural(type) === "Tasks" ? translate("objects.taskPages", "Task pages") : typePlural(type);
const lower = (text: string) => /^\p{Lu}\p{Ll}/u.test(text) ? text.charAt(0).toLocaleLowerCase() + text.slice(1) : text;
/** "6 books", "1 book". */
export const countOf = (count: number, type: ObjectType): string => `${count} ${lower(count === 1 ? type.name : typePlural(type))}`;
/** What a new object starts from unless another template is chosen. */
export const defaultTemplate = (type: ObjectType): string => type.default_template ?? type.template;
/** Every template of a type, the default one first. */
export const templatesOf = (type: ObjectType): string[] => {
  const first = defaultTemplate(type);
  return [first, ...[type.template, ...(type.templates ?? [])].filter((path) => path !== first)];
};
export const typeWord = (type: ObjectType): string => lower(type.name);
export const pluralWord = (type: ObjectType): string => lower(typePlural(type));

const HINTS: Record<string, string> = {
  Note: "Free text", Person: "Who they are and how you know them", Project: "A goal, its deadline and who leads it",
  Meeting: "When it is and who comes", Idea: "Write it down now, work it out later", Task: "Something to do",
  Daily: "Today's page", "Inbox item": "Something to sort out later",
};

/** One line under a type in the New menu: what it holds. */
export function typeHint(type: ObjectType): string {
  const fixed = HINTS[type.name];
  if (fixed) return t(`objects.hint.${type.name.replace(/\W/g, "")}`, fixed);
  const names = type.properties.slice(0, 3).map((property) => propertyLabel(property.key));
  return names.length ? [names[0], ...names.slice(1).map(lower)].join(", ") : t("objects.hint.Note", "Free text");
}

// ---------- Controls ----------

const VALUE_KINDS: Record<PropertyLook, ValueKind> = {
  text: "text", choice: "choice", number: "number", stars: "number", date: "date", checkbox: "checkbox", list: "list", link: "link",
};

/** The property as the shared value editors take it. */
export function propertyChoice(property: ObjectProperty, types: readonly ObjectType[], values: readonly string[] = []): PropertyChoice {
  const look = lookOf(property);
  const options = [...(property.choices ?? []), ...values.filter((value) => !property.choices?.includes(value))];
  const target = property.target ? types.find((type) => type.name === property.target) : undefined;
  return {
    id: columnId(property.key), name: propertyLabel(property.key), kind: VALUE_KINDS[look], values: options,
    ...(look === "stars" ? { stars: property.stars } : {}), ...(target ? { target } : {}), ...(property.many && look === "link" ? { many: true } : {}),
    icon: target ? target.icon : LOOK_ICONS[look],
  };
}

/** A type's overview: its properties by their own names, options and controls; everything else as Bases sees it. */
export function typedChoices(choices: readonly PropertyChoice[], type: ObjectType, types: readonly ObjectType[]): PropertyChoice[] {
  const declared = new Map(type.properties.map((property) => [columnId(property.key), property]));
  const seen = new Set<string>();
  const out = choices.map((choice) => {
    const property = declared.get(columnId(choice.id));
    if (!property) return columnProperty(choice.id) === null ? choice : { ...choice, name: propertyLabel(choice.name) };
    seen.add(columnId(choice.id));
    const next = propertyChoice(property, types, choice.values);
    // A column named by hand keeps its name.
    return { ...next, id: choice.id, name: choice.name === property.key ? next.name : choice.name };
  });
  for (const [id, property] of declared) if (!seen.has(id)) out.push(propertyChoice(property, types));
  return out;
}

// ---------- Removing a property ----------

export type LostValue = { path: string; name: string; value: string };

export const objectName = (path: string): string => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

const DATE = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
const isDay = (day: string): boolean => {
  const time = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(day);
};

export function shownValue(value: unknown): string {
  const day = typeof value === "string" ? DATE.exec(value)?.[1] : undefined;
  if (day && isDay(day)) return dateLabel(value as string);
  if (Array.isArray(value)) return value.map(shownValue).filter(Boolean).join(", ");
  if (value === true) return t("common.yes", "Yes");
  if (value === false) return t("common.no", "No");
  if (value && typeof value === "object") return JSON.stringify(value);
  return value === null || value === undefined ? "" : plainLink(String(value));
}

/** Two values to choose from; as written when they would look the same. */
export function shownPair(first: unknown, second: unknown): [string, string] {
  const shown: [string, string] = [shownValue(first), shownValue(second)];
  if (shown[0] !== shown[1]) return shown;
  if (typeof first === "string" && typeof second === "string") return [first, second];
  return [JSON.stringify(first), JSON.stringify(second)];
}

/** The objects that lose a value when a property goes, by name; templates hold no content of the person's. */
export function lostValues(type: ObjectType, plan: SchemaChangePlan): LostValue[] {
  const templates = new Set([type.template, ...(type.templates ?? [])]);
  return plan.files.filter((file) => !templates.has(file.path) && !isBlank(file.former_value as Json))
    .map((file) => ({ path: file.path, name: titleOf(file.path) ?? objectName(file.path), value: shownValue(file.former_value) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The objects a plan writes to, without the type's templates. */
export function changedObjects(type: ObjectType, plan: SchemaChangePlan): number {
  const templates = new Set([type.template, ...(type.templates ?? [])]);
  return plan.files.filter((file) => file.splice !== null && file.path !== type.base && !templates.has(file.path)).length;
}

// ---------- Editing a property ----------

/** `starts` marks the option picked for new objects: it stays that option whatever it is called next. */
export type OptionDraft = { from: string | null; name: string; starts?: true };
export type PropertyDraft = {
  label: string; look: PropertyLook; /** The type a link leads to; empty for any note. */ target: string; /** Of a link: it holds several. */ many: boolean; options: OptionDraft[]; stars: number;
  /** The value a new object starts with. Of an option, the name it had before this edit, unless one is marked `starts`. */
  preset: Json;
};

export function draftOf(property: ObjectProperty | null, types: readonly ObjectType[]): PropertyDraft {
  return {
    label: property ? propertyLabel(property.key) : "", look: property ? lookOf(property) : "text",
    target: property?.kind === "link" ? property.target ?? "" : types.find((type) => type.name === "Person")?.name ?? types[0]?.name ?? "",
    // A list that becomes links keeps all of its values.
    many: property?.many ?? property?.kind === "list",
    options: (property?.choices ?? []).map((name) => ({ from: name, name })), stars: property?.stars ?? 5,
    preset: property?.default ?? null,
  };
}

/** The value a new object starts with, by the names the options have now. */
export const presetValue = (draft: PropertyDraft): Json => {
  if (isBlank(draft.preset) && draft.look !== "choice") return null;
  if (draft.look !== "choice") return draft.preset;
  const option = draft.options.find((item) => item.starts)
    ?? (isBlank(draft.preset) ? undefined : draft.options.find((item) => item.from === draft.preset) ?? draft.options.find((item) => item.from === null && item.name.trim() === draft.preset));
  return option?.name.trim() || null;
};

/** The draft with another starting value; an option is remembered itself, not by its name. */
export function withPreset(draft: PropertyDraft, preset: Json): PropertyDraft {
  if (draft.look !== "choice") return { ...draft, preset };
  const at = draft.options.findIndex((option) => option.name.trim() !== "" && option.name.trim() === preset);
  return { ...draft, preset: null, options: draft.options.map(({ from, name }, index) => index === at ? { from, name, starts: true } : { from, name }) };
}

/** The property a draft describes, for the editor of its first value. */
export const draftShape = (draft: PropertyDraft, key: string): ObjectProperty => ({ key, ...definition(draft) });

/** The draft with one link or several; a first value it has goes along. */
export function withMany(draft: PropertyDraft, many: boolean): PropertyDraft {
  const { preset } = draft;
  return { ...draft, many, preset: isBlank(preset) ? null : many ? (Array.isArray(preset) ? preset : [preset]) : Array.isArray(preset) ? preset[0] ?? null : preset };
}

function definition(draft: PropertyDraft) {
  const { look } = draft;
  const choices = [...new Set(draft.options.map((option) => option.name.trim()).filter(Boolean))];
  return {
    kind: (look === "choice" ? "text" : look === "stars" ? "number" : look) as ObjectProperty["kind"],
    ...(look === "choice" ? { choices } : {}), ...(look === "stars" ? { stars: draft.stars } : {}),
    ...(look === "link" ? { ...(draft.target ? { target: draft.target } : {}), ...(draft.many ? { many: true } : {}) } : {}),
  };
}

/**
 * The changes that make `property` read as `draft`, in the order to apply
 * them: options renamed in every object first, then what the property is,
 * then its name. Empty when nothing changed.
 */
export function propertyChanges(property: ObjectProperty | null, draft: PropertyDraft): SchemaChange[] {
  const label = draft.label.trim();
  const next = definition(draft);
  const preset = presetValue(draft);
  if (!property) return [{ action: "add", key: propertyKey(label), ...next, ...(preset === null ? {} : { preset }) }];
  const changes: SchemaChange[] = [];
  const { key } = property;
  let options = property.choices ?? [];
  // What new objects start with follows its option through every rename below.
  let start = property.default ?? null;
  if (draft.look === "choice" && property.choices) {
    const rename = (from: string, to: string, swap = false) => {
      changes.push({ action: "rename_choice", key, from, to, ...(swap ? { swap: true as const } : {}) });
      start = start === from ? to : swap && start === to ? from : start;
      options = swap ? options.map((item) => item === from ? to : item === to ? from : item) : options.includes(to) ? options.filter((item) => item !== from) : options.map((item) => item === from ? to : item);
    };
    const waiting = draft.options.map((option) => ({ from: option.from ?? "", to: option.name.trim() })).filter(({ from, to }) => from && to && from !== to);
    while (waiting.length) {
      // A name another option is about to leave is free only after that one: else the two would become one.
      const free = waiting.findIndex((item) => !waiting.some((other) => other !== item && other.from === item.to));
      if (free >= 0) { const [{ from, to }] = waiting.splice(free, 1); rename(from, to); continue; }
      // Only rings are left: trade names pair by pair, in one step each, so no made-up name can meet a value someone has.
      const [{ from, to }] = waiting.splice(0, 1);
      rename(from, to, true);
      for (const item of waiting) if (item.from === to) item.from = from;
      for (let at = waiting.length - 1; at >= 0; at -= 1) if (waiting[at].from === waiting[at].to) waiting.splice(at, 1);
    }
  }
  const presetChanged = JSON.stringify(preset) !== JSON.stringify(isBlank(start) ? null : start);
  const same = lookOf(property) === draft.look && (next.target ?? null) === (property.target ?? null) && (next.many ?? false) === (property.many ?? false)
    && (next.stars ?? null) === (property.stars ?? null)
    && (draft.look !== "choice" || JSON.stringify(next.choices) === JSON.stringify(options));
  if (!same || presetChanged) changes.push({ action: "define", key, ...next, ...(presetChanged ? { preset: preset ?? "" } : {}) });
  if (label !== propertyLabel(key) && label !== key) changes.push({ action: "rename", key, to: propertyKey(label) });
  return changes;
}

/** The change that puts back what `define` or `move` had before is the host's Undo; this names a finished change. */
export function changeSentence(type: ObjectType, change: SchemaChange, count: number): string {
  const values = { type: pluralWord(type), count: countOf(count, type) };
  switch (change.action) {
    case "add": return t("objects.didAdd", "Added {name} to every {type}.", { name: propertyLabel(change.key), type: typeWord(type) });
    case "remove": return t("objects.didRemove", "Removed {name} from {type}.", { name: propertyLabel(change.key), ...values });
    case "rename": return t("objects.didRename", "{name} is now {to}.", { name: propertyLabel(change.key), to: propertyLabel(change.to) });
    case "rename_choice": return change.swap ? t("objects.didSwapChoice", "“{from}” and “{to}” changed places in {count}.", { from: change.from, to: change.to, ...values }) : t("objects.didRenameChoice", "“{from}” is now “{to}” in {count}.", { from: change.from, to: change.to, ...values });
    case "rename_type": return t("objects.didRenameType", "The type is now called {name}.", { name: change.to });
    case "remove_type": return t("objects.didRemoveType", "Removed the type {name}. Everything you wrote stays.", { name: type.name });
    case "move": return t("objects.didMove", "Moved {name}.", { name: propertyLabel(change.key) });
    default: return t("objects.didDefine", "Saved {name}.", { name: propertyLabel(change.key) });
  }
}

// ---------- Relations ----------

export type Mention = { path: string; name: string; type: string; note: Json };
/** What links here in one way: how many there are, and the first of them. */
export type Linked = { count: number; items: Mention[]; answer: string | null };
export type Relation = Linked & { type: ObjectType; property: ObjectProperty };

/** Every link property that can point at `type`, with the type that has it. */
export function incoming(type: ObjectType, types: readonly ObjectType[]): { type: ObjectType; property: ObjectProperty }[] {
  return types.flatMap((other) => other.properties
    .filter((property) => property.kind === "link" && (!property.target || property.target === type.name)).map((property) => ({ type: other, property })));
}

const inExpression = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\//g, "\\x2F");

/** Links shown at first, and that a button adds. */
export const LINKS = 100;

/**
 * The questions for what links to the note at `path`: one for each property
 * that can hold such a link, then one for the notes that only mention it.
 * A link in a property is not among a note's links, so its text is looked at.
 */
export function linkQueries(path: string, type: ObjectType, types: readonly ObjectType[]): { relations: { type: ObjectType; property: ObjectProperty; source: string }[]; mentions: string } {
  const full = path.replace(/\.md$/i, "").toLowerCase();
  const target = `(${inExpression(full)}|${inExpression(full.slice(full.lastIndexOf("/") + 1))})([.]md)?`;
  const templates = [...new Set(types.flatMap((item) => [item.template, ...(item.templates ?? [])]))].filter(Boolean);
  const notes = [`file.ext.lower() == "md"`, ...[path, ...templates].map((other) => `file.path != ${JSON.stringify(other)}`)];
  const source = (filters: string[], columns: string[]) => `filters: '${filters.join(" && ").replaceAll("'", "''")}'\nviews:\n  - type: table\n    name: Links\n    order:\n      - file.name\n${
    columns.map((key) => `      - ${JSON.stringify(`note.${key}`)}\n`).join("")}    sort:\n      - property: file.name\n        direction: ASC\n`;
  const relations = incoming(type, types).map((relation) => {
    const choice = relation.type.properties.find((property) => property.choices);
    const holds = `/\\[\\[\\s*${target}\\s*(\\]|[|]|#|$)/.matches(note[${JSON.stringify(relation.property.key)}].toString().lower())`;
    return { ...relation, holds: `(type == ${JSON.stringify(relation.type.name)} && ${holds})`, columns: ["type", ...(choice ? [choice.key] : [])] };
  });
  return {
    relations: relations.map(({ type: other, property, holds, columns }) => ({ type: other, property, source: source([...notes, holds], columns) })),
    mentions: source([...notes, "file.hasLink(this.file)", `!file.links.filter(/^${target}$/.matches(value.toString().lower())).isEmpty()`, ...relations.map(({ holds }) => `!${holds}`)], ["type"]),
  };
}

const byName = (a: Mention, b: Mention) => a.name.localeCompare(b.name);
const mentionOf = (relation: boolean) => (row: BaseRow): Mention =>
  ({ path: row.path, name: titleOf(row.path) ?? objectName(row.path), type: String(row.cells[1] ?? ""), note: relation ? row.cells[2] ?? null : null });

/** What links to an object: by the property it stands in, and the plain mentions. */
export async function linksTo(host: NoteHost, path: string, type: ObjectType, types: readonly ObjectType[], signal?: AbortSignal): Promise<{ relations: Relation[]; mentions: Linked }> {
  const queries = linkQueries(path, type, types);
  let first = true;
  const linked = async (source: string, relation: boolean): Promise<Linked> => {
    // The files are looked at once for all of these questions.
    const result = await host.askBase(null, { rows: LINKS }, { source, thisPath: path, ...(signal ? { signal } : {}), ...(first ? {} : { changed: [] }) });
    first = false;
    const items = result.groups.flatMap((group) => group.rows).map(mentionOf(relation));
    return { count: result.shown, items: result.shown > items.length ? items : items.sort(byName), answer: result.id };
  };
  const mentions = await linked(queries.mentions, false);
  const relations: Relation[] = [];
  for (const { type: other, property, source } of queries.relations) relations.push({ type: other, property, ...await linked(source, true) });
  return { relations, mentions };
}

/** The same with the next ones; null when it has to be asked again. */
export async function moreLinks<T extends Linked>(host: NoteHost, linked: T, relation: boolean): Promise<T | null> {
  const page = linked.answer && await host.basePage(linked.answer, { windows: [{ group: 0, from: linked.items.length, count: LINKS }] });
  const rows = page ? page.windows?.[0]?.rows ?? [] : [];
  return rows.length ? { ...linked, items: [...linked.items, ...rows.map(mentionOf(relation))] } : null;
}

/** The link to an object; a name two notes share is linked by its whole path. */
export const linkTo = (path: string, paths: readonly string[]): string => `[[${linkTarget(path, paths)}]]`;
