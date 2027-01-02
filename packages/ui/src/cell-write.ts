// Writing one cell of a CSV file, or of a CSV block in a note, when the file
// may change elsewhere at any moment. A cell is found again by what is around
// it, never by its place alone; when that is not certain, nothing is written.
// No React here, so `node --test` runs it.
import { fileEdited } from "./file-dates.ts";
import { csvFences } from "./csv-fence.ts";
import { displayedOrder } from "./grid-parity.ts";
import { shiftFormula } from "./grid-formula.ts";
import { t } from "./i18n.ts";
import { unitsOf } from "./note-parts.ts";
import { csvBeside, fileValues, shownForSort, type FilesBeside } from "./sheet-book.ts";
import type { CsvBlockEdit, DraggedCells, NoteHost, Snapshot, TableEdit } from "./host.ts";
import { applyPatch, wholeNotePatches } from "./units.ts";

export type Position = { row: number; column: number };
/** One version of the text, and which of its CSV blocks is meant (none: the whole file). */
export type CellPlace = { note: Snapshot; blockIndex?: number };
type CellHost = Pick<NoteHost, "readNote" | "editNote" | "planCellEdit" | "planCsvBlockEdit" | "csvBlock" | "sheet"
  | "blocks" | "listPaths" | "findPaths" | "pathsThere" | "readAttachment" | "sheetFormulas" | "workbookFormulas">;
type Rows = string[][];

/** The cell no longer holds what the user saw, or cannot be told apart. Nothing was written. */
export class CellConflict extends Error {
  /** The latest version, when the table was found in it. */
  place: CellPlace | null;

  constructor(place: CellPlace | null) {
    super("The cell changed elsewhere.");
    this.place = place;
  }
}

const cellOf = (rows: Rows, at: Position) => rows[at.row]?.[at.column] ?? "";
const same = (a: string[] | undefined, b: string[] | undefined) => JSON.stringify(a) === JSON.stringify(b);

export async function readRows(host: CellHost, place: CellPlace): Promise<Rows> {
  const grid = place.blockIndex === undefined ? await host.sheet(place.note.source)
    : (await host.csvBlock(place.note.source, place.blockIndex)).grid;
  if ("error" in grid) throw { kind: "failed", code: "invalid_sheet", message: grid.error };
  return grid.rows;
}

/** Which CSV block of a note is now the one at `index` before; undefined when it is not certain. Both are the texts of all its blocks. */
export function sameBlock(before: string[], index: number, after: string[]): number | undefined {
  // Of two alike, one may have gone and another come: which is which cannot be told.
  const alike = (all: string[]) => all.filter((text) => text === before[index]).length;
  if (alike(before) > 1 || alike(after) > 1) return undefined;
  // At most one block changed, and all the others stand where they stood.
  if (before.length === after.length && before.filter((text, i) => text !== after[i]).length <= 1) return index;
  const found = after.indexOf(before[index]);
  return found < 0 ? undefined : found;
}

/** Whether `at` is surely the same cell of the same row in both versions; its own row may have changed only if nothing else did. */
export function sameCell(before: Rows, after: Rows, at: Position): boolean {
  if (cellOf(before, at) !== cellOf(after, at)) return false;
  if (JSON.stringify(before) === JSON.stringify(after)) return true;
  // Of two rows alike, one may have gone and another come.
  const alike = (rows: Rows) => rows.filter((row) => same(row, before[at.row])).length;
  if (alike(before) > 1 || alike(after) > 1) return false;
  if (at.row > 0 && !same(before[0], after[0])) return false;
  if (before.length === after.length
    && (same(before[at.row], after[at.row]) || before.every((row, i) => i === at.row || same(row, after[i])))) return true;
  return at.row < before.length && same(before[at.row], after[at.row]);
}

