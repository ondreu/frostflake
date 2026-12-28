/** What a link without words of its own shows: the name of the note, not the folders it is in. */
export const linkName = (target: string): string => target.replace(/^[^#|]*\/(?=[^/#|])/, "");

const leafOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
const same = (path: string): string => leafOf(path).normalize("NFC").toLowerCase();

/** The names more than one of these files has. */
export function sharedNames(paths: readonly string[]): ReadonlySet<string> {
  const seen = new Set<string>(), shared = new Set<string>();
  for (const path of new Set(paths)) { const name = same(path); (seen.has(name) ? shared : seen).add(name); }
  return shared;
}
export const isShared = (path: string, shared: ReadonlySet<string>): boolean => shared.has(same(path));

/**
 * What stands between the brackets of a link to `path`: its name alone, and
 * the folder too only when another of `paths` has that name. The text of a
 * note never shows the folder. Without `paths` nobody could say: the folder it is.
 */
export function linkTarget(path: string, paths: readonly string[] | null): string {
  if (paths && !isShared(path, sharedNames([path, ...paths]))) return leafOf(path);
  // A name alone means the note beside the one it is written in, first; the slash says the top of the vault.
  return path.includes("/") ? path.replace(/\.md$/i, "") : `/${leafOf(path)}`;
}
