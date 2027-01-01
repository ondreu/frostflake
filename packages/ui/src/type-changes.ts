// Changes of a type, carried out one after another through the host's
// checked preview and apply, with one Undo for all of them. Also what a type
// change of objects carries over. No interface here, so it is tested alone.

import type { Json, NoteHost, ObjectType, SchemaChange, SchemaChangePlan, TypeChangeMode, TypeChangePlan } from "./host";
import { fileFilter } from "./file-bases.ts";
import { isKindType } from "./file-kind-type.ts";
import { shownValue } from "./object-props.ts";

export type Applied = { undo: () => Promise<void>; plans: SchemaChangePlan[] };

/**
 * Applies the changes in order. When one is refused, the ones before it are
 * undone, so a refused edit leaves the type as it was.
 */
export async function applyChanges(host: NoteHost, typeName: string, changes: readonly SchemaChange[], reviewed?: SchemaChangePlan): Promise<Applied> {
  const done: string[] = [];
  const plans: SchemaChangePlan[] = [];
  const undo = async () => { while (done.length) { await host.undoSchemaChange!(done[done.length - 1]); done.pop(); } };
  let name = typeName;
  try {
    for (const change of changes) {
      const plan = reviewed ?? await host.previewSchemaChange!(name, change);
      done.push((await host.applySchemaChange!(name, change, plan.id)).id);
      plans.push(plan);
      if (change.action === "rename_type") name = change.to;
    }
  } catch (problem) {
    await undo();
    throw problem;
  }
  return { undo, plans };
}

/** Changes a type's icon or how new objects are named; everything else goes along as it is. */
export async function updateType(host: NoteHost, type: ObjectType, fields: { icon?: string; color?: string | null; file_name?: string }): Promise<void> {
  const revision = host.objectTemplateFile ? (await host.objectTemplateFile(type.template)).revision : type.template_revision ?? "";
  await host.updateObjectType!({
    type: type.name, name: type.name, plural: type.plural, icon: type.icon, color: type.color ?? null, folder: type.folder, file_name: type.file_name,
    template: type.template, base: type.base, properties: type.properties, view: type.view, ...fields, expected_revision: revision,
  });
}

// ---------- What the objects of a type hold ----------

export type Usage = { total: number; filled: Map<string, number>; options: Map<string, Map<string, number>> };

const quoted = (text: string) => `'${text.replace(/'/g, "''")}'`;

/** How many objects a type has, how many have each property filled in, and how often each value is used. */
export async function typeUsage(host: NoteHost, type: ObjectType): Promise<Usage> {
  const keys = type.properties.map((property) => property.key);
  // A template is a shape of an object, not one of them.
  const objects = isKindType(type) ? [fileFilter(type.files)] : [`type == ${JSON.stringify(type.name)}`, ...[type.template, ...(type.templates ?? [])].filter(Boolean).map((path) => `file.path != ${JSON.stringify(path)}`)];
  const source = `filters: ${quoted(objects.join(" && "))}\nviews:\n  - type: table\n    name: All\n    order:\n      - file.name\n`
    + keys.map((key) => `      - ${JSON.stringify(`note.${key}`)}\n`).join("");
  const { id, total } = await host.askBase(null, {}, { source });
  const uses = id === null || !total ? [] : (await host.basePage(id, { uses: true }))?.uses;
  if (!uses) throw new Error("The objects changed while they were counted.");
  const usage: Usage = { total, filled: new Map(), options: new Map() };
  for (const key of keys) {
    const used = uses.find((item) => item.column === `note.${key}`);
    if (!used?.filled) continue;
    usage.filled.set(key, used.filled);
    usage.options.set(key, new Map(used.values));
  }
  return usage;
}

// ---------- Changing the type of objects ----------

/** Where a property goes: a property of the new type, `undefined` to stay as an extra detail, `null` to be left out. */
export type Carry = { from: string; values: string[]; to: string | null | undefined };

const OWN = new Set(["type", "frostflake"]);

/** Every property the objects hold, with a few of its values. A property of the same name is filled; all others stay. */
export function carryRows(notes: readonly (readonly [string, Json][])[], destination: ObjectType): Carry[] {
  const rows = new Map<string, Carry>();
  const keys = new Set(destination.properties.map((property) => property.key));
  for (const properties of notes) {
    for (const [key, value] of properties) {
      if (OWN.has(key)) continue;
      const row = rows.get(key) ?? { from: key, values: [], to: keys.has(key) ? key : undefined };
      const text = shownValue(value);
      if (text && !row.values.includes(text)) row.values.push(text);
      rows.set(key, row);
    }
  }
  // What holds nothing anywhere is not worth a decision, unless it has a place to go.
  return [...rows.values()].filter((row) => row.values.length > 0 || row.to !== undefined);
}

/** Points a property at another one; the property that went there before stays as an extra detail. */
export function carryTo(rows: readonly Carry[], from: string, to: string | null | undefined): Carry[] {
  return rows.map((row) => row.from === from ? { ...row, to } : typeof to === "string" && row.to === to ? { ...row, to: undefined } : row);
}

/** The core's mode for one object: only properties it has are named, and what is not named is kept exactly. */
export function carryMode(rows: readonly Carry[], properties: readonly [string, Json][]): TypeChangeMode {
  const own = new Set(properties.map(([key]) => key));
  return { mode: "map", mapping: Object.fromEntries(rows.filter((row) => row.to !== undefined && own.has(row.from)).map((row) => [row.from, row.to as string | null])) };
}

/** `unlinked` are the files with a link in their properties that could not be written and stays as it was. */
export type TypeChangeResult = { moved: { from: string; to: string }[]; unlinked: string[]; undo: () => Promise<void>; problem?: unknown };

/** Changes the type of objects one by one. A refusal stops there; what was changed can still be undone. */
export async function changeTypes(host: NoteHost, paths: readonly string[], destination: string, modeOf: (path: string) => TypeChangeMode): Promise<TypeChangeResult> {
  const done: string[] = [];
  const moved: { from: string; to: string }[] = [];
  const unlinked: string[] = [];
  let problem: unknown;
  for (const path of paths) {
    try {
      const plan: TypeChangePlan = await host.previewTypeChange!(path, destination, modeOf(path));
      done.push((await host.applyTypeChange!(path, destination, modeOf(path), plan.id)).id);
      moved.push({ from: path, to: plan.to });
      unlinked.push(...(plan.unwritten ?? []).map((link) => link.path));
    } catch (failure) {
      problem = failure;
      break;
    }
  }
  return { moved, unlinked, problem, undo: async () => { while (done.length) { await host.undoTypeChange!(done[done.length - 1]); done.pop(); } } };
}
