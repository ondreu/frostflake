// XLSX files in and out. ExcelJS reads and writes the file; which value,
// number format and formula a cell gets is the core's to say
// (`sheet_exchange.rs`), and the text's own marks are turned here. Loaded only
// when a workbook is imported or exported.
import type { Cell, CellErrorValue, CellValue, Font, RichText, Workbook, Worksheet } from "exceljs";
import { Lexer, type Token, type Tokens } from "marked";
import { columnName } from "./grid.ts";
import { GRID_MAX_COLUMNS, GRID_MAX_ROWS } from "./grid-growth.ts";
import { renameWorkbookReferences, type WorkbookRows } from "./grid-workbook.ts";
import type { FileCell, NoteHost } from "./host.ts";
import { t } from "./i18n.ts";
import { lossesOf, type Loss } from "./sheet-losses.ts";
import { checkXlsx, tooBig, unreadable, XLSX_LIMITS, type XlsxFacts } from "./xlsx-guard.ts";

type ExchangeHost = Pick<NoteHost, "sheetExchange">;

async function emptyWorkbook(): Promise<Workbook> {
  const excel = await import("exceljs");
  // Node has the old-style module under `default`; the bundler has both.
  return new (excel.default ?? excel).Workbook();
}

function richRuns(tokens: Token[], font: Partial<Font> = {}): RichText[] {
  return tokens.flatMap((token) => {
    switch (token.type) {
      case "strong": return richRuns(token.tokens ?? [], { ...font, bold: true });
      case "em": return richRuns(token.tokens ?? [], { ...font, italic: true });
      case "del": return richRuns(token.tokens ?? [], { ...font, strike: true });
      case "codespan": return [{ text: unescaped(token.text), font: { ...font, name: "Consolas" } }];
      case "escape": return [{ text: unescaped(token.text), font }];
      default: return [{ text: token.raw, font }];
    }
  });
}

/** Marked gives code and escapes ready for HTML. */
const unescaped = (text: string) => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");

const runsOf = (text: string) => richRuns(Lexer.lexInline(text));

/** A text from a file as Markdown that shows the same. */
function asMarkdown(text: string): string {
  const runs = runsOf(text);
  const same = runs.length === 0 || (runs.map((run) => run.text).join("") === text && runs.every((run) => !Object.keys(run.font ?? {}).length));
  const link = /\[[^\]]*\]\([^)]*\)/.test(text);
  return same && !link ? text : text.replace(/[\\`*_~[\]<>]/g, "\\$&");
}

function markdownRun({ text, font }: RichText): string {
  if (!text.trim() || !font) return asMarkdown(text);
  // Marks stand at the words, not at the spaces around them.
  const [, before, words, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
  let marked = font.name === "Consolas" && !words.includes("`") ? `\`${words}\`` : asMarkdown(words);
  if (font.strike) marked = `~~${marked}~~`;
  if (font.italic) marked = `*${marked}*`;
  if (font.bold) marked = `**${marked}**`;
  return before + marked + after;
}

/** The names of the sheets as Excel allows them, by their names here. */
function workbookNames(sheets: WorkbookRows[]) {
  const names = new Map<string, string>();
  const used = new Set<string>();
  for (const { name } of sheets) {
    const valid = name.replace(/[\\/?*\[\]:]/g, " ").trim().replace(/^'+|'+$/g, "").trim() || "Sheet";
    const stem = valid.toLowerCase() === "history" ? "History sheet" : valid;
    let label = stem.slice(0, 31);
    for (let index = 2; used.has(label.toLowerCase()); index += 1) {
      const suffix = ` (${index})`;
      label = stem.slice(0, 31 - suffix.length) + suffix;
    }
    names.set(name.toLowerCase(), label);
    used.add(label.toLowerCase());
  }
  return names;
}

const MAX_TEXT = 32_767;
/** `[text](https://…)` and nothing else. */
const LINK = /^\[((?:\\.|[^\]\\])*)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)$/;

