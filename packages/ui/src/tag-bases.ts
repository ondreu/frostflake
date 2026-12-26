// The list behind a tag: every note that has it or a tag under it. An
// ordinary base that no file holds until a person saves it, like the lists of
// files in `file-bases.ts`.

/** The tag as it is compared: without the `#` and the spaces around it. */
export const plainTag = (tag: string): string => tag.trim().replace(/^#+/, "").trim();

/** What the list is called when it is saved; a nested tag's `/` cannot be in a file's name. */
export const tagBaseName = (tag: string): string => plainTag(tag).replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim() || "Tag";

/** The views of a tag, in the order of its tabs. */
export const TAG_VIEWS = ["table", "cards", "gallery"] as const;

/** `typed`: the notes are objects, so what each one is has a column. */
export function tagBaseSource(tag: string, typed: boolean): string {
  // A string of the formula language inside a single-quoted YAML one.
  const filter = `file.hasTag(${JSON.stringify(plainTag(tag))})`.replaceAll("'", "''");
  const columns = ["file.name", ...(typed ? ["note.type"] : ["file.folder"]), "file.tags", "file.mtime"];
  const views = TAG_VIEWS.map((type) => `  - type: ${type}\n    name: ${type[0].toUpperCase() + type.slice(1)}\n    order:\n`
    + (type === "table" ? columns : ["file.name", ...(typed ? ["note.type"] : [])]).map((column) => `      - ${column}\n`).join("")
    + "    sort:\n      - property: file.name\n        direction: ASC\n");
  return `filters: '${filter}'\nviews:\n${views.join("")}`;
}

const VIEW_KEY = "pkm-tag-view";

/** Tags open in the view that was last chosen for any of them on this device. */
export function chosenTagView(storage: Pick<Storage, "getItem">): number {
  let chosen: string | null = null;
  try { chosen = storage.getItem(VIEW_KEY); } catch { /* device storage unavailable */ }
  return Math.max(0, (TAG_VIEWS as readonly string[]).indexOf(chosen ?? ""));
}

export function keepTagView(view: number, storage: Pick<Storage, "setItem">) {
  try { if (TAG_VIEWS[view]) storage.setItem(VIEW_KEY, TAG_VIEWS[view]); } catch { /* device storage unavailable */ }
}
