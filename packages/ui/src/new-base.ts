// Creating a saved base: a free name, which notes it covers, and the columns
// those notes use. The UI decides what goes in; the core writes the text and
// decides what a valid `.base` file is.

import { fileColumn, isChoice } from "./base-model.ts";
import { composeBase } from "./base-write.ts";
import type { BaseFilter, BaseResult, NoteHost } from "./host";
import { pathsOf } from "./vault-paths.ts";

export type NewBaseReceipt = { path: string; revision: string };

/** The core folds case and Unicode form when it refuses an equivalent name. */
function nameKey(name: string): string {
  return name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** "New base" (or `wanted`) in `folder`, numbered until no file in the vault has that name. */
export function newBasePath(folder: string, taken: readonly string[], wanted = "New base"): string {
  const clean = folder.replace(/\/+$/, "");
  const at = (name: string) => {
    const file = `${name}.base`;
    return clean ? `${clean}/${file}` : file;
  };
  const used = new Set(taken.map((path) => nameKey(path.slice(path.lastIndexOf("/") + 1))));
  let name = wanted;
  for (let number = 2; used.has(nameKey(`${name}.base`)); number += 1) {
    name = `${wanted} ${number}`;
  }
  return at(name);
}

/** The files a new base may not be named like. */
export const baseNames = (host: NoteHost): Promise<string[]> => pathsOf(host, { endings: [".base"] });

/** A saved base opens in its own folder; the automatic base starts at the root. */
export function newBaseFolder(base: string | null): string {
  if (!base) return "";
  const slash = base.lastIndexOf("/");
  return slash < 0 ? "" : base.slice(0, slash);
}

/** Which notes a new base covers. */
export type BaseCovers = { by: "all" | "folder" | "type" | "tag"; value: string };

function coversFilter(covers: BaseCovers): BaseFilter {
  const notes = 'file.ext == "md"';
  const value = JSON.stringify(covers.value);
  switch (covers.by) {
    case "folder": return { and: [notes, `file.inFolder(${value})`] };
    case "type": return { and: [notes, `type == ${value}`] };
    case "tag": return { and: [notes, `file.hasTag(${value})`] };
    default: return { and: [notes] };
  }
}

/** The name, then the properties most of the notes fill in: what one would pick by hand. */
export function defaultColumns(properties: BaseResult["properties"], total: number, covers: BaseCovers): string[] {
  const skip = new Set(["note.aliases", "note.cssclasses", "note.cssclass", "note.id", "note.uid", "note.title", "note.position", ...(covers.by === "type" ? ["note.type"] : [])]);
  const used = properties.filter((property) => !skip.has(property.id) && property.count >= Math.max(1, total * 0.2));
  // Answers and dates say more at a glance than long text.
  const weight = (property: BaseResult["properties"][number]) => isChoice(property) ? 0 : property.kind === "date" || property.kind === "datetime" ? 1 : property.kind === "text" ? 3 : 2;
  const picked = [...used].sort((a, b) => b.count - a.count).slice(0, 6).sort((a, b) => weight(a) - weight(b));
  return ["file.name", ...(picked.length ? picked.map((property) => fileColumn(property.id)) : ["file.mtime"])];
}

/** The text of a new base over the notes it covers. */
export async function newBaseSource(host: NoteHost, covers: BaseCovers): Promise<string> {
  const baseFilters = coversFilter(covers);
  const first = await composeBase(host, { kind: "table", name: "Table", baseFilters, order: ["file.name"] });
  const { properties, total } = await host.askBase(null, { properties: true }, { source: first });
  return composeBase(host, { kind: "table", name: "Table", baseFilters, order: defaultColumns(properties, total, covers) });
}

/** Writes a new base over all notes, or the notes of its folder, under a free name. */
export async function createNewBase(host: NoteHost, folder: string): Promise<NewBaseReceipt> {
  if (!host.createBaseFile) throw new Error("This host cannot create base files.");
  let taken: string[] = [];
  try { taken = await baseNames(host); } catch { /* plan with what we know */ }
  const path = newBasePath(folder, taken);
  if (!host.planBaseViewEdit) return host.createBaseFile({ path, view: 0 });
  return host.createBaseFile({ path, source: await newBaseSource(host, folder ? { by: "folder", value: folder } : { by: "all", value: "" }) });
}
