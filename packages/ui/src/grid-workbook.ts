import { csvFenceIndex, noteEol } from "./csv-fence.ts";
import { sortedRowIndices } from "./grid-tools.ts";
import type { Patch, TableEdit } from "./host";
import { sliceBytes, utf8Length, type Inline, type Unit } from "./units.ts";

export type WorkbookSheet = { unit: Unit; name: string; csvIndex?: number };
export type WorkbookRows = { name: string; rows: string[][]; formulas?: (string | null)[][] };

export type WorkbookSheetIdentity = { source: string; unit: Unit; unique: boolean };

export function workbookSheetIdentity(source: string, sheets: WorkbookSheet[], index: number): WorkbookSheetIdentity {
  const { unit } = sheets[index];
  return { source, unit, unique: sheets.filter((sheet) => sameSheetContent(sheet.unit, unit)).length === 1 };
}

function sameSheetContent(left: Unit, right: Unit): boolean {
  return left.kind === right.kind && left.hash === right.hash;
}

/** Across revisions, refuse a replacement at the old offset or an ambiguous duplicate. */
export function findWorkbookSheet(source: string, sheets: WorkbookSheet[], identity: WorkbookSheetIdentity): number {
  if (source === identity.source) {
    return sheets.findIndex(({ unit }) => unit.start === identity.unit.start && sameSheetContent(unit, identity.unit));
  }
  if (!identity.unique) return -1;
  const matches = sheets.flatMap(({ unit }, index) => sameSheetContent(unit, identity.unit) ? [index] : []);
  return matches.length === 1 ? matches[0] : -1;
}

function headingText(nodes: Inline[]): string {
  return nodes.map((node) => {
    if (node.t === "text" || node.t === "code") return node.text;
    return "children" in node ? headingText(node.children) : "";
  }).join("");
}

