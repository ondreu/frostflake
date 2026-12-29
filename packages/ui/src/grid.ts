// Sheet helpers without React. Self-contained so `node --test` runs it.
import { linkTarget } from "./link-name.ts";
import { GRID_MAX_COLUMNS, GRID_MAX_ROWS } from "./grid-growth.ts";
import { numeric } from "./grid-parity.ts";

/** Whether a path is a sheet (a CSV or TSV file) the grid shows; the core detects the delimiter. */
export function isSheet(path: string): boolean {
  return /\.(csv|tsv)$/i.test(path);
}

/** A column's letter name, as spreadsheets show it: A to Z, then AA. */
export function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

/** Locate the next in-note cell without losing its existing contents. */
export function nextInNoteCell(rows: string[][], at: { row: number; column: number }, key: "Tab" | "Enter", shift: boolean):
  { row: number; column: number; draft: string; insertRow: boolean } | null {
  const width = rows[0]?.length ?? 0;
  if (!width || !rows[at.row] || at.column < 0 || at.column >= width) return null;
  const index = at.row * width + at.column + (key === "Tab" ? (shift ? -1 : 1) : (shift ? -width : width));
  if (index < 0) return null;
  const row = Math.floor(index / width);
  const column = index % width;
  if (row > rows.length) return null;
  return { row, column, draft: rows[row]?.[column] ?? "", insertRow: row === rows.length };
}

/** Markdown stores an equals-prefixed cell literally; calculations belong in CSV. */
export function needsCsvForFormula(draft: string): boolean {
  return draft.startsWith("=");
}

/** Resolve a table after it changes or moves; never guess among equal hashes. */
export function tableTabIndex(tables: { start: number; hash: string }[], selected: { start: number; hash: string }): number {
  const exact = tables.findIndex((table) => table.start === selected.start && table.hash === selected.hash);
  if (exact >= 0) return exact;
  const matches = tables.map((table, index) => table.hash === selected.hash ? index : -1).filter((index) => index >= 0);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) return -1;
  return tables.findIndex((table) => table.start === selected.start);
}


/** Markdown tables keep plain text; formulas only evaluate in CSV/TSV sheets. */
export type GridSuggestion = {
  label: string;
  detail?: string;
  insert: string;
  from: number;
  to: number;
  /** Picking a used column value also commits the cell, as in a spreadsheet. */
  commits?: boolean;
};
export type GridSuggestContext = {
  paths: string[];
  tags: string[];
  columnValues: string[];
};

const MAX_SUGGESTIONS = 40;

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/**
 * Suggestions under the cell editor: notes after `[[`, vault tags after `#`,
 * and values already used in the column (Alt+Down lists them all).
 */