/** `place` in the newest version of its file, or null when its block cannot be told. */
async function follow(host: CellHost, place: CellPlace): Promise<CellPlace | null> {
  const note = await host.readNote(place.note.path);
  if (note.source === place.note.source || place.blockIndex === undefined) return { ...place, note };
  const texts = async (source: string) => csvFences(source, await unitsOf(host, source)).map((fence) => fence.text);
  const blockIndex = sameBlock(await texts(place.note.source), place.blockIndex, await texts(note.source));
  return blockIndex === undefined ? null : { note, blockIndex };
}

/**
 * Writes `value` into a cell that holds `before`; throws `CellConflict`, writing nothing, when it does not.
 * `previous` is the text just before this write, with whatever else changed meanwhile.
 */
export async function writeCell(host: CellHost, start: CellPlace, at: Position, before: string, value: string): Promise<CellPlace & { previous: string }> {
  let place = start;
  let rows = await readRows(host, place);
  if (cellOf(rows, at) !== before) throw new CellConflict(place);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { note, blockIndex } = place;
    const patch = blockIndex === undefined
      ? await host.planCellEdit(note.source, at.row, at.column, value)
      : await host.planCsvBlockEdit(note.source, blockIndex, { op: "set_cell", row: at.row, column: at.column, value });
    if (!patch) return { ...place, previous: note.source };
    try {
      const saved = await host.editNote({ path: note.path, revision: note.revision, patches: [patch] });
      fileEdited(host as NoteHost, saved.path);
      return { note: saved, blockIndex, previous: note.source };
    } catch (error) {
      if ((error as { kind?: string } | null)?.kind !== "conflict") throw error;
    }
    const next = await follow(host, place);
    if (!next) throw new CellConflict(null);
    const now = await readRows(host, next).catch(() => null);
    if (!now || !sameCell(rows, now, at)) throw new CellConflict(now && next);
    place = next;
    rows = now;
  }
  throw new CellConflict(place);
}

/** Cells to write (`moved`: they were dragged from there), or a change to rows and columns. */
export type CsvChange = { cells: { at: Position; value: string }[]; moved?: DraggedCells } | { edit: TableEdit } | { core: CsvBlockEdit };

/** A file to write as a whole, while it is at `revision`. */
export type FileChange = { path: string; revision: string; before: string; after: string };

/** The text of a table after a change, and the CSV files beside it whose formulas follow the cells that moved. */
export type CsvPlan = { source: string; files: FileChange[];
  /** What moved, step by step; an Undo moves it back. */
  moves: CsvBlockEdit[] };

/** Runs edits on a text one after another, and gathers what the files beside it need. */
function runner(host: CellHost, start: string, blockIndex: number | undefined, beside: FilesBeside | undefined) {
  const plan: CsvPlan = { source: start, files: [], moves: [] };
  return { plan, async run(edit: CsvBlockEdit) {
    const patch = await host.planCsvBlockEdit(plan.source, blockIndex, edit, beside);
    if (!patch) return;
    plan.source = applyPatch(plan.source, 0, patch);
    if (beside && (edit.op !== "set_cells" || edit.moved)) plan.moves.push(edit);
    for (const { name, ...change } of patch.files ?? []) {
      const file = beside!.files.find((one) => one.name === name)!;
      let entry = plan.files.find((one) => one.path === file.path);
      if (!entry) plan.files.push(entry = { path: file.path, revision: file.revision, before: file.source!, after: file.source! });
      entry.after = applyPatch(entry.after, 0, change);
      file.source = entry.after;
    }
  } };
}

