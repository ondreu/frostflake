// Creating a saved base: a unique placeholder name, then the host's own
// revision-checked write of the core's automatic-view source. The UI only
// decides where it goes; the core decides what a valid `.base` file is.

import type { NoteHost } from "./host";

export type NewBaseReceipt = { path: string; revision: string };

/** The Explorer listens for this to put a just-created base's name in rename mode. */
export const NEW_BASE_CREATED = "pkm-new-base-created";

/** The core folds case and Unicode form when it refuses an equivalent name. */
function nameKey(name: string): string {
  return name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** "New base" in `folder`, numbered until no file in the vault has that name. */
export function newBasePath(folder: string, taken: readonly string[]): string {
  const clean = folder.replace(/\/+$/, "");
  const at = (name: string) => {
    const file = `${name}.base`;
    return clean ? `${clean}/${file}` : file;
  };
  const used = new Set(taken.map((path) => nameKey(path.slice(path.lastIndexOf("/") + 1))));
  let name = "New base";
  for (let number = 2; used.has(nameKey(`${name}.base`)); number += 1) {
    name = `New base ${number}`;
  }
  return at(name);
}

/** A saved base opens in its own folder; the automatic base starts at the root. */
export function newBaseFolder(base: string | null): string {
  if (!base) return "";
  const slash = base.lastIndexOf("/");
  return slash < 0 ? "" : base.slice(0, slash);
}

/** Writes an empty base through `createBaseFile` (view 0: all notes, no filters). */
export async function createNewBase(host: NoteHost, folder: string): Promise<NewBaseReceipt> {
  if (!host.createBaseFile) throw new Error("This host cannot create base files.");
  let taken: string[] = [];
  try { taken = await host.listPaths(); } catch { /* plan with what we know */ }
  return host.createBaseFile({ path: newBasePath(folder, taken), view: 0 });
}

export function announceNewBase(folder: string, path: string): void {
  window.dispatchEvent(new CustomEvent(NEW_BASE_CREATED, { detail: { folder, path } }));
}
