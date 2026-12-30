// What Bases writes, and how each write is taken back. Every write is one
// revision-checked patch to one file; Undo is the opposite patch, and only
// while the file is still exactly as the write left it.

import type { Answer, BaseResult, BaseViewEdit, Json, NoteHost, Patch, PropertyChange, PropertyEdit } from "./host";
import { t } from "./i18n.ts";
import { fileColumn } from "./base-model.ts";
import { companionOwner, companionPath } from "./companion.ts";
import { undoPatches } from "./history.ts";
import { createNumbered, createUntitled } from "./new-untitled.ts";

/** One change to take back: the bytes to put back, valid at `revision`. */
export type UndoStep = {
  path: string; revision: string; patch: Patch;
  /** The open note keeps its own history, so it takes its change back itself; false when it has changed since. */
  own?: () => Promise<boolean>;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function applyPatch(source: string, patch: Patch): string {
  const bytes = encoder.encode(source);
  return decoder.decode(bytes.slice(0, patch.startByte)) + patch.replacement + decoder.decode(bytes.slice(patch.endByte));
}

/** The patch that takes `patch` back from the saved text. */
export const inversePatch = (source: string, patch: Patch, saved: string): Patch => undoPatches(source, [patch], saved)[0];

const isConflict = (error: unknown) => (error as { kind?: string } | null)?.kind === "conflict";
const conflictError = () => ({ kind: "failed", code: "conflict", message: "The file keeps changing; try again." });

export const isMissing = (error: unknown) => ["note_missing", "note_not_found", "not_found"].includes((error as { code?: string } | null)?.code ?? "");

/** The text that holds the properties of the file at `path`: its own, or that of the note beside it. */
export async function readProperties(host: NoteHost, path: string): Promise<string> {
  return (await host.readNote(companionPath(path) ?? path).catch((error) => {
    if (companionPath(path) && isMissing(error)) return { source: "" };
    throw error;
  })).source;
}

/** Plans on the newest text and writes; a change made meanwhile is planned over, never overwritten. */
async function write(
  host: NoteHost,
  path: string,
  plan: (source: string) => Promise<Patch | null>,
  replan?: (before: string, after: string) => boolean,
): Promise<UndoStep | null> {
  let before: string | null = null;
  const owner = companionOwner(path);
  for (let attempt = 0; ; attempt += 1) {
    const latest = await host.readNote(path).catch((error) => { if (owner && host.createCompanion && isMissing(error)) return null; throw error; });
    if (!latest) {
      const first = await plan("");
      if (!first) return null;
      try {
        const saved = await host.createCompanion!(owner!, applyPatch("", first));
        return { path, revision: saved.revision, patch: inversePatch("", first, saved.source) };
      } catch (error) {
        // Written meanwhile, by a sync or in another window: planned on that.
        if (attempt >= 2 || !["exists", "note_exists"].includes((error as { code?: string } | null)?.code ?? "")) throw error;
        continue;
      }
    }
    if (before !== null && replan && !replan(before, latest.source)) throw conflictError();
    const patch = await plan(latest.source);
    if (!patch) return null;
    try {
      const saved = await host.editNote({ path, revision: latest.revision, patches: [patch] });
      return { path, revision: saved.revision, patch: inversePatch(latest.source, patch, saved.source) };
    } catch (error) {
      if (!isConflict(error)) throw error;
      if (attempt >= 2) throw conflictError();
      before = latest.source;
    }
  }
}

/** Writes a property edit to one note, planning it again on a newer version. */
export async function writeProperty(host: NoteHost, path: string, edit: PropertyEdit): Promise<UndoStep | null> {
  // A canvas card has no other note to write; its host refuses foreign edits,
  // so a Base embedded in a card stays read-only instead of showing an error.
  if (host.cardOnly) return null;
  return write(host, companionPath(path) ?? path, (source) => host.planPropertyEdit(source, edit));
}

/** How many files go to the core at once: Stop is heard between two batches. */
export const BATCH = 200;

/**
 * Does one thing to many files and gives an answer for each, in order. The
 * core takes them in batches where the host has `together`; elsewhere `alone`
 * does one after another. Fewer answers than items: it was stopped there.
 */
export async function forMany<I, T>(items: readonly I[], alone: (item: I) => Promise<T>, together?: (items: I[]) => Promise<Answer<T>[]>, stopped?: (done: number) => Promise<boolean>): Promise<Answer<T>[]> {
  const answers: Answer<T>[] = [];
  while (answers.length < items.length) {
    if (await stopped?.(answers.length)) break;
    const batch = items.slice(answers.length, answers.length + (together ? BATCH : 1));
    try {
      if (together) {
        const given = await together(batch);
        // Each file gets its answer, whatever came back.
        answers.push(...batch.map((_, at) => given[at] ?? { problem: conflictError() }));
      } else answers.push({ done: await alone(batch[0]) });
    } catch (problem) {
      answers.push(...batch.map(() => ({ problem })));
    }
  }
  return answers;
}

/** Writes a property edit to each of many notes. */
export function writeProperties(host: NoteHost, edits: readonly PropertyChange[], stopped?: (done: number) => Promise<boolean>): Promise<Answer<UndoStep | null>[]> {
  // The core changes notes together; what is kept beside a file may still have to be made.
  const changeProperties = edits.some(({ path }) => companionPath(path)) ? undefined : host.changeProperties;
  return forMany(edits, ({ path, edit }) => writeProperty(host, path, edit),
    changeProperties && !host.cardOnly ? async (batch) => (await changeProperties.call(host, batch))
      .map((answer) => "problem" in answer && isConflict(answer.problem) ? { problem: conflictError() } : answer) : undefined, stopped);
}

const isSkipped = (line: string) => { const text = line.trim(); return !text || text.startsWith("#"); };
const indentOf = (line: string) => /^ */.exec(line)![0].length;
const isDash = (text: string) => text === "-" || text.startsWith("- ");

function splitKey(text: string): { key: string; rest: string } | null {
  const first = text[0];
  if (!first) return null;
  if (first === "\"" || first === "'") {
    const close = text.indexOf(first, 1);
    if (close < 0) return null;
    const rest = text.slice(close + 1).trimStart();
    return rest.startsWith(":") ? { key: text.slice(1, close), rest: rest.slice(1) } : null;
  }
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === ":" && (at + 1 === text.length || /\s/.test(text[at + 1]))) {
      return { key: text.slice(0, at).trimEnd(), rest: text.slice(at + 1) };
    }
  }
  return null;
}