/** The edit that puts back what `edit` moved. */
function inverse(edit: CsvBlockEdit): CsvBlockEdit {
  switch (edit.op) {
    case "insert_row": return { op: "delete_row", row: edit.row };
    case "delete_row": return { op: "insert_row", row: edit.row, values: [""] };
    case "insert_column": return { op: "delete_column", column: edit.column };
    case "delete_column": return { op: "insert_column", column: edit.column };
    case "move_row":
    case "move_column": return { ...edit, from: edit.to, to: edit.from };
    case "sort_rows": {
      const order: number[] = [];
      edit.order.forEach((old, now) => { order[old] = now; });
      return { op: "sort_rows", order };
    }
    case "set_cells": {
      const { moved } = edit;
      return { op: "set_cells", cells: [], moved: moved && { top: moved.top + moved.rows, bottom: moved.bottom + moved.rows,
        left: moved.left + moved.columns, right: moved.right + moved.columns, rows: -moved.rows, columns: -moved.columns } };
    }
  }
  return edit;
}

/** `place` after `change`, planned by the core; the same text when nothing changes. `known`: the files beside it as earlier changes left them. */
export async function planCsv(host: CellHost, { note, blockIndex }: CellPlace, change: CsvChange, known?: FilesBeside): Promise<CsvPlan> {
  const moves = "cells" in change ? change.moved !== undefined : !("edit" in change) || change.edit.op !== "fill_down";
  const { plan, run } = runner(host, note.source, blockIndex, blockIndex === undefined && moves ? known ?? await csvBeside(host, note.path) : undefined);
  if ("core" in change) {
    await run(change.core);
    return plan;
  }
  const read = () => readRows(host, { note: { ...note, source: plan.source }, blockIndex });
  const set = (cells: { at: Position; value: string }[]) =>
    run({ op: "set_cells", cells: cells.map(({ at, value }) => ({ ...at, value })) });
  if ("cells" in change) {
    await run({ op: "set_cells", cells: change.cells.map(({ at, value }) => ({ ...at, value })), moved: change.moved });
    return plan;
  }
  const { edit } = change;
  const rows = await read();
  switch (edit.op) {
    case "insert_row":
      await run({ op: "insert_row", row: edit.row, values: edit.values ?? Array(Math.max(1, ...rows.map((row) => row.length))).fill("") });
      break;
    case "delete_row":
    case "insert_column":
    case "delete_column":
    case "move_row":
    case "move_column":
      await run(edit);
      break;
    case "duplicate_row": {
      if (edit.row < 1 || edit.row >= rows.length) break;
      await run({ op: "insert_row", row: edit.row + 1, values: rows[edit.row].map(() => "") });
      await set((await read())[edit.row].map((value, column) => ({ at: { row: edit.row + 1, column }, value: shiftFormula(value, 1, 0) })));
      break;
    }
    case "duplicate_column": {
      await run({ op: "insert_column", column: edit.column + 1 });
      await set((await read()).map((row, index) => ({ at: { row: index, column: edit.column + 1 },
        value: index ? shiftFormula(row[edit.column] ?? "", 0, 1) : row[edit.column] ?? "" })));
      break;
    }
    case "fill_down": {
      const value = cellOf(rows, { row: edit.from_row, column: edit.column });
      await set(Array.from({ length: Math.max(0, edit.to_row - edit.from_row) }, (_, index) => ({
        at: { row: edit.from_row + 1 + index, column: edit.column }, value: shiftFormula(value, index + 1, 0) })));
      break;
    }
    case "sort":
      await run({ op: "sort_rows", order: displayedOrder(await shownForSort(host, { path: note.path, source: note.source, blockIndex }, rows, edit.column),
        { sort: { column: edit.column, direction: edit.direction ?? "ascending" }, filter: null }) });
      break;
  }
  return plan;
}

/**
 * Writes the table and the files whose formulas follow it: all are checked before any is written, and when one cannot be,
 * those written before get their text back.
 */
