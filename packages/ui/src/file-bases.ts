// The lists behind Tables, Drawings, Canvases, Artifacts, Views and Files in
// the left panel. Each is an ordinary base that no file holds until a person
// saves a change of it; a base of that name in the vault is opened instead.
import type { FileKind } from "./object-shell-model.ts";

const FILTERS: Record<FileKind, string> = {
  tables: 'file.ext == "csv" || file.ext == "tsv"',
  drawings: 'file.name.endsWith(".excalidraw.md") || file.name.endsWith(".excalidraw")',
  canvases: 'file.ext == "canvas"',
  artifacts: 'file.name.endsWith(".artifact.html")',
  views: 'file.ext == "base"',
  files: 'file.ext != "md" && file.ext != "csv" && file.ext != "tsv" && file.ext != "canvas" && file.ext != "base" && file.ext != "excalidraw" && !file.name.endsWith(".artifact.html")',
};

/** The name of the file it is saved as; the same in every language, so that the vault means the same everywhere. */
export const fileBaseName = (kind: FileKind): string => kind[0].toUpperCase() + kind.slice(1);

/** Cards first: a file has no properties of its own to fill a table. */
export function fileBaseSource(kind: FileKind): string {
  return `filters: '${FILTERS[kind]}'\nviews:\n  - type: cards\n    name: Cards\n    order:\n      - file.name\n    sort:\n      - property: file.name\n        direction: ASC\n`
    + "  - type: table\n    name: Table\n    order:\n      - file.name\n      - file.folder\n      - file.mtime\n    sort:\n      - property: file.name\n        direction: ASC\n";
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
