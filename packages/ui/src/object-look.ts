// How the object list on the left looks: the order a person gave it, and the
// icon and colour of tables, drawings, canvases, artifacts, views and files. A
// type keeps its own look in its template; these have none, so the vault keeps
// it in one small file, the same on every device. Pure: no host, no React.

import type { ObjectType } from "./host";
import { fileKindLabel, fileKindOf, type FileKind, type ObjectRow } from "./object-shell-model.ts";
import { TYPE_COLORS, type TypeColor } from "./type-color.ts";

export const OBJECTS_PATH = ".frostflake/objects.json";

export type Look = { icon?: string; color?: TypeColor; /** The template new files of the kind start from, when it is not the one called after the kind. */ template?: string };
export type Arrangement = { order: string[]; looks: Partial<Record<FileKind, Look>> };
export const PLAIN: Arrangement = { order: [], looks: {} };

export const FILE_KINDS: readonly FileKind[] = ["tables", "drawings", "canvases", "artifacts", "views", "files"];
const COLORS: Record<FileKind, TypeColor> = { tables: "green", drawings: "orange", canvases: "teal", artifacts: "violet", views: "blue", files: "gray" };

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

/** Reads the file; what is not understood is left out. A file that is no JSON throws, so that nothing is saved over it. */
export function readArrangement(text: string | null): Arrangement {
  if (text === null) return PLAIN;
  const stored = record(JSON.parse(text));
  const looks: Arrangement["looks"] = {};
  for (const kind of FILE_KINDS) {
    const { icon, color, template } = record(record(stored.looks)[kind]);
    const look: Look = { ...(typeof icon === "string" ? { icon } : {}), ...((TYPE_COLORS as readonly unknown[]).includes(color) ? { color: color as TypeColor } : {}), ...(typeof template === "string" ? { template } : {}) };
    if (look.icon || look.color || look.template) looks[kind] = look;
  }
  return { order: Array.isArray(stored.order) ? [...new Set(stored.order.filter((id): id is string => typeof id === "string"))] : [], looks };
}

/** The file after a change; what else is in it stays. */
export function arrangementText(before: string | null, next: Arrangement): string {
  const stored = before === null ? {} : record(JSON.parse(before));
  const looks = { ...record(stored.looks) };
  for (const kind of FILE_KINDS) {
    if (next.looks[kind]) looks[kind] = { ...record(looks[kind]), icon: undefined, color: undefined, template: undefined, ...next.looks[kind] };
    else delete looks[kind];
  }
  return `${JSON.stringify({ version: 1, ...stored, order: next.order, looks }, null, 2)}\n`;
}

/** The icon and the colour of a kind of file: the chosen ones, or its own. */
export function kindLook(kind: FileKind, looks: Arrangement["looks"]): { icon: string; color: TypeColor } {
  return { icon: looks[kind]?.icon ?? fileKindLabel(kind).icon, color: looks[kind]?.color ?? COLORS[kind] };
}

/** The look of the file at `path` when it is no note; null for a note and for a file of no kind of its own. */
export function fileLook(path: string, looks: Arrangement["looks"]): { icon: string; color: TypeColor } | null {
  // A template looks like what it makes.
  const kind = fileKindOf(path.replace(/^Templates\//, ""));
  return kind && kind !== "attachment" ? kindLook(kind, looks) : null;
}

export function withLook(now: Arrangement, kind: FileKind, change: { icon?: string; color?: TypeColor | null; template?: string | null }): Arrangement {
  const look: Look = { ...now.looks[kind], ...(change.icon ? { icon: change.icon } : {}), ...(change.color ? { color: change.color } : {}), ...(change.template ? { template: change.template } : {}) };
  if (change.template === null) delete look.template;
  if (change.color === null) delete look.color;
  if (look.icon === fileKindLabel(kind).icon) delete look.icon;
  const { [kind]: _gone, ...rest } = now.looks;
  return { ...now, looks: Object.keys(look).length ? { ...rest, [kind]: look } : rest };
}

/** `items` in the chosen order. One the order does not know stays after the one it follows by default. */
export function inOrder<T>(items: readonly T[], id: (item: T) => string, order: readonly string[]): T[] {
  const known = new Map(items.map((item) => [id(item), item]));
  const next = order.filter((each) => known.has(each)).map((each) => known.get(each) as T);
  items.forEach((item, at) => {
    if (order.includes(id(item))) return;
    next.splice(at ? next.indexOf(items[at - 1]) + 1 : 0, 0, item);
  });
  return next;
}

export const typeId = (name: string) => `type:${name}`;
export const typesInOrder = (types: readonly ObjectType[], order: readonly string[]): ObjectType[] => inOrder(types, (type) => typeId(type.name), order);

/** The order after the row `id` was put where `at` is now. */
export function movedRow(rows: readonly Pick<ObjectRow, "id">[], id: string, at: string): string[] {
  const order = rows.map((row) => row.id);
  const [from, to] = [order.indexOf(id), order.indexOf(at)];
  if (from < 0 || to < 0 || from === to) return order;
  order.splice(to, 0, ...order.splice(from, 1));
  return order;
}

/** A renamed type keeps its place. */
export const renamedRow = (order: readonly string[], from: string, to: string): string[] =>
  order.filter((id) => id !== typeId(to)).map((id) => (id === typeId(from) ? typeId(to) : id));
