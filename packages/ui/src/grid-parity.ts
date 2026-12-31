// Spreadsheet interaction model for the full-tab Markdown grid. No React and no
// host calls: the same functions run in unit tests, on web and on desktop.
// A Markdown table's row 0 is the header and is never reordered or filtered out.

export type Position = { row: number; column: number };
export type GridRange = { top: number; left: number; bottom: number; right: number };
export type SortDirection = "ascending" | "descending";
export type FilterMode = "contains" | "equals" | "greater" | "less";
export type View = {
  sort: { column: number; direction: SortDirection } | null;
  filter: { column: number; mode: FilterMode; query: string } | null;
};
/** A filter column of -1 means the query searches every cell in the row. */
export type Bounds = { rows: number; columns: number };

export const emptyView: View = { sort: null, filter: null };

/** A rectangle from two cells, in table coordinates, with the header allowed. */
export function normalizeRange(anchor: Position, focus: Position): GridRange {
  return {
    top: Math.min(anchor.row, focus.row), bottom: Math.max(anchor.row, focus.row),
    left: Math.min(anchor.column, focus.column), right: Math.max(anchor.column, focus.column),
  };
}

export function inRange(at: Position, range: GridRange): boolean {
  return at.row >= range.top && at.row <= range.bottom
    && at.column >= range.left && at.column <= range.right;
}

export function rangeCells(range: GridRange): Position[] {
  const cells: Position[] = [];
  for (let row = range.top; row <= range.bottom; row += 1) {
    for (let column = range.left; column <= range.right; column += 1) cells.push({ row, column });
  }
  return cells;
}

/** The last used row/column, so Ctrl+arrows jump to data rather than a blank edge. */
export function usedBounds(rows: string[][]): Bounds {
  let columns = 0;
  for (const row of rows) columns = Math.max(columns, row.length);
  return { rows: Math.max(1, rows.length), columns: Math.max(1, columns) };
}

/** Parse a cell as a number, accepting space-thousands and comma decimals. */
export function numeric(value: string): number | null {
  const trimmed = value.trim().replace(/[\u00a0\u202f\u2009]/g, "");
  if (!trimmed) return null;
  const plain = trimmed.replace(/ (?=\d)/g, "").replace(",", ".");
  if (!/^[-+]?\d+(?:\.\d+)?$/.test(plain)) return null;
  const parsed = Number(plain);
  return Number.isFinite(parsed) ? parsed : null;
}

/** The marks that the formula engine reads as money (`CURRENCIES` in `pkm-formula`). */
export const CURRENCIES = ["$", "€", "£", "¥", "₹", "₽", "₺", "₴", "₩", "₪", "Kč", "zł", "Ft", "kr", "CHF", "USD", "EUR", "GBP", "CZK", "PLN",
  "HUF", "SEK", "NOK", "DKK", "JPY", "CNY", "INR", "AUD", "CAD"];
const MARK = CURRENCIES.map((mark) => mark.replace("$", "\\$")).join("|");
const MONEY = new RegExp(`^([-+]?)(?:(?:${MARK})\\s*(\\d[^A-Za-z]*)|(\\d[^A-Za-z]*?)\\s*(?:${MARK}))$`);

/** A number, a percentage or an amount of money, as a formula counts it. */
export function amount(value: string): number | null {
  const text = value.trim();
  const share = /^(.*\d)\s*%$/.exec(text);
  if (share) {
    const number = numeric(share[1]);
    return number === null ? null : number / 100;
  }
  const [, sign, after, before] = MONEY.exec(text) ?? [];
  const digits = after ?? before;
  // `$1,234` is a thousand; money has no third decimal.
  if (digits !== undefined) return numeric(sign + digits.trim().replace(/,(?=\d{3}(?!\d))/g, ""));
  return numeric(/^[-+]?\d{1,3}(?:,\d{3})+\.\d+$/.test(text) ? text.replaceAll(",", "") : text);
}