/** Sheets to write to an XLSX file, and what that file cannot hold. Nothing is saved yet. */
export async function planExport(host: ExchangeHost, sheets: WorkbookRows[]): Promise<{ losses: Loss[]; write: () => Promise<Uint8Array> }> {
  if (!host.sheetExchange) throw new Error(t("sheets.noExchange", "This app cannot write XLSX files."));
  const names = workbookNames(sheets);
  const { sheets: files, issues } = await host.sheetExchange({ op: "export",
    sheets: sheets.map(({ name, rows, formulas }) => ({ name, rows, formulas: formulas !== undefined })) });
  const losses = lossesOf(issues, sheets.map(({ name }) => name));
  const note = (kind: Loss["kind"], cells: string[]) => { if (cells.length) losses.push({ kind, cells }); };
  const place = (sheet: number, row: number, column: number) => (sheets.length > 1 ? `${sheets[sheet].name}!` : "") + address(row, column);
  const texts = files.flatMap(({ cells }, s) => cells.flatMap((row, r) => row.flatMap(({ t: type, v }, c) =>
    type === "s" && typeof v === "string" ? [{ at: place(s, r, c), text: v }] : [])));
  note("embeds", texts.filter(({ text }) => /\[\[[^\]]+\]\]|!\[[^\]]*\]\(/.test(text)).map(({ at }) => at));
  note("long_text", texts.filter(({ text }) => text.length > MAX_TEXT).map(({ at }) => at));
  note("sheet_name", sheets.filter(({ name }) => names.get(name.toLowerCase()) !== name).map(({ name }) => name));

  const write = async () => {
    const workbook = await emptyWorkbook();
    files.forEach(({ name, cells }) => {
      const sheet = workbook.addWorksheet(names.get(name.toLowerCase()) ?? name);
      const widths: number[] = [];
      cells.forEach((row, r) => row.forEach((from, c) => {
        if (from.t === undefined && from.f === undefined) return;
        const cell = sheet.getCell(r + 1, c + 1);
        cell.value = excelValue(from, names);
        if (from.z) cell.numFmt = from.z;
        if (r === 0) cell.font = { bold: true };
        if (from.t === "s") cell.alignment = { wrapText: String(from.v).includes("\n") || undefined };
        const shown = typeof cell.value === "object" && cell.value && "text" in cell.value ? String(cell.value.text) : cell.text;
        widths[c] = Math.max(widths[c] ?? 0, ...String(shown).split("\n").map((line) => line.length));
      }));
      widths.forEach((width, c) => { sheet.getColumn(c + 1).width = Math.min(48, Math.max(9, (width ?? 0) + 3)); });
    });
    return new Uint8Array(await workbook.xlsx.writeBuffer());
  };
  return { losses, write };
}

function excelValue({ t: type, v, f }: FileCell, names: Map<string, string>): CellValue {
  const value = type === "e" ? { error: v } as CellErrorValue : v;
  if (f !== undefined) return { formula: renameWorkbookReferences(f, names), result: value } as CellValue;
  if (type !== "s") return value as CellValue;
  const text = String(v).slice(0, MAX_TEXT);
  const link = LINK.exec(text);
  if (link) return { text: runsOf(link[1]).map((run) => run.text).join(""), hyperlink: link[2] };
  const richText = runsOf(text);
  return richText.some((run) => run.font && Object.keys(run.font).length) ? { richText } : richText.map((run) => run.text).join("");
}

const address = (row: number, column: number) => `${columnName(column)}${row + 1}`;

/** ExcelJS gives a date for a number with a date's format; the core wants the number. */
const serial = (date: Date) => date.getTime() / 86_400_000 + 25_569;

function plainValue(value: unknown): Pick<FileCell, "t" | "v"> {
  if (value === null || value === undefined) return {};
  if (value instanceof Date) return { t: "n", v: serial(value) };
  if (typeof value === "number") return { t: "n", v: value };
  if (typeof value === "boolean") return { t: "b", v: value };
  if (typeof value === "object" && "error" in value) return { t: "e", v: String(value.error) };
  return { t: "s", v: String(value) };
}

/** A whole row in bold is only how a header looks. */
const isBold = (cell: Cell) => Boolean(cell.font?.bold);

