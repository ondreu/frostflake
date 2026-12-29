// The hidden note that holds the properties of a file whose own format has no
// place for them: `Plans/.Map.canvas.properties.md` for `Plans/Map.canvas`.
// The same rule as `pkm_core::companion`; `companion.test.ts` holds both to
// one list of names.

const ENDING = ".properties.md";
/** A drawing kept as a note (`.excalidraw.md`) has its own frontmatter. */
const KEPT_BESIDE = /^[^./][^/]*\.(canvas|csv|excalidraw)$/i;

const split = (path: string): [string, string] => {
  const slash = path.lastIndexOf("/") + 1;
  return [path.slice(0, slash), path.slice(slash)];
};

/** Where the properties of the file at `path` are; null for a file that keeps its own, or has none. */
export function companionPath(path: string): string | null {
  const [folder, name] = split(path);
  return KEPT_BESIDE.test(name) ? `${folder}.${name}${ENDING}` : null;
}

/** Whether a file has properties the app can write: a note, or one that has them beside it. */
export const hasProperties = (path: string): boolean => /\.md$/i.test(path) || companionPath(path) !== null;

/** The file whose properties the note at `path` holds. */
export function companionOwner(path: string): string | null {
  const [folder, name] = split(path);
  if (!name.startsWith(".") || !name.endsWith(ENDING)) return null;
  const owner = name.slice(1, -ENDING.length);
  return KEPT_BESIDE.test(owner) ? folder + owner : null;
}
