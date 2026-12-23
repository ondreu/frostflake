// What is selected in the grid, as a spreadsheet does it: one active cell that
// stays while Shift or a drag moves the other corner, whole columns and rows,
// and further blocks added with Ctrl. No React here, so `node --test` runs it.
import { inRange, jumpEdge, jumpFocus, moveFocus, normalizeRange, rangeCells, usedBounds, type Bounds, type GridRange, type Position } from "./grid-parity.ts";

export type SelectionKind = "cells" | "columns" | "rows" | "all";
export type GridSelection = {
  /** Typing goes here. */
  active: Position;
  /** The corner that Shift, a drag and the arrow keys with Shift move. */
  extent: Position;
  kind: SelectionKind;
  /** Blocks chosen before the current one with Ctrl. */
  extra: GridRange[];
};

export const cellSelection = (at: Position, extra: GridRange[] = []): GridSelection => ({ active: at, extent: at, kind: "cells", extra });

/** The current block. Whole columns and rows reach as far as the used cells, or as the chosen ones. */
export function selectionRange({ active, extent, kind }: GridSelection, used: Bounds): GridRange {
  const range = normalizeRange(active, extent);
  if (kind === "columns" || kind === "all") { range.top = 0; range.bottom = used.rows - 1; }
  if (kind === "rows" || kind === "all") { range.left = 0; range.right = used.columns - 1; }
  return range;
}

/** A click on a column letter, a row number or the corner (`index` null). */
export function selectLine(from: GridSelection, kind: Exclude<SelectionKind, "cells">, index: number, mode: "new" | "extend" | "add", used: Bounds): GridSelection {
  const at = (value: number): Position => kind === "columns" ? { row: 0, column: value } : { row: value, column: 0 };
  const line = (value: Position) => kind === "columns" ? value.column : value.row;
  if (kind === "all") return { ...cellSelection({ row: 0, column: 0 }), kind };
  if (mode === "extend") {
    // Shift goes on from where the last click was, a line or a cell.
    return { active: at(line(from.active)), extent: at(index), kind, extra: from.extra };
  }
  return { active: at(index), extent: at(index), kind, extra: mode === "add" ? [...from.extra, selectionRange(from, used)] : [] };
}

/** Every selected cell once, also where blocks overlap. */
export function selectedCells(ranges: GridRange[]): Position[] {
  if (ranges.length === 1) return rangeCells(ranges[0]);
  return ranges.flatMap((range, index) => rangeCells(range).filter((at) => !ranges.slice(0, index).some((earlier) => inRange(at, earlier))));
}

/** Where a fill dragged to `to` ends: straight down, up, left or right, whichever way it went further. */
export function fillTarget(source: GridRange, to: Position): Position | null {
  const rows = to.row > source.bottom ? to.row - source.bottom : Math.min(0, to.row - source.top);
  const columns = to.column > source.right ? to.column - source.right : Math.min(0, to.column - source.left);
  if (!rows && !columns) return null;
  return Math.abs(rows) >= Math.abs(columns) ? { row: to.row, column: source.left } : { row: source.top, column: to.column };
}

/**
 * Where a drag holds the selection when a pointer at `x`, `y` in the cell `at` is on its outline, null anywhere else.
 * The outline is taken from both sides, so the cell under the pointer may be the one beside the selection.
 */
export function selectionGrip(at: Position, range: GridRange, box: { width: number; height: number }, x: number, y: number, slack = 5): Position | null {
  if (at.row < range.top - 1 || at.row > range.bottom + 1 || at.column < range.left - 1 || at.column > range.right + 1) return null;
  if ((at.row < range.top && y < box.height - slack) || (at.row > range.bottom && y > slack)
    || (at.column < range.left && x < box.width - slack) || (at.column > range.right && x > slack)) return null;
  if (inRange(at, range) && !((at.row === range.top && y <= slack) || (at.row === range.bottom && y >= box.height - slack)
    || (at.column === range.left && x <= slack) || (at.column === range.right && x >= box.width - slack))) return null;
  return { row: Math.max(range.top, Math.min(range.bottom, at.row)), column: Math.max(range.left, Math.min(range.right, at.column)) };
}

export type TotalPlan = {
  /** The cells to add, as `B2:B5` ranges for a formula and to keep the total out of them. */
  ranges: GridRange[];
  /** An empty cell to offer first. */
  offer: Position;
};

/** The numbers a total adds: the selected blocks, or the active cell's whole column down to its last filled cell. */
export function totalPlan(rows: string[][], selection: GridSelection): TotalPlan {
  const used = usedBounds(rows);
  const filled = (row: number, column: number) => !!rows[row]?.[column]?.trim();
  const range = selectionRange(selection, used);
  const single = range.top === range.bottom && range.left === range.right && !selection.extra.length;
  const wanted = single ? [{ ...range, top: 0, bottom: used.rows - 1 }] : [...selection.extra, range];
  const ranges = wanted.map((one) => {
    const next = { ...one };
    // Names are not numbers, and empty cells at the end are where a total goes.
    if (next.top === 0 && next.bottom > 0) next.top = 1;
    while (next.bottom > next.top && !Array.from({ length: next.right - next.left + 1 }, (_, i) => next.left + i)
      .some((column) => filled(next.bottom, column))) next.bottom -= 1;
    return next;
  });
  const last = ranges[ranges.length - 1];
  const across = last.top === last.bottom && last.right > last.left;
  const offer = across ? { row: last.top, column: last.right + 1 } : { row: last.bottom + 1, column: last.left };
  while (filled(offer.row, offer.column) || ranges.some((one) => inRange(offer, one))) {
    if (across) offer.column += 1; else offer.row += 1;
  }
  return { ranges, offer };
}

/** Where a key leads from `at`: one cell, to the end of the filled ones with Ctrl, or a page. `limit` is how far it may go. */
export function travelCells(rows: string[][], at: Position, key: string, { shift, ctrl, page }: { shift: boolean; ctrl: boolean; page: number }, limit: Bounds): Position | null {
  if (ctrl && (key === "Home" || key === "End")) return jumpFocus(key, usedBounds(rows));
  if (key === "End") return { row: at.row, column: usedBounds(rows).columns - 1 };
  if (key === "PageUp" || key === "PageDown") {
    return { row: Math.max(0, Math.min(limit.rows - 1, at.row + Math.max(1, page) * (key === "PageUp" ? -1 : 1))), column: at.column };
  }
  return (ctrl ? jumpEdge(rows, at, key) : null) ?? moveFocus(at, key, { shift }, limit);
}

/** What is pasted, repeated over a larger selection that it fits into a whole number of times. */
export function tilePasted(pasted: string[][], block: GridRange): string[][] {
  const [rows, columns] = [block.bottom - block.top + 1, block.right - block.left + 1];
  const width = pasted[0]?.length ?? 0;
  if (!width || pasted.some((line) => line.length !== width) || rows % pasted.length || columns % width
    || (rows === pasted.length && columns === width)) return pasted;
  return Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, column) => pasted[row % pasted.length][column % width]));
}