export function workbookSheets(source: string, units: Unit[], tableName: (index: number) => string): WorkbookSheet[] {
  const sheets: WorkbookSheet[] = [];
  let heading = "";
  for (const unit of units) {
    if (unit.kind === "heading") heading = headingText(unit.inline).trim();
    if (unit.kind === "table") sheets.push({ unit, name: heading });
    if (unit.kind === "fence" && /^ {0,3}(?:`{3,}|~{3,})\s*csv[ \t]*(?:\r?\n|$)/i.test(sliceBytes(source, unit.start, unit.end))) {
      const csvIndex = csvFenceIndex(source, unit.start);
      if (csvIndex !== undefined) sheets.push({ unit, csvIndex, name: heading });
    }
  }
  const normalized = (name: string) => name.toLowerCase();
  const reserved = new Map(sheets.map((_, index) => [normalized(tableName(index + 1)), index]));
  const counts = new Map<string, number>();
  for (const sheet of sheets) counts.set(normalized(sheet.name), (counts.get(normalized(sheet.name)) ?? 0) + 1);
  return sheets.map((sheet, index) => {
    const key = normalized(sheet.name);
    const reservedFor = reserved.get(key);
    const useHeading = key && counts.get(key) === 1 && (reservedFor === undefined || reservedFor === index);
    return { ...sheet, name: useHeading ? sheet.name : tableName(index + 1) };
  });
}

function csvRow(row: string[]): string {
  return row.map((field) => /[",\r\n]/.test(field) || row.length === 1 && field === ""
    ? `"${field.replaceAll('"', '""')}"` : field).join(",");
}

/** Builds one EOF insertion, with a fence longer than any possible closer in the data. */
export function appendWorkbookSheets(source: string, sheets: WorkbookRows[]): Patch {
  const eol = noteEol(source);
  const bytes = utf8Length(source);
  const prefix = source === "" || source === "\uFEFF" || /\r?\n\r?\n$/.test(source) ? ""
    : source.endsWith("\n") ? eol : eol + eol;
  const replacement = sheets.map(({ name, rows }) => {
    const title = name.replace(/\s+/gu, " ").trim().replace(/[!-/:-@\[-`{-~]/g, "\\$&");
    const body = rows.map(csvRow).join(eol);
    let fenceLength = 3;
    for (const line of body.split(/\r?\n/)) {
      const closer = /^[ \t]*(`+)[ \t]*$/.exec(line);
      if (closer) fenceLength = Math.max(fenceLength, closer[1].length + 1);
    }
    const fence = "`".repeat(fenceLength);
    return `## ${title}${eol}${eol}${fence}csv${eol}${body}${eol}${fence}${eol}`;
  }).join(eol);
  return { startByte: bytes, endByte: bytes, replacement: prefix + replacement };
}

/** Column and reorder operations change only the CSV block body. */
export function editCsvRows(rows: string[][], edit: TableEdit): string[][] | null {
  const next = rows.map((row) => row.slice());
  const width = Math.max(0, ...next.map((row) => row.length));
  switch (edit.op) {
    case "insert_column":
    case "duplicate_column":
      if (!next.length) next.push([]);
      for (const row of next) {
        while (row.length < edit.column) row.push("");
        const duplicate = edit.op === "duplicate_column";
        row.splice(edit.column + (duplicate ? 1 : 0), 0, duplicate ? row[edit.column] ?? "" : "");
      }
      break;
    case "delete_column":
      if (width < 2) return null;
      for (const row of next) {
        row.splice(edit.column, 1);
        if (!row.length) row.push("");
      }
      break;
    case "move_column":
      if (edit.from >= width || edit.to >= width || edit.to < 0) return null;
      for (const row of next) {
        while (row.length < width) row.push("");
        row.splice(edit.to, 0, row.splice(edit.from, 1)[0]);
      }
      break;
    case "move_row":
      if (edit.from < 1 || edit.to < 1 || edit.from >= next.length || edit.to >= next.length) return null;
      next.splice(edit.to, 0, next.splice(edit.from, 1)[0]);
      break;
    case "duplicate_row":
      if (edit.row < 1 || edit.row >= next.length) return null;
      next.splice(edit.row + 1, 0, next[edit.row].slice());
      break;
    case "fill_down": {
      const value = next[edit.from_row]?.[edit.column];
      if (value === undefined) return null;
      for (const row of next.slice(edit.from_row + 1, edit.to_row + 1)) {
        while (row.length < edit.column) row.push("");
        row[edit.column] = value;
      }
      break;
    }
    case "sort":
      return sortedRowIndices(next, edit.column, edit.direction === "descending").map((index) => next[index]);
    default:
      return null;
  }
  return next;
}

/** Rewrite worksheet qualifiers outside formula strings when Excel requires a different title. */
export function renameWorkbookReferences(value: string, names: Map<string, string>): string {
  return value.replace(/"(?:""|[^"])*"|('(?:''|[^'])*'|[\p{L}][\p{L}\p{N}_.]*)!/gu, (token, qualifier?: string) => {
    if (!qualifier) return token;
    const name = qualifier.startsWith("'") ? qualifier.slice(1, -1).replaceAll("''", "'") : qualifier;
    const exported = names.get(name.toLowerCase());
    return exported && name !== exported ? `'${exported.replaceAll("'", "''")}'!` : token;
  });
}

export function nameImportedSheets(incoming: WorkbookRows[], existing: string[], renameReferences: boolean): WorkbookRows[] {
  const used = new Set(existing.map((name) => name.toLowerCase()));
  const names = new Map<string, string>();
  for (const sheet of incoming) {
    const stem = sheet.name.replace(/\s+/gu, " ").trim() || "Sheet";
    let name = stem;
    for (let index = 2; used.has(name.toLowerCase()); index += 1) name = `${stem} (${index})`;
    names.set(sheet.name.toLowerCase(), name);
    used.add(name.toLowerCase());
  }
  return incoming.map((sheet) => ({
    ...sheet,
    name: names.get(sheet.name.toLowerCase()) ?? sheet.name,
    rows: sheet.rows.length ? sheet.rows.map((row, index) => index > 0 && renameReferences
      ? row.map((value) => value.startsWith("=") ? renameWorkbookReferences(value, names) : value)
      : row) : [[""]],
  }));
}
