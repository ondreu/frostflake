// The lists behind Tables, Drawings, Canvases, Artifacts, Views and Files in
// the left panel. Each is an ordinary base that no file holds until a person
// saves a change of it; a base of that name in the vault is opened instead.
import type { FileKind } from "./object-shell-model.ts";

/** A template lies with the templates and is no canvas or table of its own. */
const LISTED = '!file.inFolder("Templates")';
const FILTERS: Record<FileKind, string> = {
  tables: 'file.ext == "csv" || file.ext == "tsv"',
  drawings: 'file.name.endsWith(".excalidraw.md") || file.name.endsWith(".excalidraw")',
  canvases: 'file.ext == "canvas"',
  artifacts: 'file.name.endsWith(".artifact.html")',
  views: 'file.ext == "base"',
  files: 'file.ext != "md" && file.ext != "csv" && file.ext != "tsv" && file.ext != "canvas" && file.ext != "base" && file.ext != "excalidraw" && !file.name.endsWith(".artifact.html")',
};

/** Which files are of the kind, without its templates. */
export const fileFilter = (kind: FileKind): string => `${FILTERS[kind].includes("||") ? `(${FILTERS[kind]})` : FILTERS[kind]} && ${LISTED}`;

/** The name of the file it is saved as; the same in every language, so that the vault means the same everywhere. */
export const fileBaseName = (kind: FileKind): string => kind[0].toUpperCase() + kind.slice(1);

/** The views of a list, in the order of its tabs. Canvases, drawings, pictures and PDFs are known by how they look; tables are a table; any other file has no picture, and no properties to fill a table either. */
export function fileViews(kind: FileKind): ("gallery" | "table" | "cards")[] {
  return kind === "canvases" || kind === "drawings" || kind === "files" ? ["gallery", "table", "cards"] : kind === "tables" ? ["table", "cards"] : ["cards", "table"];
}

export function fileBaseSource(kind: FileKind): string {
  const views = fileViews(kind).map((type) => `  - type: ${type}\n    name: ${type[0].toUpperCase() + type.slice(1)}\n    order:\n      - file.name\n`
    + (type === "table" ? "      - file.folder\n      - file.mtime\n" : "") + "    sort:\n      - property: file.name\n        direction: ASC\n");
  return `filters: '${fileFilter(kind)}'\nviews:\n${views.join("")}`;
}

const viewKey = (kind: FileKind) => `pkm-file-view:${kind}`;

/** Where a list opens: the view a person chose there on this device, else its first. */
export function chosenFileView(kind: FileKind, storage: Pick<Storage, "getItem">): number {
  let chosen: string | null = null;
  try { chosen = storage.getItem(viewKey(kind)); } catch { /* device storage unavailable */ }
  return Math.max(0, fileViews(kind).findIndex((type) => type === chosen));
}

/** Keeps the view a person chose in a list, by what it is and not by its place. */
export function keepFileView(kind: FileKind, view: number, storage: Pick<Storage, "setItem">) {
  const type = fileViews(kind)[view];
  try { if (type) storage.setItem(viewKey(kind), type); } catch { /* device storage unavailable */ }
}

/** The base a person saved for this kind, if there is one that no type uses. */
export function savedFileBase(kind: FileKind, paths: readonly string[], ofTypes: readonly string[]): string | undefined {
  return paths.find((path) => path.split("/").pop() === `${fileBaseName(kind)}.base` && !/(^|\/)\.|^Templates\//.test(path) && !ofTypes.includes(path));
}

/** Which kind a saved base lists, by its name. */
export function fileKindOfBase(path: string | null, ofTypes: readonly string[]): FileKind | null {
  if (!path || ofTypes.includes(path)) return null;
  return (Object.keys(FILTERS) as FileKind[]).find((kind) => savedFileBase(kind, [path], [])) ?? null;
}
