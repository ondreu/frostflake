// What the windows for bulk changes say and send: adding dates, splitting a
// type, merging two types and merging two objects. Pure, so it is tested alone.

import type { BulkChange, BulkPlan, ObjectType } from "./host";
import type { t as translate } from "./i18n.ts";
import { objectName, propertyLabel } from "./object-props.ts";
import { operationProblem } from "./object-shell-model.ts";

type Translate = typeof translate;

/** The dates the app can keep for an object. */
export const DATE_KEYS = ["created", "updated"] as const;

/** The dates a type does not have from the app yet. */
export function missingDates(type: ObjectType): string[] {
  return DATE_KEYS.filter((key) => !type.properties.some((property) => property.key === key && property.auto));
}

/** Types whose objects could get dates; the ones the app fills by itself are left out. */
export const undated = (types: readonly ObjectType[]): ObjectType[] => types.filter((type) => missingDates(type).length > 0);

/** Where a property of a type that ends goes: a property of the other type, `add` to it, or `stay` in the notes. */
export type Place = { to: string } | "add" | "stay";

export function startingPlaces(from: ObjectType, into: ObjectType): Map<string, Place> {
  const keys = new Set(into.properties.map((property) => property.key));
  return new Map(from.properties.map((property) => [property.key, keys.has(property.key) ? { to: property.key } : "add"]));
}

/** Sends one property somewhere; another that went there stays in the notes instead. */
export function placeProperty(places: ReadonlyMap<string, Place>, key: string, place: Place): Map<string, Place> {
  const next = new Map(places);
  if (typeof place === "object") {
    for (const [other, at] of places) if (other !== key && typeof at === "object" && at.to === place.to) next.set(other, "stay");
  }
  return next.set(key, place);
}

export function mergeTypesChange(from: string, into: string, places: ReadonlyMap<string, Place>): BulkChange {
  const mapping: Record<string, string> = {};
  const add: string[] = [];
  for (const [key, place] of places) {
    if (place === "add") add.push(key);
    else if (place !== "stay") mapping[key] = place.to;
  }
  return { action: "merge_types", from, into, mapping, add };
}

/** How many objects get an empty date of creation, because nothing says when they were made. */
export function withoutCreated(plan: BulkPlan): number {
  const objects = new Set(plan.objects);
  return plan.files.filter((file) => objects.has(file.path) && /(^|\n)created:[ \t]*(\r?\n|$)/.test(file.splice?.replacement ?? "")).length;
}

const LISTED = 5;

/** A value as the notes hold it, short enough for a sentence. */
function plainValue(json: string | undefined): string {
  let text = json ?? "";
  try { const value: unknown = JSON.parse(text); text = Array.isArray(value) ? value.join(", ") : typeof value === "object" ? text : String(value); } catch { /* shown as it is */ }
  return text.length > 24 ? `${text.slice(0, 24)}…` : text;
}

/** The names of files for a sentence, and how many more there are. */
export function namesOf(paths: readonly string[], t: Translate): string {
  const unique = [...new Set(paths.map(objectName))];
  return unique.slice(0, LISTED).join(", ") + (unique.length > LISTED ? t("objects.andMore", " and {count} more", { count: unique.length - LISTED }) : "");
}

/** What a person should know before agreeing, in plain sentences. */
export function noticeSentences(plan: BulkPlan, from: string, t: Translate, action?: BulkChange["action"]): string[] {
  const by = new Map<string, { path?: string; name?: string }[]>();
  for (const notice of plan.notices) by.set(notice.code, [...(by.get(notice.code) ?? []), notice]);
  const list = (items: string[]) => {
    const unique = [...new Set(items)];
    return unique.slice(0, LISTED).join(", ") + (unique.length > LISTED ? t("objects.andMore", " and {count} more", { count: unique.length - LISTED }) : "");
  };
  const paths = (code: string) => list((by.get(code) ?? []).map((notice) => objectName(notice.path ?? "")));
  const names = (code: string, show = (name: string) => name) => list((by.get(code) ?? []).map((notice) => show(notice.name ?? "")));
  const said: string[] = [];
  if (by.has("only_in_notes")) said.push(t("bulk.onlyInNotes", "Stays written in the notes only: {names}.", { names: names("only_in_notes", propertyLabel) }));
  const renamed = by.get("renamed") ?? [];
  if (renamed.length) said.push(t("bulk.renamed", "Another object has the same name, so these get a new one: {names}.", { names: list(renamed.map((notice) => `${objectName(notice.path ?? "")} → ${notice.name ?? ""}`)) }));
  if (by.has("value_kept")) said.push(action === "change_kind"
    ? t("bulk.valueUnfit", "These do not fit and stay as they are written: {names}.", { names: list(by.get("value_kept")!.map((notice) => `${objectName(notice.path ?? "")} (${plainValue(notice.name)})`)) })
    : t("bulk.valueKept", "A value does not fit its new property and stays under its old name in: {names}.", { names: paths("value_kept") }));
  if (by.has("preset_cleared")) said.push(t("bulk.presetCleared", "What new objects start with does not fit and is emptied in: {names}.", { names: paths("preset_cleared") }));
  if (by.has("choices_removed")) said.push(t("bulk.choicesRemoved", "The list of options goes, because only text can have one: {names}.", { names: paths("choices_removed") }));
  if (by.has("view_compares")) said.push(t("bulk.viewCompares", "These lists filter by {from} and may show something else: {names}.", { from, names: paths("view_compares") }));
  if (by.has("view_not_changed")) said.push(t("bulk.viewNotChanged", "These lists are written in a way that cannot be changed safely and still ask for {from}: {names}.", { from, names: paths("view_not_changed") }));
  if (by.has("links_stay")) said.push(t("bulk.linksStay", "These properties still link to {from} only: {names}.", { from, names: names("links_stay") }));
  if (by.has("link_unwritten")) said.push(t("bulk.linkUnwritten", "A link in the properties of these cannot be changed and stays as it is: {names}.", { names: paths("link_unwritten") }));
  if (by.has("view_in_note")) said.push(action === "change_kind" ? t("bulk.viewInNoteCheck", "A view written in these notes uses {from}. Check it: {names}.", { from, names: paths("view_in_note") }) : t("bulk.viewInNote", "A view written in these notes asks for {from} and has to be changed by hand: {names}.", { from, names: paths("view_in_note") }));
  if (by.has("same_heading")) said.push(t("bulk.sameHeading", "Both have the heading {names}. A link to it will open the first one.", { names: names("same_heading") }));
  if (by.has("not_renamed")) said.push(t("bulk.notRenamed", "Written in a way that cannot be changed safely, so {from} stays in: {names}.", { from, names: paths("not_renamed") }));
  if (by.has("changed_meanwhile")) said.push(t("bulk.skipped", "Skipped, because they changed meanwhile: {names}.", { names: paths("changed_meanwhile") }));
  if (by.has("view_mixed")) said.push(t("bulk.viewMixed", "These bases also list notes that keep {from}, so they still ask for it: {names}.", { from, names: paths("view_mixed") }));
  if (by.has("view_unsure")) said.push(t("bulk.viewUnsure", "It is not clear which notes these bases list, so they still ask for {from}: {names}.", { from, names: paths("view_unsure") }));
  if (by.has("type_follows")) said.push(t("bulk.typeFollows", "{from} belongs to a type, so all objects of that type follow, also those this base does not list: {names}.", { from, names: names("type_follows", (name) => name) }));
  if (by.has("not_read")) said.push(t("bulk.notRead", "Could not be read as text and is left alone: {names}.", { names: paths("not_read") }));
  return said;
}