export function suggestGrid(value: string, caret: number, context: GridSuggestContext, forced = false): GridSuggestion[] {
  const at = Math.max(0, Math.min(caret, value.length));
  const before = value.slice(0, at);
  const link = /\[\[([^\[\]|#^]*)$/.exec(before);
  if (link) {
    const query = link[1]!.toLowerCase();
    const from = at - link[1]!.length - 2;
    const to = value.startsWith("]]", at) ? at + 2 : at;
    const scored = context.paths.map((path) => {
      const text = path.replace(/\.md$/i, "");
      const base = text.split("/").pop() ?? text;
      const lower = text.toLowerCase();
      const name = base.toLowerCase();
      if (query && !lower.includes(query) && !name.includes(query)) return null;
      const rank = !query ? 0 : name.startsWith(query) ? 0 : lower.startsWith(query) ? 1 : name.includes(query) ? 2 : 3;
      return { path: text, base, rank };
    }).filter((item): item is { path: string; base: string; rank: number } => item !== null)
      .sort((a, b) => a.rank - b.rank || a.path.localeCompare(b.path));
    return scored.slice(0, MAX_SUGGESTIONS).map(({ path, base }) => {
      const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : undefined;
      return { label: base, detail: folder, insert: `[[${linkTarget(/\.[^./]+$/.test(path) ? path : `${path}.md`, context.paths)}]]`, from, to };
    });
  }
  const tagMatch = /(^|\s)#([^\s#]*)$/.exec(before);
  if (tagMatch) {
    const query = tagMatch[2]!.toLowerCase();
    const from = at - tagMatch[2]!.length - 1;
    return unique(context.tags.map((tag) => tag.startsWith("#") ? tag : `#${tag}`))
      .filter((tag) => tag.slice(1).toLowerCase().includes(query))
      .slice(0, MAX_SUGGESTIONS)
      .map((tag) => ({ label: tag, insert: `${tag} `, from, to: at }));
  }
  const values = unique(context.columnValues.filter((item) => item.trim() !== ""));
  if (forced) {
    return values.slice(0, MAX_SUGGESTIONS).map((item) => ({
      label: item, insert: item, from: 0, to: value.length, commits: true,
    }));
  }
  const typed = value.trim().toLowerCase();
  // Enter picks the first one: a typed 2 must not become the 20 above it, nor a formula another one.
  if (!typed || typed.startsWith("=") || numeric(typed) !== null) return [];
  return values
    .filter((item) => item.toLowerCase().startsWith(typed) && item.toLowerCase() !== typed)
    .slice(0, MAX_SUGGESTIONS)
    .map((item) => ({ label: item, insert: item, from: 0, to: value.length, commits: true }));
}

/** Apply a picked suggestion to the editor value. */
export function acceptSuggestion(value: string, item: Pick<GridSuggestion, "insert" | "from" | "to">): string {
  return value.slice(0, item.from) + item.insert + value.slice(item.to);
}

/** The furthest cell the user has reached in the flat grid (by keyboard, click or scrolling). */
export type GridReach = { row: number; column: number };
export const GRID_COLUMN_WIDTH = 120;

/** Keep a column at the far edge so a viewport that fits exactly can still scroll. */
export function gridViewportColumns(width: number, columnWidths: Readonly<Record<number, number>>): number {
  if (width <= 0) return 0;
  let columns = 0;
  for (let remaining = width; remaining >= 0 && columns < GRID_MAX_COLUMNS; columns += 1) {
    remaining -= columnWidths[columns] ?? GRID_COLUMN_WIDTH;
  }
  return columns;
}

/** Keep a row at the far edge so a viewport that fits exactly can still scroll. */
export function gridViewportRows(height: number, rowHeight: number): number {
  return rowHeight > 0 ? Math.min(GRID_MAX_ROWS, Math.max(0, Math.floor(height / rowHeight) + 1)) : 0;
}

/**
 * Spreadsheet cells shown in the flat grid: the used range plus empty space
 * around it, and always a margin past the furthest cell reached, so moving
 * or scrolling on never meets an edge. The growth limits are only a guard.
 */
export function gridDisplayShape(rows: string[][], viewActive: boolean, reach: GridReach = { row: 0, column: 0 }): { rows: number; columns: number } {
  let width = 0;
  for (const row of rows) width = Math.max(width, row.length);
  if (viewActive) return { rows: Math.max(1, rows.length), columns: Math.max(1, width) };
  return {
    rows: Math.min(GRID_MAX_ROWS, Math.max(30, rows.length + 12, reach.row + 13)),
    columns: Math.min(GRID_MAX_COLUMNS, Math.max(8, width + 6, reach.column + 7)),
  };
}

/** Rows and columns added at once when a scroll comes near the grid's edge. */
export const GRID_SCROLL_STEP = { rows: 50, columns: 10 };

/** The reach after a scroll: near the bottom or right edge, the grid grows by a step. */
export function reachAfterScroll(reach: GridReach, shape: { rows: number; columns: number },
  scroll: { top: number; left: number; height: number; width: number; scrollHeight: number; scrollWidth: number }, slack = 240): GridReach {
  const bottom = scroll.top + scroll.height >= scroll.scrollHeight - slack;
  const right = scroll.left + scroll.width >= scroll.scrollWidth - slack;
  const row = bottom ? Math.max(reach.row, Math.min(GRID_MAX_ROWS, shape.rows + GRID_SCROLL_STEP.rows) - 13) : reach.row;
  const column = right ? Math.max(reach.column, Math.min(GRID_MAX_COLUMNS, shape.columns + GRID_SCROLL_STEP.columns) - 7) : reach.column;
  return row === reach.row && column === reach.column ? reach : { row, column };
}

/** Cells longer than this open in the pop-out editor instead of the one-line bar. */
export const LONG_CELL_POPOUT_CHARS = 48;

/**
 * Whether editing this cell should use the pop-out editor adapted from
 * markdown-spreadsheets' growing cell editor: a value too long for the
 * column, or a pasted line break that would shear a Markdown table row.
 */
export function isLongCell(value: string, limit = LONG_CELL_POPOUT_CHARS): boolean {
  const text = value ?? "";
  return text.length > limit || /[\r\n]/.test(text);
}

/** A cell is one line of Markdown, so a pasted line break becomes a space. */
export function flattenCellText(value: string): string {
  return value.replace(/\s*[\r\n]+\s*/g, " ");
}

/** Textarea rows for the pop-out editor, growing with the text and capped. */
export function popoutEditorRows(value: string, perRow = 52): number {
  const lines = Math.max(1, Math.ceil((value ?? "").length / Math.max(1, perRow)));
  return Math.max(3, Math.min(12, lines + 1));
}