async function writeAll(host: CellHost, note: Snapshot, after: string, files: FileChange[]): Promise<{ note: Snapshot; files: FileChange[] }> {
  const all = [{ path: note.path, revision: note.revision, before: note.source, after }, ...files].filter((file) => file.before !== file.after);
  if (all.length > 1) for (const file of all) {
    const { revision } = await host.readNote(file.path);
    if (revision !== file.revision) throw { kind: "conflict", current_revision: revision };
  }
  const written: (FileChange & { now: Snapshot })[] = [];
  try {
    for (const file of all) {
      const now = await host.editNote({ path: file.path, revision: file.revision, patches: wholeNotePatches(file.before, file.after) });
      written.push({ ...file, now });
      fileEdited(host as NoteHost, now.path);
    }
  } catch (error) {
    const left: string[] = [];
    for (const { path, before, now } of written.reverse()) {
      await host.editNote({ path, revision: now.revision, patches: wholeNotePatches(now.source, before) }).catch(() => left.push(path));
    }
    if (!left.length) throw error;
    throw { kind: "failed", code: "partly_written", message: t("csv.partlyWritten",
      "Not every file could be changed, and {files} could not be put back. Restore the last version of it from its history.", { files: left.join(", ") }) };
  }
  return { note: written.find(({ path }) => path === note.path)?.now ?? note, files };
}

/**
 * Saves `change` to the table as it stands in `start`. When the file changed meanwhile it is planned again on the
 * new version, but only while every cell it touches is surely the same; otherwise throws `CellConflict`, writing nothing.
 */
export async function saveCsv(host: CellHost, start: CellPlace, change: CsvChange): Promise<CellPlace & { previous: string } & Omit<CsvPlan, "source">> {
  const seen = await readRows(host, start);
  let place = start;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { note, blockIndex } = place;
    const plan = await planCsv(host, place, change);
    if (plan.source === note.source && !plan.files.length) return { ...place, previous: note.source, files: [], moves: [] };
    try {
      return { ...await writeAll(host, note, plan.source, plan.files), blockIndex, previous: note.source, moves: plan.moves };
    } catch (error) {
      if ((error as { kind?: string } | null)?.kind !== "conflict") throw error;
    }
    const next = await follow(host, place);
    if (!next) throw new CellConflict(null);
    const now = await readRows(host, next).catch(() => null);
    const alike = now && (JSON.stringify(seen) === JSON.stringify(now)
      || ("cells" in change && change.cells.every(({ at }) => sameCell(seen, now, at))));
    if (!alike) throw new CellConflict(now && next);
    place = next;
  }
  throw new CellConflict(place);
}

/** `rows` with one cell changed, grown as far as the cell needs. */
export function put(rows: Rows, at: Position, value: string): Rows {
  if (at.row >= rows.length && !value) return rows;
  const next = [...rows];
  while (next.length <= at.row) next.push([]);
  const row = [...next[at.row]];
  while (row.length <= at.column) row.push("");
  row[at.column] = value;
  next[at.row] = row;
  return next;
}

/** A cell that was not saved, what was typed there, and why. */
export type Unsaved = { at: Position; value: string; error: unknown; undo: boolean;
  /** Rows or columns, not one cell. */
  structure?: boolean;
  /** Of cells written together, how many; `at` is the first. */
  count?: number;
};

/** When a cell was opened, among the changes made elsewhere. */
export type CellMark = { steps: { before: CellPlace; after: CellPlace }[]; from: number };

/** One cell with the rows it was written into, or, for more than one cell, the whole text. */
type Done = { at: Position; before: string; after: string; rows: Rows; text: { before: string; after: string } }
  | { before: string; after: string; files?: FileChange[]; moves?: CsvBlockEdit[] };