/** What stands in `cell`, with its marks as Markdown. */
function fileCell(cell: Cell, plainBold: boolean): FileCell {
  const { value } = cell;
  const z = cell.numFmt && cell.numFmt !== "General" ? { z: cell.numFmt } : {};
  if (cell.formula) {
    const result = value && typeof value === "object" && "result" in value ? value.result : undefined;
    return { ...plainValue(result), ...z, f: cell.formula };
  }
  if (value === null || value === undefined) return {};
  const font = plainBold ? { ...cell.font, bold: false } : cell.font;
  if (typeof value === "object" && "richText" in value) {
    return { t: "s", v: value.richText.map((run) => markdownRun({ ...run, font: { ...font, ...run.font } })).join("") };
  }
  if (typeof value === "object" && "hyperlink" in value) {
    const shown: unknown = value.text;
    const text = shown && typeof shown === "object" && "richText" in shown ? (shown as { richText: RichText[] }).richText.map((run) => run.text).join("") : String(shown ?? value.hyperlink);
    return { t: "s", v: /^(https?:|mailto:)[^\s)]+$/i.test(value.hyperlink) && text !== value.hyperlink
      ? `[${text.replace(/[\\[\]]/g, "\\$&")}](${value.hyperlink})` : asMarkdown(text) };
  }
  if (typeof value === "string") return { t: "s", v: markdownRun({ text: value, font }) };
  return { ...plainValue(value), ...z };
}

/** How far the sheet's values reach; rows that only have a color do not count. */
function extent(sheet: Worksheet): { rows: number; columns: number } {
  let [rows, columns] = [0, 0];
  sheet.eachRow((row, r) => row.eachCell((cell, c) => {
    if (cell.value === null || cell.value === undefined) return;
    rows = Math.max(rows, r);
    columns = Math.max(columns, c);
  }));
  return { rows, columns };
}

/** Another font or size than the workbook's own, or a line under what is no link. The one of code is kept. */
function otherFont(cell: Cell, own: XlsxFacts["font"]): boolean {
  const { value } = cell;
  const link = value !== null && typeof value === "object" && "hyperlink" in value;
  const runs = value !== null && typeof value === "object" && "richText" in value ? value.richText.map((run) => run.font) : [];
  return [cell.font, ...runs].some((font) => font && ((font.name && own?.name && font.name !== own.name && font.name !== "Consolas")
    || (font.size && own?.size && font.size !== own.size) || (font.underline && font.underline !== "none" && !link)));
}

const styled = (cell: Cell) => Boolean((cell.fill?.type === "pattern" && cell.fill.pattern !== "none") || cell.fill?.type === "gradient"
  || Object.values(cell.border ?? {}).some((side) => side && typeof side === "object" && "style" in side)
  || cell.font?.color?.argb || !["", "general"].includes(cell.alignment?.horizontal ?? "") || (cell.font?.bold && typeof cell.value === "number"));

/** Named ranges of the workbook that stand for one place, by their names in small letters. */
function namedRanges(workbook: Workbook): Map<string, string> {
  const model = (workbook.definedNames as unknown as { model?: { name: string; ranges: string[] }[] }).model ?? [];
  return new Map(model.filter(({ name, ranges }) => ranges.length === 1 && !name.startsWith("_xlnm")).map(({ name, ranges }) => [name.toLowerCase(), ranges[0]]));
}

/** The formula with the names of ranges as their addresses; texts and functions stay. */
export function withoutNames(formula: string, names: Map<string, string>): string {
  return formula.replace(/"(?:""|[^"])*"|'(?:''|[^'])*'!?|[\p{L}_\\][\p{L}\p{N}_.\\]*(?!\s*[(!\p{L}\p{N}_.])/gu, (token) => names.get(token.toLowerCase()) ?? token);
}

/** The largest table that a note takes; a CSV file of its own may be longer. */
export const NOTE_LIMIT = { rows: GRID_MAX_ROWS, columns: GRID_MAX_COLUMNS };
export const FILE_LIMIT = { rows: 100_000, columns: GRID_MAX_COLUMNS };

