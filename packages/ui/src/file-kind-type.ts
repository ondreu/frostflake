// The properties of a kind of file (tables, drawings, canvases), worked with
// exactly like those of a type of object: the same rows, the same window, the
// same checked change with one Undo. A type keeps what its properties are in
// its template; a canvas has no such place, so objects.json keeps it. The
// values are beside each file, and a template's are what a new file starts
// with. No React: node --test covers it.
import { FILE_DATES } from "./file-dates.ts";
import { isBlank } from "./base-model.ts";
import { rowsOf, someRows } from "./base-rows.ts";
import { readProperties, type UndoStep, undoWrite, writeProperty } from "./base-write.ts";
import { hasProperties } from "./companion.ts";
import { withDrawingSaved } from "./drawing-model.ts";
import { fileFilter } from "./file-bases.ts";
import type { Json, NoteHost, ObjectProperty, ObjectType, PropertyEdit, SchemaChange, SchemaChangePlan, Snapshot } from "./host";
import type { Arrangement } from "./object-look.ts";
import { kindLook, withLook } from "./object-look.ts";
import { fileKindLabel } from "./object-shell-model.ts";
import { ownTemplate, templateName, type TemplatedKind } from "./file-templates.ts";
import { t } from "./i18n.ts";

export type KindType = ObjectType & { files: TemplatedKind };
export const isKindType = (type: ObjectType): type is KindType => "files" in type;

/** The kind as a type of object: what its settings, its files' properties and its list work with. */
export function kindType(kind: TemplatedKind, arrangement: Arrangement, templates: readonly string[] = [], extra: readonly ObjectProperty[] = []): KindType {
  const look = kindLook(kind, arrangement.looks);
  const own = arrangement.looks[kind]?.properties ?? [];
  return {
    files: kind, name: templateName(kind), plural: fileKindLabel(kind, t).label, icon: look.icon, color: look.color, folder: "", file_name: "{{title}}",
    template: templates[0] ?? ownTemplate(kind), templates: templates.slice(1), base: "", view: { kind: "table", columns: [], sort: [] },
    properties: [...own, ...extra.filter((property) => !own.some(({ key }) => key === property.key))],
  };
}