/** The raw text of each entry of the top-level `views:` block list, or null when it cannot be seen. */
function viewBlocks(source: string): string[] | null {
  const text = source.startsWith("\uFEFF") ? source.slice(1) : source;
  const starts = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  if (starts.length > 1 && starts[starts.length - 1] === text.length) starts.pop();
  const offset = (index: number) => starts[index] ?? text.length;
  const line = (index: number) => text.slice(offset(index), offset(index + 1)).replace(/[\r\n]+$/, "");
  let views = -1;
  let viewsRest = "";
  for (let index = 0; index < starts.length; index += 1) {
    const current = line(index);
    if (isSkipped(current) || indentOf(current) > 0) continue;
    if (isDash(current)) continue;
    const split = splitKey(current);
    if (!split) return null;
    if (split.key === "views") {
      if (views >= 0) return null;
      views = index;
      viewsRest = split.rest.trim();
    }
  }
  if (views < 0 || !(viewsRest === "" || viewsRest.startsWith("#"))) return null;
  let end = starts.length;
  for (let index = views + 1; index < starts.length; index += 1) {
    const current = line(index);
    if (isSkipped(current) || indentOf(current) > 0 || isDash(current)) continue;
    end = index;
    break;
  }
  while (end > views + 1) {
    const current = line(end - 1);
    if (!current.trim() || (isSkipped(current) && indentOf(current) <= 0)) end -= 1;
    else break;
  }
  let first = -1;
  for (let index = views + 1; index < end; index += 1) if (!isSkipped(line(index))) { first = index; break; }
  if (first < 0) return null;
  const indent = indentOf(line(first));
  const ranges: [number, number][] = [];
  for (let index = first; index < end; index += 1) {
    const current = line(index);
    if (isSkipped(current) || indentOf(current) > indent) continue;
    const rest = current.slice(indent);
    if (indentOf(current) < indent || !isDash(rest) || !rest.slice(1).replace(/^ +/, "")) return null;
    if (ranges.length) ranges[ranges.length - 1][1] = index;
    ranges.push([index, end]);
  }
  return ranges.map(([start, stop]) => text.slice(offset(start), offset(stop)));
}

/** True when both texts still have the same, unique view block at `index`. */
function sameViewAt(before: string, after: string, index: number): boolean {
  const first = viewBlocks(before);
  const second = viewBlocks(after);
  if (!first || !second) return false;
  const old = first[index];
  const next = second[index];
  if (old === undefined || old !== next) return false;
  return first.filter((block) => block === old).length === 1 && second.filter((block) => block === next).length === 1;
}

/** Changes the `.base` file at `path`; the core gives the smallest patch, or refuses in words. */
export async function writeView(host: NoteHost, path: string, edit: BaseViewEdit): Promise<UndoStep | null> {
  return write(host, path,
    async (source) => (await host.planBaseViewEdit!(source, edit))[0] ?? null,
    (before, after) => edit.op === "add" || sameViewAt(before, after, edit.view));
}

/** Only notes hold properties; other files are never written or dragged. */
const isNotePath = (path: string) => /\.md$/i.test(path);
export const notePaths = (paths: readonly string[]): string[] => paths.filter(isNotePath);
export const canDragRow = (row: { path: string }, writable: boolean, mobile = false): boolean =>
  writable && !mobile && isNotePath(row.path);