/** The sheets of an XLSX file as rows of CSV cells, and what a table here cannot hold. Nothing is written yet. */
export async function planImport(host: ExchangeHost, bytes: ArrayBuffer | Uint8Array, limitOf: (sheets: number) => { rows: number; columns: number } = () => NOTE_LIMIT):
Promise<{ sheets: WorkbookRows[]; losses: Loss[] }> {
  if (!host.sheetExchange) throw new Error(t("sheets.noExchange", "This app cannot write XLSX files."));
  const facts = await checkXlsx(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const workbook = await emptyWorkbook();
  try {
    // ExcelJS keeps a rule for what a cell accepts once for every cell; the check has seen whether there is one.
    await workbook.xlsx.load(bytes as ArrayBuffer, { ignoreNodes: ["dataValidations"] });
  } catch {
    throw unreadable();
  }
  const all = workbook.worksheets.map((sheet) => ({ sheet, ...extent(sheet) }));
  const pages = all.filter(({ rows }) => rows > 0).length ? all.filter(({ rows }) => rows > 0) : all.slice(0, 1);
  if (!pages.length) throw new Error(t("sheets.empty", "This workbook has no sheets with cells."));
  const limit = limitOf(pages.length);
  for (const { sheet, rows, columns } of pages) {
    if (rows > limit.rows || columns > limit.columns) {
      throw new RangeError(t("sheets.tooLarge", "The sheet “{name}” has {rows} rows and {columns} columns. A table here takes up to {maxRows} rows and {maxColumns} columns.",
        { name: sheet.name, rows, columns, maxRows: limit.rows, maxColumns: limit.columns }));
    }
  }
  // Every cell up to the last one with a value is made below, also the empty ones.
  if (pages.reduce((sum, { rows, columns }) => sum + rows * columns, 0) > XLSX_LIMITS.cells) throw tooBig();
  let characters = 0;
  const found = new Map<Loss["kind"], string[]>();
  const note = (kind: Loss["kind"], cell?: string) => {
    const cells = found.get(kind) ?? [];
    if (cell) cells.push(cell);
    found.set(kind, cells);
  };
  const names = namedRanges(workbook);
  const files = pages.map(({ sheet, rows, columns }) => {
    const at = (cell: Cell) => pages.length > 1 ? `${sheet.name}!${cell.address}` : cell.address;
    const first = Array.from({ length: columns }, (_, c) => sheet.getCell(1, c + 1)).filter((cell) => cell.value !== null && cell.value !== undefined);
    const boldHeader = first.length > 0 && first.every(isBold);
    const cells = Array.from({ length: Math.max(1, rows) }, (_, r) => Array.from({ length: Math.max(1, columns) }, (_, c): FileCell => {
      const cell = sheet.getCell(r + 1, c + 1);
      if (cell.note) note("comment", at(cell));
      if (styled(cell) || otherFont(cell, facts.font)) note("style");
      if (cell.isMerged) {
        // The other cells of a merged one repeat its text.
        if (cell.master.address !== cell.address) return {};
        note("merged", at(cell));
      }
      const read = fileCell(cell, r === 0 && boldHeader);
      // Many cells may share one long text or formula.
      characters += (typeof read.v === "string" ? read.v.length : 0) + (read.f?.length ?? 0);
      if (characters > XLSX_LIMITS.text) throw tooBig();
      if (read.f === undefined || !names.size) return read;
      const plain = withoutNames(read.f, names);
      if (plain !== read.f) note("names", at(cell));
      return { ...read, f: plain };
    }));
    const extra = sheet as unknown as { conditionalFormattings?: unknown[]; sheetProtection?: unknown };
    if (extra.conditionalFormattings?.length || facts.rules) note("rule");
    if (extra.sheetProtection) note("protected");
    if (sheet.getImages().length) note("picture");
    let hidden = sheet.state !== "visible";
    sheet.eachRow((row) => { hidden ||= row.hidden; });
    for (let c = 1; c <= columns; c += 1) hidden ||= Boolean(sheet.getColumn(c).hidden);
    if (hidden) note("hidden");
    return { name: sheet.name, cells };
  });
  // ExcelJS leaves these parts out; the file's own list of parts names them.
  const parts = new TextDecoder("latin1").decode(bytes);
  if (/xl\/(charts|pivotTables)\//.test(parts)) note("chart");
  if (parts.includes("xl/vbaProject.bin")) note("macro");

  const { sheets, issues } = await host.sheetExchange({ op: "import", sheets: files });
  return {
    sheets: sheets.map(({ name, rows }) => ({ name, rows })),
    losses: [...lossesOf(issues, sheets.map(({ name }) => name)), ...[...found].map(([kind, cells]) => ({ kind, cells }))],
  };
}