/** What a table in a note shows and saves: one write after another, each checked against the file. */
export class CellWriter {
  private host: CellHost;
  private place: CellPlace;
  private view: {
    show: (change: (rows: Rows) => Rows) => void;
    /** The file holds `place`; `written` is false when a write failed and the latest version is only followed. `followed`: files whose formulas changed with it. */
    saved: (place: CellPlace, written: boolean, followed?: string[]) => void;
    unsaved: (all: Unsaved[]) => void;
  };
  private queue: Promise<void> = Promise.resolve();
  private waiting: { at: Position; value: string }[] = [];
  /** After a failed write, what the file holds where a later write in the queue expects the failed value. */
  private held = new Map<string, string>();
  private problems = new Map<string, Unsaved>();
  /** What others changed since the last version taken over, in order: a cell opened before a step is looked for across it. */
  private steps: { before: CellPlace; after: CellPlace }[] = [];
  private done: Done[] = [];
  private undone: Done[] = [];
  /** Every version seen so far: one of them that comes late is not news. */
  private known = new Set<string>();

  constructor(host: CellHost, place: CellPlace, view: CellWriter["view"]) {
    this.host = host;
    this.place = place;
    this.known.add(place.note.revision);
    this.view = view;
  }

  /**
   * The version the note now shows. One seen before is left out: it may come late. If the file did go back
   * to it, the next write finds that out by its revision.
   */
  adopt(place: CellPlace) {
    if (place.note.path !== this.place.note.path) { this.done.length = 0; this.undone.length = 0; this.known.clear(); }
    else if (this.known.has(place.note.revision)) return;
    this.known.add(place.note.revision);
    if (!this.waiting.length) { this.place = place; this.steps = []; return; }
    // A cell still being saved is checked against the version it was typed over.
    const from = this.place;
    void this.enqueue(async () => { if (this.place === from) this.follow(place); });
  }

  /** `rows` from the file, with what is still being saved on top. */
  over = (rows: Rows): Rows => this.waiting.reduce((now, { at, value }) => put(now, at, value), rows);

  /** Everything written here so far is in the file, or known to have failed. */
  settled = (): Promise<void> => this.queue;

  canUndo = () => this.done.length > 0;
  canRedo = () => this.undone.length > 0;

  /** Taken when a cell is opened, and given back when it is written. */
  mark = (): CellMark => ({ steps: this.steps, from: this.steps.length });

  write(at: Position, before: string, value: string, mark = this.mark()): Promise<void> {
    const wait = { at, value };
    this.waiting.push(wait);
    this.view.show((rows) => put(rows, at, value));
    return this.enqueue(async () => {
      const expected = this.held.get(key(at)) ?? before;
      this.held.delete(key(at));
      try {
        for (const { before, after } of mark.steps.slice(mark.from)) {
          if (!sameCell(await readRows(this.host, before), await readRows(this.host, after), at)) throw new CellConflict(this.place);
        }
        const previous = await this.save(at, expected, value);
        const text = { before: previous, after: this.place.note.source };
        this.waiting.splice(this.waiting.indexOf(wait), 1);
        const rows = await readRows(this.host, this.place).catch(() => null);
        if (rows) this.record({ at, before: expected, after: value, rows, text });
      } catch (error) {
        this.waiting.splice(this.waiting.indexOf(wait), 1);
        if (this.waiting.some((other) => key(other.at) === key(at))) this.held.set(key(at), expected);
        await this.failed({ at, value, error, undo: false });
      }
    });
  }

