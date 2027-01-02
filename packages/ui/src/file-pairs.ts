// A file of an object notebook and its File object are one thing to a person:
// what happens to one happens to the other. The object goes to the trash with
// its file and comes back with it, and a file that came without an object (by
// sync, from another program, from before there were objects) gets one.
//
// Everything here ends in the trash, never further, and a file another object
// also shows stays where it is.
import { rowsOf, someRows } from "./base-rows.ts";
import { fileFilter } from "./file-bases.ts";
import { movesAsNote } from "./context-menu-model.ts";
import type { FolderPlan, NoteHost } from "./host";

/** The file a File object is about, from its text; null for any other note. */
export function fileOfObject(source: string): string | null {
  const block = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source)?.[1];
  if (!block || !/^type:[ \t]*(["']?)File\1[ \t]*$/m.test(block)) return null;
  return /^file:[ \t]*(["']?)\[\[([^\]|#\r\n]+)\]\]\1[ \t]*$/m.exec(block)?.[2] ?? null;
}
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const isThere = (host: NoteHost, path: string) => host.fileInfo!(path).then(() => true, () => false);
const isPlain = (path: string) => !movesAsNote(path) && !/\.(tsv|artifact\.html)$/i.test(path);


/** The host where a File object and its file go to the trash, and come back, together. */
export function pairedHost(host: NoteHost): NoteHost {
  const { findFileWrapper, deleteNote, planFolder, deleteFolder, undoFolder, restoreFromTrash, listTrash } = host;
  if (!findFileWrapper || !deleteNote || !planFolder || !deleteFolder || !restoreFromTrash || !listTrash || !host.fileInfo) return host;
  /** Objects that went with their file, by the number of its deletion. */
  const went = new Map<string, string>();
  const sourceOf = (path: string) => /\.md$/i.test(path) ? host.readNote(path).then((note) => note.source, () => null) : Promise.resolve(null);
  const fileAt = async (path: string) => { const source = await sourceOf(path); return source === null ? null : fileOfObject(source); };
  const otherObject = (file: string) => findFileWrapper.call(host, file).catch(() => null);
  /** The file of an object that has just gone. */
  const takeFile = async (file: string) => {
    if (!isPlain(file) || !await isThere(host, file) || await otherObject(file)) return;
    const plan = await planFolder.call(host, { kind: "delete", path: file });
    if (!plan.problems.length && !plan.collisions.length) await deleteFolder.call(host, plan);
  };
  const newest = async (fits: (original: string) => boolean) =>
    (await listTrash.call(host)).filter((entry) => fits(entry.originalPath)).sort((a, b) => b.deletedAtMs - a.deletedAtMs)[0]?.trashPath;
  /** What belongs to a file or an object that has just come back. */
  const bringBack = async (path: string) => {
    const file = await fileAt(path);
    if (file) {
      if (await isThere(host, file)) return;
      const waits = await newest((original) => original === file);
      if (waits) await restoreFromTrash.call(host, waits);
    } else if (isPlain(path) && !(await otherObject(path))) {
      const name = `${baseName(path)}.md`;
      const waits = await newest((original) => baseName(original) === name);
      if (!waits) return;
      const back = await restoreFromTrash.call(host, waits);
      // Another file of this name had it: it goes where it was.
      const now = back.path && await host.readNote(back.path).catch(() => null);
      if (now && fileOfObject(now.source) !== path) await deleteNote.call(host, { path: back.path, expectedRevision: now.revision });
    }
  };
  /** The deletion itself is done: what follows it may fail without undoing that. */
  const after = async (work: Promise<unknown>) => { await work.catch((problem: unknown) => console.warn("The other half of a file stayed.", problem)); };

  const paired: Partial<NoteHost> = {
    async deleteNote(request) {
      const file = await fileAt(request.path);
      const broken = file && host.planDelete ? await host.planDelete(file).catch(() => []) : [];
      const gone = await deleteNote.call(host, request);
      if (!file) return gone;
      await after(takeFile(file));
      // A link from the object itself went with it.
      return { ...gone, brokenLinks: [...gone.brokenLinks, ...broken.filter((link) => !("path" in link) || link.path !== request.path)] };
    },
    async deleteFolder(plan: FolderPlan) {
      const file = plan.action.kind === "delete" && plan.entries.length === 1 && plan.entries[0].path === plan.from && isPlain(plan.from) ? plan.from : null;
      const object = file && await otherObject(file);
      const receipt = await deleteFolder.call(host, plan);
      if (object) await after(host.readNote(object).then(async ({ revision }) => {
        const { trashPath } = await deleteNote.call(host, { path: object, expectedRevision: revision });
        if (trashPath) went.set(receipt.id, trashPath);
      }));
      return receipt;
    },
    async restoreFromTrash(trashPath) {
      const back = await restoreFromTrash.call(host, trashPath);
      if (back.path) await after(bringBack(back.path));
      return back;
    },
  };
  if (undoFolder) paired.undoFolder = async (id) => {
    const back = await undoFolder.call(host, id);
    const object = went.get(id);
    went.delete(id);
    if (object) await after(restoreFromTrash.call(host, object));
    return back;
  };
  if (host.trashMany) paired.trashMany = async (paths) => {
    const files = new Map<string, string>();
    for (const path of paths) { const file = await fileAt(path); if (file) files.set(path, file); }
    const answers = await host.trashMany!(paths);
    for (const [at, path] of paths.entries()) if (files.has(path) && "done" in answers[at]) await after(takeFile(files.get(path)!));
    return answers;
  };
  if (host.restoreMany) paired.restoreMany = async (trashPaths) => {
    const entries = new Map((await listTrash.call(host)).map((entry) => [entry.trashPath, entry.originalPath]));
    const answers = await host.restoreMany!(trashPaths);
    for (const [at, path] of trashPaths.entries()) {
      const original = entries.get(path);
      if (original && "done" in answers[at]) await after(bringBack(original));
    }
    return answers;
  };
  // Some of what a host offers depends on the device and is asked anew each time.
  return Object.defineProperties(Object.defineProperties({}, Object.getOwnPropertyDescriptors(host)), Object.getOwnPropertyDescriptors(paired)) as NoteHost;
}

const MANY = 0xffffffff;
const rows = async (host: NoteHost, filter: string, column: string) => rowsOf(await someRows(host, null, MANY, {}, {
  source: `filters: ${JSON.stringify(filter)}\nviews:\n  - type: table\n    name: All\n    order:\n      - file.name\n      - ${JSON.stringify(column)}\n`,
}));

/** The files without an object. A name a link cannot hold has none, and stays as it is. */
export async function filesAlone(host: NoteHost): Promise<string[]> {
  const files = (await rows(host, fileFilter("files"), "file.ext")).map(({ path }) => path)
    .filter((path) => isPlain(path) && !/[[\]|#\\\r\n]/.test(path) && !path.split("/").some((part) => part.startsWith(".")));
  if (!files.length) return [];
  const shown = new Set((await rows(host, 'type == "File"', "note.file")).flatMap(({ cells }) => /^\[\[([^\]|#]+)/.exec(String(cells[1] ?? ""))?.[1] ?? []));
  return files.filter((path) => !shown.has(path));
}

/** Gives files an object; returns how many got one. */
export async function giveObjects(host: NoteHost, files: readonly string[]): Promise<number> {
  let made = 0;
  for (const path of files) {
    // It may have gone, or got one, since the files were looked through.
    if (!await isThere(host, path)) continue;
    if (await host.giveFileObject!(path)) made += 1;
  }
  return made;
}

/** A file is given an object only when it was alone this long: one that arrives by sync may be a moment ahead of its own. */
export const ALONE = 2 * 60_000;

/** Looks through the vault again and again while it is open. `made` says that there are new objects; call what it returns to stop. */
export function keepPaired(host: NoteHost, made: () => void, first = 20_000, again = 15 * 60_000): () => void {
  let waiting = new Set<string>();
  let timer = setTimeout(look, first);
  let stopped = false;
  async function look() {
    let next = again;
    try {
      const alone = await filesAlone(host);
      const due = alone.filter((path) => waiting.has(path));
      waiting = new Set(alone);
      if (stopped) return;
      if (due.length && await giveObjects(host, due)) made();
      if (alone.length > due.length) next = ALONE;
    } catch { /* The vault was busy or is gone; the next look tries again. */ }
    if (!stopped) timer = setTimeout(look, next);
  }
  return () => { stopped = true; clearTimeout(timer); };
}
