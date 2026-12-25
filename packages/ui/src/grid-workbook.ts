import { csvFenceIndex, noteEol } from "./csv-fence.ts";
import type { Patch } from "./host";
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

/**
 * The same sheet in a version whose table was changed elsewhere: sheet `index`, when every other
 * sheet stands where it stood. -1 when that is not certain.
 */
export function followWorkbookSheet(before: WorkbookSheet[], after: WorkbookSheet[], index: number): number {
  return before.length === after.length && before[index]?.unit.kind === after[index]?.unit.kind
    && before.every(({ unit }, at) => at === index || sameSheetContent(unit, after[at].unit)) ? index : -1;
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
    if (unit.kind === "fence" && /^ {0,3}(?:`{3,}|~{3,})\s*[ct]sv[ \t]*(?:\r?\n|$)/i.test(sliceBytes(source, unit.start, unit.end))) {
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