  /** Writes several cells as one change, and says whether it was saved; `rows` is what the table held when they were chosen. */
  async cells(all: { at: Position; value: string }[], rows: Rows, mark = this.mark(), moved?: DraggedCells): Promise<boolean> {
    if (!all.length) return false;
    if (all.length === 1 && !moved) {
      await this.write(all[0].at, cellOf(rows, all[0].at), all[0].value, mark);
      return !this.problems.has(key(all[0].at));
    }
    let done = false;
    const waits = all.map((one) => ({ ...one }));
    this.waiting.push(...waits);
    this.view.show((now) => waits.reduce((next, { at, value }) => put(next, at, value), now));
    await this.enqueue(async () => {
      try {
        for (const { before, after } of mark.steps.slice(mark.from)) {
          const [old, now] = [await readRows(this.host, before), await readRows(this.host, after)];
          if (!all.every(({ at }) => sameCell(old, now, at))) throw new CellConflict(this.place);
        }
        const from = this.place;
        const held = await readRows(this.host, from);
        if (!all.every(({ at }) => cellOf(held, at) === (this.held.get(key(at)) ?? cellOf(rows, at)))) throw new CellConflict(from);
        const { previous, files, moves, ...place } = await saveCsv(this.host, from, { cells: all, moved });
        if (previous !== from.note.source) this.steps.push({ before: from, after: { ...place, note: { ...place.note, source: previous } } });
        this.waiting = this.waiting.filter((wait) => !waits.includes(wait));
        all.forEach(({ at }) => { this.held.delete(key(at)); this.problems.delete(key(at)); });
        this.record({ before: previous, after: place.note.source, files, moves });
        this.place = place;
        this.known.add(place.note.revision);
        this.view.unsaved([...this.problems.values()]);
        this.view.saved(place, true, files.map(({ path }) => path));
        done = true;
      } catch (error) {
        this.waiting = this.waiting.filter((wait) => !waits.includes(wait));
        await this.failed({ ...all[0], error, undo: false, count: all.length });
      }
    });
    return done;
  }

  private record(change: Done) {
    this.done.push(change);
    this.undone.length = 0;
  }

  /** Changes rows or columns of the table as it stood when `rows` were shown. */
  structure(edit: TableEdit, rows: Rows): Promise<void> {
    return this.enqueue(async () => {
      const at = { row: "row" in edit ? edit.row : 0, column: "column" in edit ? edit.column : 0 };
      try {
        // What was typed just before is in the file by now, so the rows are those shown.
        if (JSON.stringify(await readRows(this.host, this.place)) !== JSON.stringify(rows)) throw new CellConflict(this.place);
        const { previous, files, moves, ...place } = await saveCsv(this.host, this.place, { edit });
        this.record({ before: previous, after: place.note.source, files, moves });
        await this.took(place, files);
      } catch (error) {
        await this.failed({ at, value: "", error, undo: false, structure: true });
      }
    });
  }

  /** The file now holds `place`, whose rows may stand elsewhere: a cell opened before is looked for across it. */
  private async took(place: CellPlace, files: FileChange[] = []) {
    this.follow(place);
    this.known.add(place.note.revision);
    this.view.saved(place, true, files.map(({ path }) => path));
    const rows = await readRows(this.host, place);
    this.view.show(() => this.over(rows));
  }

  /** Takes back the last change made here, only while the file still holds it. */
  undo = (): Promise<void> => this.step(this.done, this.undone, true);
  /** Makes the change taken back last again, on the same condition. */
  redo = (): Promise<void> => this.step(this.undone, this.done, false);

  private step(from: Done[], to: Done[], undo: boolean): Promise<void> {
    return this.enqueue(async () => {
      const last = from.pop();
      if (!last) return;
      const { source } = this.place.note;
      const text = "at" in last ? last.text : last;
      const held = undo ? text.after : text.before;
      // While the file is as the change left it, every byte goes back, also the rows it added.
      if (!("at" in last) || source === held) {
        try {
          const { note, blockIndex } = this.place;
          if (note.source !== held) throw new CellConflict(this.place);
          const files = "at" in last || !last.moves?.length ? [] : await this.others(last.moves, last.files ?? [], held, undo);
          const { note: now } = await writeAll(this.host, note, undo ? text.before : text.after, files);
          await this.took({ blockIndex, note: now }, files);
          to.push(last);
          return;
        } catch (error) {
          const conflict = error instanceof CellConflict || (error as { kind?: string } | null)?.kind === "conflict";
          // The file changed meanwhile: one cell may still be there to put back, a whole table is not.
          if (!conflict || !("at" in last)) {
            if (!conflict) from.push(last);
            await this.failed({ at: { row: 0, column: 0 }, value: "", undo: true, structure: true,
              error: conflict ? new CellConflict(await follow(this.host, this.place).catch(() => null)) : error });
            return;
          }
        }
      }
      const [now, next] = undo ? [last.after, last.before] : [last.before, last.after];
      try {
        if (!sameCell(last.rows, await readRows(this.host, this.place), last.at)) throw new CellConflict(this.place);
        await this.save(last.at, now, next);
        to.push({ ...last, rows: await readRows(this.host, this.place) });
        this.view.show((rows) => this.over(put(rows, last.at, next)));
      } catch (error) {
        if (!(error instanceof CellConflict)) from.push(last);
        await this.failed({ at: last.at, value: next, error, undo: true });
      }
    });
  }