/** Objects that go to another folder with their type; one that goes to the trash is not among them. */
export type Moves = ReadonlyMap<string, string>;

export const movesOf = (plan: BulkPlan): Moves =>
  new Map(plan.files.flatMap((file): [string, string][] => file.to && !file.to.startsWith(".") ? [[file.path, file.to]] : []));

/** A plain sentence for a refused bulk change; nothing was written. */
export function bulkProblem(error: unknown, t: Translate): string {
  const failure = error as { code?: string; related_path?: string | null } | null;
  const name = failure?.related_path ? objectName(failure.related_path) : "";
  switch (failure?.code) {
    case "nothing_selected": return t("bulk.nothing", "Nothing matches, so there is nothing to change.");
    case "not_this_type": return t("bulk.notThisType", "“{name}” is not of this type any more. Nothing was changed.", { name });
    case "different_types": return t("bulk.differentTypes", "The two are of different types. Change the type of one of them first. Nothing was changed.");
    case "unreadable_note": case "duplicate_key": case "invalid_frontmatter": case "unsupported_frontmatter_layout": case "missing_frontmatter":
      return name ? t("bulk.unreadable", "The properties of “{name}” are written in a way that cannot be changed safely, so nothing was changed. Correct them first.", { name }) : operationProblem(error, t);
    case "same_block_id": return t("bulk.sameBlock", "Both texts have a paragraph marked ^{name}, so links to it would be mixed up. Rename one first. Nothing was changed.", { name: failure.related_path ?? "" });
    case "same_link_label": return t("bulk.sameLabel", "Both texts use the link label [{name}] for a different address. Rename one first. Nothing was changed.", { name: failure.related_path ?? "" });
    case "open_code_block": return t("bulk.openCode", "A code block in “{name}” has no end, so the texts cannot be joined. Close it first. Nothing was changed.", { name });
    case "link_problems": return t("bulk.linkProblem", "A link in “{name}” cannot be redirected safely. Nothing was changed.", { name });
    case "property_kind_conflict": return t("bulk.kindConflict", "The property {name} already means something else in this notebook. Rename that one first. Nothing was changed.", { name: propertyLabel(failure.related_path ?? "") });
    case "property_exists": return t("bulk.propertyExists", "“{name}” already has a property of that name. Choose another name. Nothing was changed.", { name });
    case "reserved_property": case "automatic_property": return t("bulk.fixedProperty", "Frostflake uses {name} itself, so it stays as it is. Nothing was changed.", { name: propertyLabel(failure.related_path ?? "") });
    case "unknown_property": return t("bulk.unknownProperty", "No note has the property {name} any more. Nothing was changed.", { name: propertyLabel(failure.related_path ?? "") });
    case "invalid_property": return t("bulk.badProperty", "A property cannot have this name. Choose another one.");
    case "view_not_found": return t("bulk.viewGone", "This base is not there as it was any more. Open it again and repeat the change. Nothing was changed.");
    case "view_not_changed": return t("bulk.viewFixed", "“{name}” is written in a way that cannot be changed safely, so nothing was changed.", { name });
    case "invalid_property_key": return t("objects.keyChars", "Use letters, numbers, spaces, - or _ in a property name.");
    case "missing_link_target": return t("bulk.linkTarget", "Choose the type it links to.");
    case "missing_template": return t("bulk.templateGone", "This template is not there any more. Nothing was changed.");
    default: return operationProblem(error, t);
  }
}
