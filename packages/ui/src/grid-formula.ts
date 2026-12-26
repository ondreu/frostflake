// What a spreadsheet does with the references in a formula while the user
// works: shifts them in a filled or copied cell, lets them follow a moved
// block, writes the one under the pointer, and says which function takes
// what. Rows and columns that move are the core's (pkm-formula's rewrite).
// No React here, so `node --test` runs it.
import type { DraggedCells } from "./host.ts";
import { FORMULA_FUNCTIONS } from "./formula-functions.ts";
import { columnName, type GridSuggestion } from "./grid.ts";
import { inRange, normalizeRange, type GridRange, type Position } from "./grid-parity.ts";

const REF_ERROR = "#REF!";

/** A cell, or a whole column (`row` is null), as it stands in a formula. */
type Corner = { row: number | null; column: number;
  /** Written with `$`: a copied formula reads the same column or row. */
  fixedColumn?: boolean; fixedRow?: boolean };
/** One reference in a formula and where its text is, without a sheet's name before it. */
export type FormulaReference = { start: number; end: number; from: Corner; to: Corner; otherSheet: boolean };

export const isFormula = (value: string) => value.startsWith("=");

function columnIndex(letters: string): number {
  let index = 0;
  for (const letter of letters.toUpperCase()) index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

/** Strings, `[Header]`, 'Sheet'!, then a name with what follows it. Each alternative takes its token whole, so nothing inside one is read as a reference. */
export const FORMULA_TOKEN = /"(?:""|[^"])*"?|\[(?:\]\]|[^\]])*\]?|('(?:''|[^'])*'|[\p{L}][\p{L}\p{N}_.]*)\s*!\s*|[\p{L}$][\p{L}\p{N}_.$]*|\d+(?:\.\d+)?|[^]/gu;
const CELL = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d*)$/;
const COLUMN = /^(\$?)([A-Za-z]{1,3})$/;

function corner(match: RegExpExecArray): Corner {
  const [, fixedColumn, letters, fixedRow, row] = match;
  return { row: row === undefined ? null : Number(row) - 1, column: columnIndex(letters),
    ...(fixedColumn && { fixedColumn: true }), ...(fixedRow && { fixedRow: true }) };
}

