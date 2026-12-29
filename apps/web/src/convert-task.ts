// Turning a task line into a note writes two files: the new note, and a link
// where the line was. Both or neither, also when the tab dies in between.

import type { ConvertedTask } from "../../../packages/ui/src/host.ts";
import type { Core } from "./core.ts";
import type { FolderSession } from "./folder-storage.ts";
import type { NoteStore } from "./storage.ts";

/** What the core planned for the note as it is now. */
export type ConversionPlan = {
  path: string; source: string;
  /** The note's change, sorted: the link, and the note's own `updated` before it. */
  patches: Parameters<Core["applyPatches"]>[2];
};
export type Conversion = {
  id: string;
  /** The note with the task, the revision it was read at, and the range the task and its text take there. */
  path: string; revision: string; start: number; end: number;
  /** Plans against the note's bytes and the files as they are under the lock; throws when the name is taken. */
  plan(source: string, vault: LockedFiles): Promise<ConversionPlan>;
};
type Bytes = Pick<Core, "revision">;
export type LockedFiles = Pick<NoteStore, "readBytes" | "list">;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const join = (...parts: Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
};

/** The ids of conversions, apart from the other operations in a store's journal. */
export const conversionId = (id: string) => `task-${id}`;

export async function convertLine(core: Bytes, store: NoteStore, request: Conversion): Promise<ConvertedTask> {
  const { path, revision, start, end } = request;
  const planned = async (current: Uint8Array | null, vault: LockedFiles) => {
    const now = current && core.revision(current);
    if (!current || now !== revision) throw { kind: "conflict", current_revision: now };
    const plan = await request.plan(decoder.decode(current), vault);
    let from = 0;
    const parts: Uint8Array[] = [];
    for (const { startByte, endByte, replacement } of plan.patches) {
      parts.push(current.subarray(from, startByte), encoder.encode(replacement));
      from = endByte;
    }
    const after = join(...parts, current.subarray(from));
    return { plan, before: current, after, object: encoder.encode(plan.source) };
  };
  const receipt = (objectPath: string, object: Uint8Array, before: Uint8Array, after: Uint8Array): ConvertedTask => {
    // The text behind the task is as it was; a date before it may have moved the link, not its column.
    const linkEnd = end + after.length - before.length;
    const lineOf = (bytes: Uint8Array, at: number) => at === 0 ? 0 : bytes.lastIndexOf(10, at - 1) + 1;
    return {
      path: objectPath, revision: core.revision(object), note: path, note_revision: core.revision(after),
      start_byte: lineOf(after, linkEnd) + start - lineOf(before, start), end_byte: linkEnd,
    };
  };
  if (store.withFolders) {
    return store.withFolders(async (session: FolderSession) => {
      const id = conversionId(request.id);
      const done = await session.receipt(id);
      if (done) {
        // A retry whose first answer was lost.
        const object = done.changes.find((change) => change.before === null);
        const note = done.changes.find((change) => change.path === path);
        if (!(object?.after instanceof Uint8Array && note?.before instanceof Uint8Array && note.after instanceof Uint8Array)
          || core.revision(note.before) !== revision) throw { kind: "failed", code: "batch_id_reused", message: "This request was used for another task." };
        return receipt(object.path, object.after, note.before, note.after);
      }
      const { plan, before, after, object } = await planned(await session.readBytes(path), {
        readBytes: (at) => session.readBytes(at),
        list: async () => (await session.inventory()).filter(({ directory }) => !directory).map((node) => node.path),
      });
      await session.commit({ receipt: { id, from: "", to: "" }, changes: [
        { path: plan.path, before: null, after: object },
        { path, before, after },
      ] });
      return receipt(plan.path, object, before, after);
    });
  }
  // A picked folder, or the memory of a server session: no journal of the
  // store's own. The order and the check below keep the task in every case.
  return exclusively(store, async () => {
    await finishConversion(core, store);
    const { plan, before, after, object } = await planned(await store.readBytes(path), store);
    const line = decoder.decode(before.subarray(start, end));
    remember(store, { path, line, object: plan.path, revision: core.revision(object) });
    try {
      await store.writeIf(plan.path, object, null);
      const result = await store.edit({ path, expectedRevision: revision,
        patches: plan.patches });
      if (!result.ok) throw result.error === "conflict" ? { kind: "conflict", current_revision: result.current_revision } : { kind: "failed", code: result.error, message: "The browser could not save the note." };
    } catch (error) {
      await takeBack(core, store, { path, line, object: plan.path, revision: core.revision(object) });
      forget(store);
      throw error;
    }
    forget(store);
    return receipt(plan.path, object, before, after);
  });
}

type Unfinished = { path: string; line: string; object: string; revision: string };
const key = (store: NoteStore) => `pkm-task-conversion-${store.name}`;
/** A server session leaves no trace in the browser, so it keeps no record either. */
const kept = (store: NoteStore) => store.kind !== "memory" && typeof localStorage !== "undefined";

function remember(store: NoteStore, record: Unfinished) {
  // Without the record a crash could leave a copy behind, so a failure stops here.
  if (kept(store)) localStorage.setItem(key(store), JSON.stringify(record));
}

function forget(store: NoteStore) {
  if (kept(store)) localStorage.removeItem(key(store));
}

function exclusively<T>(store: NoteStore, run: () => Promise<T>): Promise<T> {
  if (typeof navigator === "undefined" || !("locks" in navigator)) return run();
  return navigator.locks.request(key(store), run) as unknown as Promise<T>;
}

/** Whether `lines` (a task and its text) stand in the note, whole and together. */
function hasLines(note: string, lines: string): boolean {
  const plain = (text: string) => `\n${text.replace(/\r\n/g, "\n")}\n`;
  return plain(note).includes(plain(lines));
}

/** Whether the link to the new note stands in the note: its name, with or without other words. */
function linksTo(note: string, object: string): boolean {
  const name = object.slice(object.lastIndexOf("/") + 1).replace(/\.md$/, "");
  return note.includes(`[[${name}]]`) || note.includes(`[[${name}|`);
}

/** Removes the new note, but only while the task's own line is still in its note. */
async function takeBack(core: Bytes, store: NoteStore, { path, line, object, revision }: Unfinished) {
  const [note, copy] = [await store.readBytes(path), await store.readBytes(object)];
  if (!note || !copy || core.revision(copy) !== revision) return;
  const text = decoder.decode(note);
  if (hasLines(text, line) && !linksTo(text, object)) await store.removeIf(object, revision);
}

async function finishConversion(core: Bytes, store: NoteStore) {
  const saved = kept(store) ? localStorage.getItem(key(store)) : null;
  if (!saved) return;
  await takeBack(core, store, JSON.parse(saved) as Unfinished);
  forget(store);
}

/** Ends a conversion the last tab did not finish. Stores with a journal do it themselves. */
export async function recoverConversion(core: Bytes, store: NoteStore): Promise<void> {
  if (!store.withFolders && kept(store) && localStorage.getItem(key(store))) await exclusively(store, () => finishConversion(core, store));
}
