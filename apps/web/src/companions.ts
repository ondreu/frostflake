// How the hidden note with a file's properties stays with the file when the
// browser moves it by name. The same order as the desktop core: a copy of the
// properties goes first, then the file, then the old copy. Wherever a closed
// tab leaves the file, its properties are beside it.

import { companionOwner, companionPath } from "../../../packages/ui/src/companion.ts";
import { trashPathFor } from "../../../packages/ui/src/trash.ts";
import { type NoteStore, sha256 } from "./storage.ts";

type Files = Pick<NoteStore, "list" | "readBytes" | "writeIf" | "removeIf" | "renameIf">;

export const sameBytes = (a: Uint8Array | null, b: Uint8Array | null) =>
  !!a && !!b && a.length === b.length && a.every((byte, at) => byte === b[at]);

/** Where properties go that are in the way of a file that comes: into the Trash, as a note that is listed there. */
export const asidePath = (companion: string, taken: string[]) => trashPathFor(`${companionOwner(companion)}.properties.md`, taken);

const folded = (path: string) => path.normalize("NFC").toLowerCase();

/** Two paths that differ in case or Unicode form alone and are not two files on this disk. */
const isOneFile = (a: string, b: string, paths: string[]) =>
  a !== b && folded(a) === folded(b) && !(paths.includes(a) && paths.includes(b));

/** Removes `copy` only while `kept` holds the same bytes. */
async function removeCopy(store: Files, copy: string, kept: string) {
  const bytes = await store.readBytes(copy);
  if (bytes && sameBytes(bytes, await store.readBytes(kept))) await store.removeIf(copy, await sha256(bytes));
}

/**
 * Moves the file at `from` to `to` with `move`, and its properties with it.
 * What fails after the file moved is left where it is: a second copy that
 * nothing uses, which the next move clears.
 */
export async function withCompanion<T>(store: Files, from: string, to: string, move: () => Promise<T>): Promise<T> {
  const old = companionPath(from), next = companionPath(to);
  if (!old || !next) return move();
  const bytes = await store.readBytes(old);
  const there = await store.readBytes(next);
  const paths = there ? await store.list() : [];
  const renamed = !!there && isOneFile(old, next, paths);
  if (there && !renamed && !sameBytes(there, bytes)) await store.renameIf(next, asidePath(next, paths), await sha256(there));
  if (bytes && !renamed && !sameBytes(there, bytes)) await store.writeIf(next, bytes, null);
  let done: T;
  try {
    done = await move();
  } catch (error) {
    if (bytes && !renamed && await store.readBytes(from).catch(() => null)) await removeCopy(store, next, old).catch(() => undefined);
    throw error;
  }
  try {
    if (renamed && bytes) await store.renameIf(old, next, await sha256(bytes));
    else await removeCopy(store, old, next);
  } catch { /* the properties are where the file is */ }
  return done;
}

/**
 * Before the user makes a new file at `path`: properties an earlier file left
 * there are not its own, so they go to the Trash. Never for a file that sync
 * writes, whose properties may arrive first.
 */
export async function clearLeftover(store: Files, path: string): Promise<void> {
  const companion = companionPath(path);
  const left = companion && await store.readBytes(companion);
  // A file that is there keeps its properties; making it is refused.
  if (!companion || !left || await store.readBytes(path)) return;
  await store.renameIf(companion, asidePath(companion, await store.list()), await sha256(left));
}

/** Deletes the properties of a trashed file for good, once the file is gone: a closed tab never leaves a file that comes back without them. */
export async function removeCompanion(store: Files, path: string): Promise<void> {
  const companion = companionPath(path);
  const bytes = companion && await store.readBytes(companion);
  if (companion && bytes) await store.removeIf(companion, await sha256(bytes));
}