/** Stable, numeric-aware comparison. Equal values keep their original order. */
export function compareCells(a: string, b: string): number {
  const left = amount(a);
  const right = amount(b);
  if (left !== null && right !== null) return left === right ? 0 : left < right ? -1 : 1;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

/** Original row indices in view order: the header first, then data rows. */
export function displayedOrder(rows: string[][], view: View): number[] {
  const indices = rows.map((_, index) => index).slice(1);
  const filter = view.filter;
  const kept = filter ? indices.filter((index) => filter.column < 0
    ? (rows[index] ?? []).some((cell) => matches(cell, filter))
    : matches(rows[index]?.[filter.column] ?? "", filter)) : indices;
  const sort = view.sort;
  if (!sort) return [0, ...kept];
  const direction = sort.direction === "descending" ? -1 : 1;
  const sorted = [...kept].sort((left, right) => {
    const result = compareCells(rows[left]?.[sort.column] ?? "", rows[right]?.[sort.column] ?? "");
    return result === 0 ? left - right : result * direction;
  });
  return [0, ...sorted];
}

/** The row a sorted or filtered view keeps active: a hidden one gives way to the next one shown, or to the last. */
export function shownRow(shown: readonly number[], row: number): number {
  if (shown.includes(row)) return row;
  const below = shown.filter((index) => index > row);
  return below.length ? Math.min(...below) : Math.max(0, ...shown);
}

/** Does a change on the rows as they are shown, from the row `top` of the table, and gives its cells back in table rows. */
export function onShownRows<T extends Position>(rows: string[][], shown: readonly number[], top: number,
  change: (rows: string[][], top: number) => T[]): T[] {
  const at = shown.indexOf(top);
  if (at < 0) return [];
  return change(shown.map((index) => rows[index] ?? []), at).map((cell) => ({ ...cell, row: shown[cell.row] }));
}

export function matches(value: string, filter: { mode: FilterMode; query: string }): boolean {
  const query = filter.query.trim().toLocaleLowerCase();
  if (!query) return true;
  const cell = value.toLocaleLowerCase();
  if (filter.mode === "contains") return cell.includes(query);
  if (filter.mode === "equals") return cell === query;
  const left = amount(value);
  const right = amount(query);
  if (left !== null && right !== null) return filter.mode === "greater" ? left > right : left < right;
  const compared = compareCells(value, query);
  return filter.mode === "greater" ? compared > 0 : compared < 0;
}

export type Stat = "sum" | "average" | "count" | "min" | "max";

/** Values of one column over the given original row indices (header excluded). */
export function columnValues(rows: string[][], indices: number[], column: number): string[] {
  return indices.filter((index) => index > 0).map((index) => rows[index]?.[column] ?? "").filter((value) => value.trim() !== "");
}

/** Values of a range, header included only when the selection actually covers it. */
export function rangeValues(rows: string[][], range: GridRange): string[] {
  return rangeCells(range).map((at) => rows[at.row]?.[at.column] ?? "").filter((value) => value.trim() !== "");
}

/** One-time calculation. A plain display string, never written as a formula. */
export function calculate(values: string[], stat: Stat): string {
  if (stat === "count") return String(values.length);
  const numbers = values.map(amount).filter((value): value is number => value !== null);
  if (!numbers.length) return "";
  if (stat === "min") return format(Math.min(...numbers));
  if (stat === "max") return format(Math.max(...numbers));
  const total = numbers.reduce((sum, value) => sum + value, 0);
  return format(stat === "average" ? total / numbers.length : total);
}

function format(value: number): string {
  return String(Math.round(value * 1e6) / 1e6);
}

/** Unescape pipes for the cell bar; Markdown cells store a literal pipe as `\|`. */
export function unescapeCell(value: string): string {
  return value.replace(/\\\|/g, "|");
}

/** Escape literal pipes before writing a cell, without doubling existing escapes. */
export function escapeCell(value: string): string {
  const placeholder = "\u0000";
  return value.replace(/\\\|/g, placeholder).replace(/\|/g, "\\|").replaceAll(placeholder, "\\|");
}

/** TSV as spreadsheets write it: tabs between fields, CRLF between rows, quotes when needed. */
export function toTsv(rows: string[][]): string {
  const last = rows[rows.length - 1];
  // A line end after the last row ends that row: an empty one needs its own to be there.
  const end = last?.length === 1 && unescapeCell(last[0]) === "" ? "\r\n" : "";
  return rows.map((row) => row.map((field) => {
    const text = unescapeCell(field);
    return /[\t\r\n"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  }).join("\t")).join("\r\n") + end;
}

/** Parse pasted TSV (including quoted fields) into cells. An empty line is a row, so every row below it keeps its place. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const input = text.replace(/^\uFEFF/, "");
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') { field += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === "\t") { row.push(field); field = ""; }
    else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") field += char;
  }
  row.push(field);
  // What follows the last line end is no row.
  if (row.length > 1 || row[0] !== "") rows.push(row);
  return rows;
}

/** Cells a pasted block would write, clipped to the existing table. `empties`: an empty cell empties the one it goes to. */
export function pasteCells(target: Bounds, at: Position, pasted: string[][], empties = false): Position[] {
  const cells: Position[] = [];
  pasted.forEach((line, rowOffset) => {
    const row = at.row + rowOffset;
    if (row >= target.rows) return;
    line.forEach((value, columnOffset) => {
      const column = at.column + columnOffset;
      if (column < target.columns && (empties || value !== "")) cells.push({ row, column });
    });
  });
  return cells;
}

/** A key press that moves the active cell; Shift extends the range instead. */
export function moveFocus(at: Position, key: string, mods: { shift: boolean }, bounds: Bounds): Position | null {
  const lastRow = Math.max(0, bounds.rows - 1);
  const lastColumn = Math.max(0, bounds.columns - 1);
  const clamp = (row: number, column: number): Position => ({
    row: Math.max(0, Math.min(lastRow, row)), column: Math.max(0, Math.min(lastColumn, column)),
  });
  if (key === "Home") return clamp(at.row, 0);
  if (key === "End") return clamp(at.row, lastColumn);
  if (key === "Tab") return clamp(at.row, at.column + (mods.shift ? -1 : 1));
  if (key === "Enter") return clamp(at.row + (mods.shift ? -1 : 1), at.column);
  const steps: Record<string, [number, number]> = {
    ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0],
  };
  const step = steps[key];
  if (!step) return null;
  return clamp(at.row + step[0], at.column + step[1]);
}

/**
 * Ctrl/Cmd+arrow: to the end of the filled cells ahead, else to the next filled
 * cell, else to the edge of the data. Empty cells past the data are never the goal.
 */
export function jumpEdge(rows: string[][], at: Position, key: string): Position | null {
  const steps: Record<string, [number, number]> = {
    ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0],
  };
  const step = steps[key];
  if (!step) return null;
  const used = usedBounds(rows);
  const vertical = step[0] !== 0;
  const by = step[0] + step[1];
  const from = vertical ? at.row : at.column;
  const last = by < 0 ? 0 : (vertical ? used.rows : used.columns) - 1;
  const filled = (index: number) => (vertical ? rows[index]?.[at.column] : rows[at.row]?.[index])?.trim() ? true : false;
  const inside = (index: number) => by < 0 ? index >= last : index <= last;
  if (!inside(from + by)) return at;
  let next = from + by;
  if (filled(from) && filled(next)) while (inside(next + by) && filled(next + by)) next += by;
  else while (inside(next + by) && !filled(next)) next += by;
  return vertical ? { row: next, column: at.column } : { row: at.row, column: next };
}

/** Ctrl/Cmd+Home/End go to the first/last used cell, not just the row edge. */
export function jumpFocus(key: "Home" | "End", bounds: Bounds): Position {
  return key === "Home" ? { row: 0, column: 0 } : { row: bounds.rows - 1, column: bounds.columns - 1 };
}

/** Keyboard commands handled by the grid itself, before the editor sees them. */
export function gridCommand(key: string, mods: { ctrl: boolean; meta: boolean; shift: boolean }): "undo" | "redo" | null {
  if (!(mods.ctrl || mods.meta)) return null;
  const name = key.toLowerCase();
  if (name === "z") return mods.shift ? "redo" : "undo";
  if (name === "y") return "redo";
  return null;
}

export * from "./grid-conditional.ts";