/** Takes back every step it can; a refusal or failure names that note and leaves the others to be undone. */
export async function undoSteps(host: NoteHost, steps: readonly UndoStep[], stopped?: (done: number) => Promise<boolean>): Promise<{ refused: string[]; failed: { path: string; problem: unknown }[]; /** What it was stopped before. */ left: UndoStep[]; /** That and what failed, which may go another time. */ again: UndoStep[]; /** What is to be said when the disk did not confirm all that was undone. */ doubt?: string }> {
  const refused: string[] = [];
  const failed: { path: string; problem: unknown }[] = [];
  const order = [...steps].reverse();
  const { undoChanges } = host;
  const answers = await forMany(order, (step) => undoWrite(host, step),
    undoChanges && !order.some((step) => step.own) ? async (batch) => (await undoChanges.call(host, batch))
      .map((answer) => "done" in answer ? { ...answer, done: true } : isConflict(answer.problem) ? { done: false } : answer) : undefined, stopped);
  for (const [index, answer] of answers.entries()) {
    if ("problem" in answer) failed.push({ path: order[index].path, problem: answer.problem });
    else if (!answer.done) refused.push(order[index].path);
  }
  const left = steps.slice(0, steps.length - answers.length);
  const doubt = notConfirmed(answers, steps.length);
  return { refused, failed, left, again: [...left, ...order.filter((_, index) => answers[index] && "problem" in answers[index]).reverse()],
    ...(doubt ? { doubt } : {}) };
}

/** The first few of many names, and how many more there are. */
export const named = (all: readonly string[], between = ", "): string =>
  all.length > 20 ? `${all.slice(0, 20).join(between)}${between}${t("bases.andMore", "and {count} more", { count: all.length - 20 })}` : all.join(between);

/** What is said beside what was done to `all` files: it is there and can be undone, but the disk did not confirm it. */
export function notConfirmed(answers: readonly Answer<unknown>[], all: number): string {
  const count = answers.filter((answer) => "done" in answer && answer.unconfirmed).length;
  return !count ? ""
    : count >= all ? t("bases.unconfirmed", "The disk did not confirm it, so a crash or a power cut may still take it back.")
    : t("bases.unconfirmedSome", "The disk did not confirm {count} of them, so a crash or a power cut may still take those back.", { count });
}

/** What is said after a change of many files: what was done, what of it the disk did not confirm, what it was stopped before, and what was not saved. */
export const partlyDone = (done: string, failed: readonly string[], stopped: string, doubt = ""): string =>
  [done, doubt, stopped, failed.length ? t("bases.notSaved", "Not saved – {failed}", { failed: named(failed, "; ") }) : ""].filter(Boolean).join(" ");

/** What is said once `undoSteps` is through. What failed or it did not come to can still be undone from there. */
export function undoNotice({ refused, failed, left, again, doubt }: Awaited<ReturnType<typeof undoSteps>>, errorMessage: (problem: unknown) => string): { text: string; undo?: UndoStep[]; problem?: boolean; stays?: boolean } {
  const shown = (path: string) => companionOwner(path) ?? path;
  const kept = [...refused.map(shown), ...failed.map((item) => `${shown(item.path)}: ${errorMessage(item.problem)}`)];
  const text = [
    failed.length ? t("bases.undoFailed", "Not undone: {files}", { files: named(kept) })
      : kept.length ? t("bases.undoRefused", "Not undone: {files} changed in the meantime.", { files: named(kept) }) : "",
    left.length ? t("bases.undoStopped", "Stopped: {count} notes are still changed.", { count: left.length }) : "",
  ].filter(Boolean).join(" ");
  return { text: [text || t("bases.undone", "Undone."), doubt].filter(Boolean).join(" "), ...(kept.length || doubt ? { problem: true } : {}),
    ...(doubt ? { stays: true } : {}), ...(again.length ? { undo: again, stays: true } : {}) };
}

/** Takes back one write. False when the file has changed since: then nothing is written. */
export async function undoWrite(host: NoteHost, step: UndoStep): Promise<boolean> {
  if (step.own) return step.own();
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

/** A new note with the folder and properties a view asks for, under a placeholder name. `named`: its type named it, so there is nothing to type over. */
export async function createRow(host: NoteHost, plan: { folder: string; properties: Record<string, Json> }, template?: string): Promise<{ path: string; title: string; named: boolean; problem?: unknown }> {
  const set = { ...plan.properties };
  let made: { path: string; title: string; named: boolean } | null = null;
  // A type with a template starts from it, when its folder is where the view looks.
  if (typeof set.type === "string" && host.createObject && host.objectTypes) {
    const type = (await host.objectTypes().catch(() => ({ types: [] }))).types.find((item) => item.name === set.type);
    if (type && (!plan.folder || type.folder === plan.folder || type.folder.startsWith(`${plan.folder}/`))) {
      const { receipt, title, named } = await createUntitled(host, type, template ? { template } : {});
      made = { path: receipt.path, title, named };
      delete set.type;
    }
  }
  made ??= await createNumbered(t("bases.untitled", "Untitled"), async (title) =>
    ({ path: (await host.createNote!({ title, ...(plan.folder ? { folder: plan.folder } : {}) })).path, title, named: false }));
  // The note exists by now: a failure is told, not thrown, so trying again does not make a second one.
  try { if (Object.keys(set).length) await writeProperty(host, made.path, { set }); }
  catch (error) { return { ...made, problem: error }; }
  return made;
}

