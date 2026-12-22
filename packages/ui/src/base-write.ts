// What Bases writes, and how each write is taken back. Every write is one
// revision-checked patch to one file; Undo is the opposite patch, and only
// while the file is still exactly as the write left it.

import type { BaseResult, BaseViewEdit, Json, NoteHost, Patch, PropertyEdit } from "./host";
import { fileColumn } from "./base-model.ts";

/** One change to take back: the bytes to put back, valid at `revision`. */
export type UndoStep = { path: string; revision: string; patch: Patch };

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function applyPatch(source: string, patch: Patch): string {
  const bytes = encoder.encode(source);
  return decoder.decode(bytes.slice(0, patch.startByte)) + patch.replacement + decoder.decode(bytes.slice(patch.endByte));
}

/** The patch that turns the result back into `source`. */
export function inversePatch(source: string, patch: Patch): Patch {
  return {
    startByte: patch.startByte,
    endByte: patch.startByte + encoder.encode(patch.replacement).length,
    replacement: decoder.decode(encoder.encode(source).slice(patch.startByte, patch.endByte)),
  };
}

const isConflict = (error: unknown) => (error as { kind?: string } | null)?.kind === "conflict";

/** Plans on the newest text and writes; a change made meanwhile is planned over, never overwritten. */
async function write(host: NoteHost, path: string, plan: (source: string) => Promise<Patch | null>): Promise<UndoStep | null> {
  for (let attempt = 0; ; attempt += 1) {
    const latest = await host.readNote(path);
    const patch = await plan(latest.source);
    if (!patch) return null;
    try {
      const saved = await host.editNote({ path, revision: latest.revision, patches: [patch] });
      return { path, revision: saved.revision, patch: inversePatch(latest.source, patch) };
    } catch (error) {
      if (!isConflict(error)) throw error;
      if (attempt >= 2) throw { kind: "failed", code: "conflict", message: "The file keeps changing; try again." };
    }
  }
}

/** Writes a property edit to one note, planning it again on a newer version. */
export async function writeProperty(host: NoteHost, path: string, edit: PropertyEdit): Promise<UndoStep | null> {
  // A canvas card has no other note to write; its host refuses foreign edits,
  // so a Base embedded in a card stays read-only instead of showing an error.
  if (host.cardOnly) return null;
  return write(host, path, (source) => host.planPropertyEdit(source, edit));
}

/** Changes the `.base` file at `path`; the core gives the smallest patch, or refuses in words. */
export async function writeView(host: NoteHost, path: string, edit: BaseViewEdit): Promise<UndoStep | null> {
  return write(host, path, async (source) => (await host.planBaseViewEdit!(source, edit))[0] ?? null);
}

/** Takes back one write. False when the file has changed since: then nothing is written. */
export async function undoWrite(host: NoteHost, step: UndoStep): Promise<boolean> {
  try {
    const now = await host.readNote(step.path);
    if (now.revision !== step.revision) return false;
    await host.editNote({ path: step.path, revision: step.revision, patches: [step.patch] });
    return true;
  } catch (error) {
    if (isConflict(error)) return false;
    throw error;
  }
}

/** The text of a base with one view: `edit` over nothing. */
export async function composeBase(host: NoteHost, edit: Omit<BaseViewEdit, "view">): Promise<string> {
  return (await host.planBaseViewEdit!("", { view: 0, ...edit })).reduce(applyPatch, "");
}

/** The automatic base has no file; this is the shown view as the text of one. */
export function definitionEdit(result: BaseResult): Omit<BaseViewEdit, "view"> {
  const { definition } = result;
  const view = result.views[result.view];
  const both = [definition.baseFilters, definition.filters].filter((filter) => filter !== null);
  return {
    kind: view?.layout ?? "table", name: view?.name ?? "Table",
    order: result.columns.map((column) => fileColumn(column.id)),
    ...(both.length ? { baseFilters: both.length === 1 ? both[0] : { and: both } } : {}),
    ...(definition.sort.length ? { sort: definition.sort } : {}),
    ...(definition.groupBy ? { groupBy: { property: fileColumn(definition.groupBy), ascending: definition.groupAscending } } : {}),
    ...(definition.limit !== null ? { limit: definition.limit } : {}),
  } satisfies Partial<BaseViewEdit> as Omit<BaseViewEdit, "view">;
}

/** A new note with the folder and properties a view asks for. */
export async function createRow(host: NoteHost, title: string, plan: { folder: string; properties: Record<string, Json> }): Promise<{ path: string; problem?: unknown }> {
  const set = { ...plan.properties };
  let path: string | null = null;
  // A type with a template starts from it, when its folder is where the view looks.
  if (typeof set.type === "string" && host.createObject && host.objectTypes) {
    const type = (await host.objectTypes().catch(() => ({ types: [] }))).types.find((item) => item.name === set.type);
    if (type && (!plan.folder || type.folder === plan.folder || type.folder.startsWith(`${plan.folder}/`))) {
      path = (await host.createObject({ type: type.name, title })).path;
      delete set.type;
    }
  }
  if (path === null) path = (await host.createNote!({ title, ...(plan.folder ? { folder: plan.folder } : {}) })).path;
  // The note exists by now: a failure is told, not thrown, so trying again does not make a second one.
  try { if (Object.keys(set).length) await writeProperty(host, path, { set }); }
  catch (error) { return { path, problem: error }; }
  return { path };
}