/** The formula with the brackets that are still open closed at its end, as a spreadsheet enters it. */
export function closeFormula(value: string): string {
  if (!isFormula(value)) return value;
  let open = 0;
  for (const [text] of value.matchAll(FORMULA_TOKEN)) {
    if (text === "(") open += 1;
    else if (text === ")") open -= 1;
    // A bracket too many, or an unfinished text or name: what was meant is not known.
    if (open < 0 || (text[0] === '"' && !/^"(?:""|[^"])*"$/.test(text)) || (text[0] === "[" && !/^\[(?:\]\]|[^\]])*\]$/.test(text)) || text === "'") return value;
  }
  return value + ")".repeat(open);
}

/** Every reference of a formula, in order. */
export function formulaReferences(formula: string): FormulaReference[] {
  if (!isFormula(formula)) return [];
  const tokens = [...formula.matchAll(FORMULA_TOKEN)].filter(([text]) => text.trim() !== "")
    .map((match) => ({ text: match[0], start: match.index, end: match.index + match[0].length, sheet: match[1] !== undefined }));
  const found: FormulaReference[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    // A name before a bracket is a function.
    if (tokens[i + 1]?.text === "(") continue;
    const other = tokens[i + 1]?.text === ":" ? tokens[i + 2] : undefined;
    const otherSheet = tokens[i - 1]?.sheet ?? false;
    const cell = CELL.exec(token.text);
    if (cell) {
      const from = corner(cell);
      const last = other && CELL.exec(other.text);
      found.push({ start: token.start, end: last ? other.end : token.end, from, to: last ? corner(last) : from, otherSheet });
      if (last) i += 2;
      continue;
    }
    const [first, last] = [COLUMN.exec(token.text), other && COLUMN.exec(other.text)];
    if (first && last) {
      found.push({ start: token.start, end: other!.end, from: corner(first), to: corner(last), otherSheet });
      i += 2;
    }
  }
  return found;
}

/** The other sheets that the formulas of a CSV table name, each once; row 1 holds names, not formulas. */
export function sheetNames(rows: string[][]): string[] {
  const names = new Map<string, string>();
  for (const cell of rows.slice(1).flat()) {
    if (!isFormula(cell) || !cell.includes("!")) continue;
    for (const [, qualifier] of cell.matchAll(FORMULA_TOKEN)) {
      if (!qualifier) continue;
      const name = qualifier.startsWith("'") ? qualifier.slice(1, -1).replaceAll("''", "'") : qualifier;
      if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
    }
  }
  return [...names.values()];
}

const cornerText = ({ row, column, fixedColumn, fixedRow }: Corner) =>
  (fixedColumn ? "$" : "") + columnName(column) + (row === null ? "" : (fixedRow ? "$" : "") + (row + 1));
/** The corner that many rows and columns on, whatever its `$`. */
const moved = (at: Corner, rows: number, columns: number): Corner => ({ ...at, row: at.row === null ? null : at.row + rows, column: at.column + columns });

function referenceText(from: Corner, to: Corner): string {
  const first = cornerText(from);
  const last = cornerText(to);
  return first === last && from.row !== null ? first : `${first}:${last}`;
}

/** The formula with each reference changed by `change`; null leaves one as it is written. */
function rewrite(formula: string, change: (reference: FormulaReference) => string | null): string {
  let next = "";
  let at = 0;
  for (const reference of formulaReferences(formula)) {
    const text = change(reference);
    if (text === null) continue;
    next += formula.slice(at, reference.start) + text;
    at = reference.end;
  }
  return next + formula.slice(at);
}

/** A copied or filled formula: its references move as far as the copy did, but for what `$` holds. */
export function shiftFormula(value: string, rows: number, columns: number): string {
  if (!isFormula(value) || (!rows && !columns)) return value;
  return rewrite(value, ({ from, to, start, end }) => {
    const shifted = [from, to].map((at) => moved(at, at.fixedRow ? 0 : rows, at.fixedColumn ? 0 : columns));
    if (shifted.some((corner) => corner.column < 0 || (corner.row !== null && corner.row < 0))) return REF_ERROR;
    // `B2:B2` stays a range.
    const text = value.slice(start, end);
    return text.includes(":") ? `${cornerText(shifted[0])}:${cornerText(shifted[1])}` : cornerText(shifted[0]);
  });
}

/** After `source` moved by `rows` and `columns`: references into it follow, the others stay. `height` is the rows of the sheet. */
export function followMove(value: string, source: GridRange, rows: number, columns: number, height: number): string {
  return rewrite(value, ({ from, to, otherSheet }) => {
    if (otherSheet) return null;
    if (from.row === null || to.row === null) {
      // A whole column goes along only when all its values do.
      const all = source.top <= 1 && source.bottom >= height - 1
        && Math.min(from.column, to.column) >= source.left && Math.max(from.column, to.column) <= source.right;
      return all && !rows ? referenceText(moved(from, 0, columns), moved(to, 0, columns)) : null;
    }
    if (!inRange(from as Position, source) || !inRange(to as Position, source)) return null;
    return referenceText(moved(from, rows, columns), moved(to, rows, columns));
  });
}

export type CellChange = { at: Position; value: string };

/** What dragging `source` to have its first cell at `target` writes; null when it does not move or leaves the sheet. */
export function moveCells(rows: string[][], source: GridRange, target: Position, csv: boolean): { cells: CellChange[]; replaced: number; moved: DraggedCells } | null {
  const down = target.row - source.top;
  const right = target.column - source.left;
  if ((!down && !right) || target.row < 0 || target.column < 0) return null;
  const goal = { top: target.row, left: target.column, bottom: source.bottom + down, right: source.right + right };
  const old = (row: number, column: number) => rows[row]?.[column] ?? "";
  const cells: CellChange[] = [];
  let replaced = 0;
  for (let row = source.top; row <= source.bottom; row += 1) {
    for (let column = source.left; column <= source.right; column += 1) {
      const to = { row: row + down, column: column + right };
      if (!inRange(to, source) && old(to.row, to.column).trim()) replaced += 1;
      const value = old(row, column);
      cells.push({ at: to, value: csv ? followMove(value, source, down, right, rows.length) : value });
      if (!inRange({ row, column }, goal)) cells.push({ at: { row, column }, value: "" });
    }
  }
  if (csv) {
    rows.forEach((line, row) => line.forEach((value, column) => {
      // Row 1 holds names; an equals sign there is text.
      if (row === 0 || !isFormula(value) || inRange({ row, column }, source) || inRange({ row, column }, goal)) return;
      const next = followMove(value, source, down, right, rows.length);
      if (next !== value) cells.push({ at: { row, column }, value: next });
    }));
  }
  return { cells: cells.filter(({ at, value }) => value !== old(at.row, at.column)), replaced, moved: { ...source, rows: down, columns: right } };
}

// ---------- Writing a reference with the pointer ----------

/** Where a clicked cell's reference goes: over the last one clicked, or at the caret where a value is due. */
export function referencePlace(draft: string, caret: number, picked: { start: number; end: number } | null): { start: number; end: number } | null {
  if (!isFormula(draft)) return null;
  if (picked && caret === picked.end) return picked;
  if (caret < 1) return null;
  const before = draft.slice(0, caret);
  // Inside a text or a [Header] a click is not a reference.
  const open = [...before.matchAll(FORMULA_TOKEN)].at(-1)?.[0] ?? "";
  if (open.startsWith("[") || (open.startsWith('"') && (open.length === 1 || !open.endsWith('"')))) return null;
  if (!/[=(+\-*/^&,:<>]\s*$/.test(before)) return null;
  const next = draft.slice(caret).trimStart();
  return next === "" || /^[)+\-*/^&,:<>=]/.test(next) ? { start: caret, end: caret } : null;
}

/** `B2` or `B2:C5` for two cells; `B:C` for whole columns. */
export function rangeReference(from: Position, to: Position, whole = false): string {
  const { top, left, bottom, right } = normalizeRange(from, to);
  return whole ? `${columnName(left)}:${columnName(right)}` : referenceText({ row: top, column: left }, { row: bottom, column: right });
}

/**
 * The reference at the caret with the next of `B2`, `$B$2`, `B$2`, `$B2`, as F4 does in a spreadsheet; null where
 * there is none.
 */
export function cycleFixed(draft: string, caret: number): { value: string; caret: number } | null {
  const found = formulaReferences(draft).find(({ start, end }) => caret >= start && caret <= end);
  if (!found) return null;
  const { start, end, from, to } = found;
  const [column, row] = [Boolean(from.fixedColumn), Boolean(from.fixedRow)];
  const next = from.row === null ? { fixedColumn: !column }
    : { fixedColumn: !column, fixedRow: column === row };
  const text = draft.slice(start, end).includes(":")
    ? `${cornerText({ ...from, ...next })}:${cornerText({ ...to, ...next })}` : cornerText({ ...from, ...next });
  return { value: draft.slice(0, start) + text + draft.slice(end), caret: start + text.length };
}

/** The cells a formula being typed reads, to mark them in the grid. */
export function referencedRanges(draft: string, rows: number): GridRange[] {
  return formulaReferences(draft).filter((reference) => !reference.otherSheet).map(({ from, to }) =>
    normalizeRange({ row: from.row ?? 0, column: from.column }, { row: to.row ?? Math.max(1, rows - 1), column: to.column }));
}

// ---------- Functions ----------

/** `SUM`, `LOG10`, `STDEV.S` */
const FUNCTION = /^[A-Za-z][A-Za-z0-9.]*$/;

/** Functions whose name begins as the word at the caret does. */
export function suggestFunctions(draft: string, caret: number): GridSuggestion[] {
  if (!isFormula(draft)) return [];
  const last = [...draft.slice(0, caret).matchAll(FORMULA_TOKEN)].at(-1);
  if (!last || !FUNCTION.test(last[0]) || /^[\p{L}\p{N}_.(!:]/u.test(draft.slice(caret))) return [];
  const typed = last[0].toUpperCase();
  return FORMULA_FUNCTIONS.filter(({ name, alias }) => name.startsWith(typed) || alias?.startsWith(typed)).map(({ name, args, about }) => ({
    label: `${name}(${args.join(", ")})`, detail: about, insert: `${name}(`, from: last.index, to: caret,
  }));
}

/** The function whose arguments are being written, and which one the caret is at. */
export function functionHint(draft: string, caret: number): { name: string; args: string[]; active: number } | null {
  if (!isFormula(draft)) return null;
  const open: { name: string; argument: number }[] = [];
  let name = "";
  for (const [token] of draft.slice(0, caret).matchAll(FORMULA_TOKEN)) {
    if (token === "(") open.push({ name, argument: 0 });
    else if (token === ")") open.pop();
    else if (token === "," && open.length) open[open.length - 1].argument += 1;
    if (token.trim()) name = FUNCTION.test(token) ? token.toUpperCase() : "";
  }
  for (const call of open.reverse()) {
    const known = FORMULA_FUNCTIONS.find((item) => item.name === call.name || item.alias === call.name);
    if (known) return { name: known.name, args: known.args, active: Math.min(call.argument, known.args.length - 1) };
    if (call.name) return null;
  }
  return null;
}
