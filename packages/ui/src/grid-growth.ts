import type { Position } from "./grid-parity.ts";
import type { TableEdit } from "./host";

/** The same practical limits used by the source spreadsheet plugin. */
export const GRID_MAX_ROWS = 2000;
export const GRID_MAX_COLUMNS = 128;
export type GridWrite = { at: Position; value: string };
type GridShape = { rows: number; columns: number };
type BytePatch = { startByte: number; endByte: number; replacement: string };
type TablePlanner = (source: string, range: { start: number; end: number }, edit: TableEdit) => Promise<BytePatch | null>;
/** The byte ranges of the table's cells (header first) in `source`, for the table starting at `start`. */
type TableCells = (source: string, start: number) => Promise<{ start: number; end: number }[][] | null>;
type CellWrite = { row: number; column: number; value: string };

/** Plan the structural steps before the cell writes, without mutating the note. */
export function gridGrowthEdits(shape: GridShape, cells: GridWrite[]): TableEdit[] {
  if (!Number.isInteger(shape.rows) || !Number.isInteger(shape.columns) || shape.rows < 1 || shape.columns < 1
      || shape.rows > GRID_MAX_ROWS || shape.columns > GRID_MAX_COLUMNS) throw new RangeError("Invalid table shape");
  const seen = new Set<string>();
  for (const { at } of cells) {
    if (!Number.isInteger(at.row) || !Number.isInteger(at.column) || at.row < 0 || at.column < 0
        || at.row >= GRID_MAX_ROWS || at.column >= GRID_MAX_COLUMNS) throw new RangeError("Cell is outside the grid");
    const key = `${at.row}:${at.column}`;
    if (seen.has(key)) throw new RangeError("Duplicate cell");
    seen.add(key);
  }
  // Pasting empty cells outside the used area must not create a larger table.
  const writes = cells.filter(({ at, value }) => value.trim() !== "" || (at.row < shape.rows && at.column < shape.columns));
  if (!writes.length) return [];
  let wantedRows = shape.rows;
  let wantedColumns = shape.columns;
  for (const { at } of writes) {
    wantedRows = Math.max(wantedRows, at.row + 1);
    wantedColumns = Math.max(wantedColumns, at.column + 1);
  }
  const edits: TableEdit[] = [];
  for (let column = shape.columns; column < wantedColumns; column++) edits.push({ op: "insert_column", column });
  for (let row = shape.rows; row < wantedRows; row++) edits.push({ op: "insert_row", row });
  // Cell text is the stored (escaped) form, as the grid writes it in place;
  // planExpandedTable writes it byte for byte, like an ordinary cell edit.
  for (const { at, value } of writes) edits.push({ op: "set_cell", row: at.row, column: at.column, value });
  return edits;
}

/** Compose core-planned edits into one table patch; no intermediate write reaches storage. */
export async function planExpandedTable(source: string, range: { start: number; end: number }, shape: GridShape,
  cells: GridWrite[], plan: TablePlanner, cellsOf: TableCells): Promise<BytePatch | null> {
  const edits = gridGrowthEdits(shape, cells);
  if (!edits.length) return null;
  const encoder = new TextEncoder();
  // Offsets count a leading BOM: keep it in every decoded string.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let bytes = encoder.encode(source);
  if (!Number.isInteger(range.start) || !Number.isInteger(range.end) || range.start < 0 || range.end < range.start || range.end > bytes.length) {
    throw new RangeError("Invalid table range");
  }
  // Every boundary must be a UTF-8 character boundary.
  decoder.decode(bytes.subarray(0, range.start));
  decoder.decode(bytes.subarray(range.start, range.end));
  decoder.decode(bytes.subarray(range.end));
  let end = range.end;
  const writes: CellWrite[] = [];
  for (const edit of edits) {
    if (edit.op === "set_cell") {
      writes.push({ row: edit.row, column: edit.column, value: edit.value });
      continue;
    }
    const patch = await plan(decoder.decode(bytes), { start: range.start, end }, edit);
    if (!patch) throw new Error("Table growth was refused");
    if (!Number.isInteger(patch.startByte) || !Number.isInteger(patch.endByte) || patch.startByte < range.start
        || patch.endByte < patch.startByte || patch.endByte > end) throw new RangeError("Table planner returned an out-of-range patch");
    const replacement = encoder.encode(patch.replacement);
    const next = new Uint8Array(bytes.length - (patch.endByte - patch.startByte) + replacement.length);
    next.set(bytes.subarray(0, patch.startByte));
    next.set(replacement, patch.startByte);
    next.set(bytes.subarray(patch.endByte), patch.startByte + replacement.length);
    end += replacement.length - (patch.endByte - patch.startByte);
    bytes = next;
  }
  // Write the cells literally into the grown table, last cell first so the
  // earlier ranges stay valid.
  const table = await cellsOf(decoder.decode(bytes), range.start);
  if (!table) throw new Error("Table growth was refused");
  const targets = writes.map((write) => {
    const cell = table[write.row]?.[write.column];
    if (!cell || cell.start < range.start || cell.end > end || cell.end < cell.start) throw new RangeError("Cell is outside the grown table");
    let { start, end: stop } = cell;
    // An empty cell is "| |": write after the space, as an in-place edit does.
    if (start === stop && bytes[start] === 0x20) { start += 1; stop += 1; }
    return { start, end: stop, value: encoder.encode(write.value) };
  }).sort((a, b) => b.start - a.start);
  for (const target of targets) {
    const next = new Uint8Array(bytes.length - (target.end - target.start) + target.value.length);
    next.set(bytes.subarray(0, target.start));
    next.set(target.value, target.start);
    next.set(bytes.subarray(target.end), target.start + target.value.length);
    end += target.value.length - (target.end - target.start);
    bytes = next;
  }
  const replacement = decoder.decode(bytes.subarray(range.start, end));
  return { startByte: range.start, endByte: range.end, replacement };
}