const HIDDEN = /^(type|frostflake|excalidraw-.*|cover|picture|tags|aliases)$/;
/** What a template written before kinds had properties of their own holds, as properties. */
export function propertiesOfTemplate(found: readonly (readonly [string, Json])[], registered: Record<string, string>): ObjectProperty[] {
  return found.filter(([key]) => !HIDDEN.test(key) && !FILE_DATES.some((date) => date.key === key)).map(([key, value]) => {
    const word = registered[key];
    const kind: ObjectProperty["kind"] = word === "number" || word === "checkbox" ? word : word === "date" || word === "datetime" ? "date"
      : word === "multitext" || Array.isArray(value) ? "list" : typeof value === "number" ? "number" : typeof value === "boolean" ? "checkbox"
        : typeof value === "string" && /^(\d{4}-\d{2}-\d{2}|\{\{(date|datetime)\b)/.test(value) ? "date" : "text";
    return { key, kind, ...(isBlank(value) ? {} : { default: value }) };
  });
}

/** The properties after the change; throws the same words a type refuses with. */
export function changedProperties(properties: readonly ObjectProperty[], change: SchemaChange): ObjectProperty[] {
  const fail = (code: string) => { throw { kind: "failed", code, message: code }; };
  if (change.action === "rename_type" || change.action === "remove_type") return fail("unsupported");
  const at = properties.findIndex(({ key }) => key === change.key);
  if (change.action === "add") {
    if (at >= 0 || FILE_DATES.some(({ key }) => key === change.key)) fail("property_exists");
    return [...properties, described(change)];
  }
  if (at < 0) fail("unknown_property");
  const next = [...properties];
  switch (change.action) {
    case "remove": next.splice(at, 1); break;
    case "rename":
      if (properties.some(({ key }) => key === change.to)) fail("property_exists");
      next[at] = { ...next[at], key: change.to };
      break;
    case "define": {
      const kept = "preset" in change ? undefined : next[at].default;
      next[at] = { ...described(change), ...(kept === undefined ? {} : { default: kept }) };
      break;
    }
    case "rename_choice": {
      const swap = (item: string) => item === change.from ? change.to : change.swap && item === change.to ? change.from : item;
      const { choices = [], default: start } = next[at];
      next[at] = { ...next[at], choices: [...new Set(choices.map(swap))], ...(typeof start === "string" ? { default: swap(start) } : {}) };
      break;
    }
    case "move": {
      const [moved] = next.splice(at, 1);
      const before = change.before === undefined ? next.length : next.findIndex(({ key }) => key === change.before);
      next.splice(before < 0 ? next.length : before, 0, moved);
    }
  }
  return next;
}
function described(change: Extract<SchemaChange, { action: "add" | "define" }>): ObjectProperty {
  const { key, kind, target, many, choices, stars, preset } = change;
  return { key, kind, ...(target ? { target } : {}), ...(many ? { many } : {}), ...(choices ? { choices } : {}), ...(stars ? { stars } : {}),
    ...(isBlank(preset as Json) ? {} : { default: preset as Json }) };
}

/** What the change writes beside one file that has `values`; null leaves the file alone. */
export function fileEdit(change: SchemaChange, values: Record<string, Json>, template: boolean): PropertyEdit | null {
  switch (change.action) {
    case "remove": return change.key in values ? { remove: [change.key] } : null;
    case "rename":
      // A file that has something under the new name already keeps both.
      return !(change.key in values) || !isBlank(values[change.to]) ? null : { set: { [change.to]: values[change.key] }, remove: [change.key] };
    case "rename_choice": {
      const now = values[change.key];
      const to = now === change.from ? change.to : change.swap && now === change.to ? change.from : null;
      return to === null ? null : { set: { [change.key]: to } };
    }
    case "add": case "define": {
      if (!template || !("preset" in change) && change.action === "define") return null;
      const preset = (change as { preset?: Json }).preset;
      return isBlank(preset) ? (change.key in values ? { set: { [change.key]: "" } } : null) : { set: { [change.key]: preset! } };
    }
    default: return null;
  }
}

/** All rows; the largest number the core in a browser can count to. */
const EVERY = 0xffffffff;

/** The values of every file of the kind that has `key`, and of its templates. */
async function holders(host: NoteHost, type: KindType, key: string): Promise<{ path: string; values: Record<string, Json>; template: boolean }[]> {
  const column = `note.${key}`;
  const source = `filters: ${JSON.stringify(fileFilter(type.files))}\nviews:\n  - type: table\n    name: All\n    order:\n      - file.name\n      - ${JSON.stringify(column)}\n`;
  const rows = rowsOf(await someRows(host, null, EVERY, {}, { source })).filter((row) => hasProperties(row.path) && !isBlank(row.cells[1]));
  const paths = [...rows.map((row) => ({ path: row.path, template: false })), ...[type.template, ...(type.templates ?? [])].map((path) => ({ path, template: true }))];
  const found = [];
  for (const { path, template } of paths) {
    const text = await readProperties(host, path).catch(() => null);
    if (text !== null) found.push({ path, template, values: Object.fromEntries((await host.properties(text)).properties ?? []) as Record<string, Json> });
  }
  return found;
}

/** Changes made here that can still be taken back, by their number. */
const done = new Map<string, () => Promise<void>>();
let count = 0;

/**
 * The host with the changes of a type's properties working for this kind too.
 * `arrange` keeps what the properties are; `makeTemplate` is asked for one
 * when a new file is to start with something and there is none yet.
 */
export function kindHost(host: NoteHost, type: KindType, arrange: ((change: (now: Arrangement) => Arrangement) => void) | undefined, makeTemplate: () => Promise<string>): NoteHost {
  if (!arrange) return host;
  const keep = (properties: ObjectProperty[] | undefined) => arrange((now) => withLook(now, type.files, { properties: properties ?? null }));
  const plan = async (change: SchemaChange) => "key" in change && change.action !== "move"
    ? (await holders(host, type, change.key)).flatMap((file) => { const edit = fileEdit(change, file.values, file.template); return edit ? [{ ...file, edit, former: file.values[change.key] }] : []; }) : [];
  // The methods of the host stay its own.
  return Object.assign(Object.create(host) as NoteHost, {
    async previewSchemaChange(_name: string, change: SchemaChange): Promise<SchemaChangePlan> {
      changedProperties(type.properties, change);
      return { id: "", base_revision: null, registry_revision: null, files: (await plan(change)).map(({ path, former }) =>
        ({ path, expected_revision: "", splice: { start_byte: 0, end_byte: 0, replacement: "" }, former_value: former })) };
    },
    async applySchemaChange(_name: string, change: SchemaChange) {
      const before = type.properties;
      const next = changedProperties(before, change);
      const starts = (change.action === "add" || change.action === "define") && !isBlank(change.preset as Json);
      if (starts && await host.readNote(type.template).then(() => false, () => true)) await makeTemplate();
      const steps: UndoStep[] = [];
      const one = async (path: string, work: () => Promise<unknown>) => {
        if (/\.md$/i.test(path)) await withDrawingSaved(path, async (): Promise<Snapshot> => { await work(); return host.readNote(path); });
        else await work();
      };
      const back = async () => {
        let whole = true;
        for (const step of steps.splice(0).reverse()) await one(step.path, async () => { whole = await undoWrite(host, step) && whole; });
        if (!whole) throw { kind: "failed", code: "undone_in_part" };
      };
      try {
        for (const { path, edit } of await plan(change)) await one(path, async () => { const step = await writeProperty(host, path, edit); if (step) steps.push(step); });
      } catch (problem) { await back().catch(() => {}); throw problem; }
      // The next change of the same save starts from this one.
      type.properties = next;
      keep(next);
      const id = `kind-${count += 1}`;
      done.set(id, async () => { type.properties = before; keep(before.length ? before : undefined); await back(); });
      return { id, files: [] };
    },
    async undoSchemaChange(id: string) {
      const undo = done.get(id);
      if (!undo) return host.undoSchemaChange!(id);
      done.delete(id);
      await undo();
      return { id, files: [] };
    },
  }) as NoteHost;
}