  /** The files beside this one after an Undo or a Redo: those written then get that text back, others that read it by now follow. */
  private async others(moves: CsvBlockEdit[], known: FileChange[], held: string, undo: boolean): Promise<FileChange[]> {
    const beside = await csvBeside(this.host, this.place.note.path);
    const back = known.map(({ path, before, after }): FileChange => {
      const [now, next] = undo ? [after, before] : [before, after];
      const file = beside.files.find((one) => one.path === path);
      if (file?.source !== now) {
        throw { kind: "failed", code: "changed", message: t("csv.othersChanged",
          "The formulas in {file} changed with it, and that file was edited since.", { file: path.slice(path.lastIndexOf("/") + 1) }) };
      }
      return { path, revision: file.revision, before: now, after: next };
    });
    const { plan, run } = runner(this.host, held, undefined, { ...beside, files: beside.files.filter(({ path }) => !known.some((one) => one.path === path)) });
    for (const move of undo ? [...moves].reverse().map(inverse) : moves) await run(move);
    return [...back, ...plan.files];
  }

  dismiss() {
    this.problems.clear();
    this.view.unsaved([]);
  }

  private async save(at: Position, before: string, value: string): Promise<string> {
    const from = this.place;
    const { previous, ...place } = await writeCell(this.host, from, at, before, value);
    if (previous !== from.note.source) this.steps.push({ before: from, after: { ...place, note: { ...place.note, source: previous } } });
    this.place = place;
    this.known.add(this.place.note.revision);
    if (this.problems.delete(key(at))) this.view.unsaved([...this.problems.values()]);
    this.view.saved(this.place, true);
    return previous;
  }

  /** Shows what the file holds again, and keeps saying what was not saved until that cell is. */
  private async failed(what: Unsaved) {
    this.problems.set(key(what.at), what);
    this.view.unsaved([...this.problems.values()]);
    const latest = what.error instanceof CellConflict ? what.error.place : await follow(this.host, this.place).catch(() => null);
    const place = latest ?? this.place;
    const rows = await readRows(this.host, place).catch(() => null);
    if (!rows) return;
    if (place.note.revision !== this.place.note.revision) {
      this.follow(place);
      this.known.add(place.note.revision);
      this.view.saved(place, false);
    }
    this.view.show(() => this.over(rows));
  }

  private follow(place: CellPlace) {
    this.steps.push({ before: this.place, after: place });
    this.place = place;
  }

  private enqueue(job: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(job).catch(() => undefined);
    return this.queue;
  }
}

const key = (at: Position) => `${at.row}:${at.column}`;

/** What a formula would come to in the cell `at`, worked out as a saved one is; nothing is written. */
export async function tryFormula(host: CellHost, place: CellPlace, at: Position, value: string): Promise<string> {
  const { source } = await planCsv(host, place, { cells: [{ at, value }] });
  const next = { ...place, note: { ...place.note, source } };
  const rows = await readRows(host, next);
  const computed = place.blockIndex === undefined ? await fileValues(host, place.note.path, source, rows) : await host.csvBlock(source, place.blockIndex);
  if ("error" in computed) throw { kind: "failed", code: "invalid_sheet", message: computed.error };
  return computed.values[at.row]?.[at.column] ?? "";
}
