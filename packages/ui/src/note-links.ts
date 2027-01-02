import type { NoteHost } from "./host";
import { namedIn } from "./share-files.ts";
import { pathsThere } from "./vault-paths.ts";

type Host = Pick<NoteHost, "blocks" | "readNote" | "resolveLink" | "listPaths" | "findPaths" | "pathsThere">;

/** Notes read at the same time. */
const AT_ONCE = 6;
/** The name a link can have for a file: its last part, without the ending. */
const nameOf = (target: string) => target.split(/[|#]/)[0].trim().replace(/^.*\//, "").replace(/\.md$/i, "").normalize("NFC").toLowerCase();

/**
 * The links between these notes, each pair once, whichever way it points.
 * It reads these notes alone: a vault of any size costs the same, which the
 * graph of the whole vault does not. Only a link with the name of one of them
 * is looked up, as a lookup goes through all names of the vault.
 */
export async function linksAmong(host: Host, paths: readonly string[]): Promise<{ from: string; to: string }[]> {
  const among = await pathsThere(host, [...paths]);
  const names = new Set([...among].map(nameOf));
  const pairs = new Map<string, { from: string; to: string }>();
  const look = async (from: string) => {
    const note = await host.readNote(from).catch(() => null);
    if (!note) return;
    const targets = new Map<string, boolean>();
    for (const { target, exact } of await namedIn(host, from, note.source)) if (names.has(nameOf(target))) targets.set(target, exact);
    for (const [target, exact] of targets) {
      const to = exact ? target : (await host.resolveLink(from, target).catch(() => null))?.path;
      if (to && to !== from && among.has(to)) pairs.set([from, to].sort().join("\0"), { from, to });
    }
  };
  const waiting = paths.filter((path) => among.has(path));
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let path = waiting.shift(); path; path = waiting.shift()) await look(path); }));
  return [...pairs.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
}
