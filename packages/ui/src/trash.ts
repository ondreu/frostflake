// The pure trash planners, shared by every host: where a deleted file
// goes (`.trash/<its path>`, numbered on repeats), where a trashed
// file comes back from, and the sidecar names. Mirrors
// `pkm_core::trash` exactly (the Rust tests pin it); this copy keeps
// the web hosts off a new WASM export. Paths compare case-folded.

export const TRASH_FOLDER = ".trash";
export const TRASH_META_FOLDER = ".trash-meta";

function fold(path: string): string {
  return path.toLowerCase();
}

function splitExtension(path: string): [string, string] {
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  if (dot > slash) return [path.slice(0, dot), path.slice(dot)];
  return [path, ""];
}

/** `beside`: a second file that goes along, whose place has to be free too. */
export function trashPathFor(path: string, taken: string[], beside: (path: string) => string | null = () => null): string {
  const base = `${TRASH_FOLDER}/${path}`;
  const folded = new Set(taken.map(fold));
  const free = (candidate: string) => !folded.has(fold(candidate)) && !folded.has(fold(beside(candidate) ?? candidate));
  if (free(base)) return base;
  const [stem, ext] = splitExtension(path);
  for (let n = 2; ; n++) {
    const candidate = `${TRASH_FOLDER}/${stem} (${n})${ext}`;
    if (free(candidate)) return candidate;
  }
}

export function stripTrashPrefix(path: string): string | null {
  const slash = path.indexOf("/");
  if (slash < 0) return null;
  if (fold(path.slice(0, slash)) !== TRASH_FOLDER) return null;
  const rest = path.slice(slash + 1);
  // `.trash/../Note.md` names a file outside the trash.
  return rest.split("/").some((part) => part === "" || part === "." || part === "..") ? null : rest;
}

export function isTrashPath(path: string): boolean {
  return stripTrashPrefix(path) !== null;
}

function unstripCounter(path: string): string {
  const [stem, ext] = splitExtension(path);
  if (!stem.endsWith(")")) return path;
  const open = stem.lastIndexOf(" (");
  if (open < 0) return path;
  const digits = stem.slice(open + 2, -1);
  if (!digits || ![...digits].every((c) => c >= "0" && c <= "9")) return path;
  const n = Number(digits);
  if (!Number.isInteger(n) || n < 2) return path;
  return stem.slice(0, open) + ext;
}

export function originalPathFor(trashPath: string): string | null {
  const rest = stripTrashPrefix(trashPath);
  if (!rest) return null;
  return unstripCounter(rest);
}

export function restoreTargetFor(original: string, taken: string[]): string {
  const folded = new Set(taken.map(fold));
  if (!folded.has(fold(original))) return original;
  const [stem, ext] = splitExtension(original);
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!folded.has(fold(candidate))) return candidate;
  }
}

export function trashMetaPath(trashPath: string): string | null {
  const rest = stripTrashPrefix(trashPath);
  if (!rest) return null;
  return `${TRASH_META_FOLDER}/${rest}.json`;
}

export type TrashMeta = { original_path: string; deleted_at_ms: number };

export function parseTrashMeta(text: string): TrashMeta | null {
  try {
    const value = JSON.parse(text) as Partial<TrashMeta>;
    if (typeof value.original_path !== "string" || !value.original_path) return null;
    if (value.original_path.split("/").some((part) => part.startsWith("."))) return null;
    const at = typeof value.deleted_at_ms === "number" ? value.deleted_at_ms : 0;
    return { original_path: value.original_path, deleted_at_ms: at };
  } catch {
    return null;
  }
}

export function trashMetaText(meta: TrashMeta): string {
  return JSON.stringify(meta);
}

/** Which obsidian trash behaviour a vault declares, if any. */
export function obsidianTrashOption(appJson: string | null): "local" | "system" | "undeclared" {
  if (!appJson) return "undeclared";
  try {
    const value = JSON.parse(appJson) as { trashOption?: unknown };
    if (value.trashOption === "local") return "local";
    if (value.trashOption === "system") return "system";
    return "undeclared";
  } catch {
    return "undeclared";
  }
}

/** One trashed file, as the hosts report it (before sidecar resolution). */
export type RawTrashEntry = {
  trashPath: string;
  name: string;
  deletedAtMs: number;
};

export function rawTrashEntries(
  paths: string[],
  modified: Map<string, number | null>,
): RawTrashEntry[] {
  const out: RawTrashEntry[] = [];
  for (const path of paths) {
    if (!isTrashPath(path)) continue;
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (name.startsWith(".")) continue;
    out.push({ trashPath: path, name, deletedAtMs: modified.get(path) ?? 0 });
  }
  out.sort((a, b) => b.deletedAtMs - a.deletedAtMs || (a.trashPath < b.trashPath ? -1 : 1));
  return out;
}
