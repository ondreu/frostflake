// Pure decisions behind the conventional Explorer: selection, naming and
// where a drag lands. No React, no host calls — the tests pin these rules.

export type ExplorerSelection = { kind: "folder" | "note"; path: string } | null;
export type ExplorerRow = { path: string; kind: "folder" | "note" };
export type PlannedPath = { path: string } | { error: string };
export type PlannedTitle = { title: string } | { error: string };

export function parentFolder(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

export function targetFolder(selection: ExplorerSelection, current?: string): string {
  void selection; void current;
  return "";
}

export function nextSelection(rows: ExplorerRow[], selection: ExplorerSelection, key: string):
  { selection: ExplorerSelection; toggle?: string } {
  void rows; void selection; void key;
  return { selection: null };
}

export function movePath(from: string, folder: string, taken: readonly string[]): PlannedPath {
  void from; void folder; void taken;
  return { error: "moving is not planned" };
}

export function renameTitle(value: string, path: string): PlannedTitle {
  void value; void path;
  return { error: "renaming is not planned" };
}
