// The sheets that formulas may name: the tables of a note, and the CSV files
// beside a CSV file. No React here, so `node --test` runs it.
import { sheetNames } from "./grid-formula.ts";
import { splitCellComments, unescapeCell } from "./grid-parity.ts";
import { workbookSheets, type WorkbookRows } from "./grid-workbook.ts";
import type { CsvBeside, NoteHost, SheetFormulas } from "./host.ts";
import { t } from "./i18n.ts";
import { sliceBytes } from "./units.ts";
import { pathsOf } from "./vault-paths.ts";

/** Not translated: formulas in the note name a table so, and the core names it the same. */
const tableName = (index: number) => `Table ${index}`;

export type NoteSheet = ReturnType<typeof workbookSheets>[number] & WorkbookRows & { error?: string };

/** Every table of a note, Markdown and CSV, with its cells as they are written. */
export async function readSheets(host: Pick<NoteHost, "blocks" | "csvBlock">, source: string): Promise<NoteSheet[]> {
  const sheets = workbookSheets(source, await host.blocks(source), tableName);
  return Promise.all(sheets.map(async (sheet): Promise<NoteSheet> => {
    if (sheet.csvIndex === undefined) {
      return { ...sheet, rows: sheet.unit.cells.map((row) => row.map((cell) => sliceBytes(source, cell.start, cell.end))) };
    }
    const block = await host.csvBlock(source, sheet.csvIndex);
    if ("error" in block.grid) return { ...sheet, rows: [], error: block.grid.error };
    return { ...sheet, rows: block.grid.rows, formulas: block.values };
  }));
}

/** A sheet of a note as formulas and other files read it: a Markdown table shows its cells. */
export const plainSheet = ({ name, rows, csvIndex, formulas }: NoteSheet): WorkbookRows => csvIndex === undefined
  ? { name, rows: rows.map((row) => row.map((cell) => unescapeCell(splitCellComments(cell).display))) }
  : { name, rows, formulas: formulas ?? [] };

/** The most sheets that one is followed into; the core has the same number. */
const SHEETS_READ = 16;

/** `own` and the sheets its formulas read, and those that they read in turn; the names of those that cannot be read go to `missing`. */
async function withOthers(own: WorkbookRows, read: (name: string) => Promise<WorkbookRows | null>, missing: string[] = []): Promise<WorkbookRows[]> {
  const book = [own];
  const wanted = sheetNames(own.rows);
  for (let at = 0; at < wanted.length; at += 1) {
    if (wanted[at].toLowerCase() === own.name.toLowerCase()) continue;
    const sheet = book.length <= SHEETS_READ ? await read(wanted[at]) : null;
    if (!sheet) { missing.push(wanted[at]); continue; }
    book.push({ ...sheet, name: wanted[at] });
    if (!sheet.formulas) continue;
    for (const name of sheetNames(sheet.rows)) {
      if (!wanted.some((known) => known.toLowerCase() === name.toLowerCase())) wanted.push(name);
    }
  }
  return book;
}

/** A CSV file and the files its formulas read: `'Costs'!B2` is `Costs.csv` beside it. */
export function fileBook(host: Pick<NoteHost, "readNote" | "sheet">, path: string, rows: string[][], missing?: string[]): Promise<WorkbookRows[]> {
  const folder = path.slice(0, path.lastIndexOf("/") + 1);
  const name = path.slice(folder.length).replace(/\.csv$/i, "");
  return withOthers({ name, rows, formulas: [] }, async (other) => {
    if (/[\\/]/.test(other)) return null;
    try {
      const grid = await host.sheet((await host.readNote(`${folder}${other}.csv`)).source);
      return "error" in grid ? null : { name: other, rows: grid.rows, formulas: [] };
    } catch {
      // No such file: the formula shows #REF!.
      return null;
    }
  }, missing);
}

/** A CSV block of a note and the tables its formulas read. */
export async function blockBook(host: Pick<NoteHost, "blocks" | "csvBlock">, source: string, blockIndex: number, missing?: string[]): Promise<WorkbookRows[]> {
  const sheets = await readSheets(host, source);
  const own = sheets.find((sheet) => sheet.csvIndex === blockIndex);
  if (!own) return [];
  return withOthers(plainSheet(own), async (name) => {
    const sheet = sheets.find((one) => one !== own && !one.error && one.name.toLowerCase() === name.toLowerCase());
    return sheet ? plainSheet(sheet) : null;
  }, missing);
}

/** What the formulas of a CSV file show, with the files that they read. */
export async function fileValues(host: Pick<NoteHost, "readNote" | "sheet" | "sheetFormulas" | "workbookFormulas">, path: string, source: string,
  rows: string[][]): Promise<SheetFormulas> {
  if (!host.workbookFormulas || !sheetNames(rows).length) return host.sheetFormulas(source);
  const book = await fileBook(host, path, rows);
  const { values } = await host.workbookFormulas(book.map((sheet) => ({ name: sheet.name, rows: sheet.rows, formulas: true })));
  return { values: values[0] };
}

/**
 * The rows with what `column` shows, for a sort that is written: never the formulas' text, nor an error that only
 * stands there because a sheet they read is missing.
 */
export async function shownForSort(host: Pick<NoteHost, "blocks" | "csvBlock" | "readNote" | "sheet" | "sheetFormulas" | "workbookFormulas">,
  { path, source, blockIndex }: { path: string; source: string; blockIndex?: number }, rows: string[][], column: number): Promise<string[][]> {
  if (!rows.slice(1).some((row) => row[column]?.startsWith("="))) return rows;
  const missing: string[] = [];
  const book = blockIndex === undefined ? await fileBook(host, path, rows, missing) : await blockBook(host, source, blockIndex, missing);
  if (missing.length) {
    throw { kind: "failed", code: "sheet_unreadable",
      message: t("sheets.missingForSort", "A formula reads “{name}”, which cannot be read, so this column cannot be sorted.", { name: missing[0] }) };
  }
  const computed: SheetFormulas = host.workbookFormulas
    ? { values: (await host.workbookFormulas(book.map((sheet) => ({ name: sheet.name, rows: sheet.rows, formulas: sheet.formulas !== undefined })))).values[0] }
    : blockIndex === undefined ? await host.sheetFormulas(source) : await host.csvBlock(source, blockIndex);
  if ("error" in computed) throw { kind: "failed", code: "invalid_sheet", message: computed.error };
  return rows.map((row, r) => row.map((raw, c) => computed.values[r]?.[c] ?? raw));
}

/** The CSV files in the folder of a CSV file, whose formulas may read its cells, with where they are. */
export type FilesBeside = Omit<CsvBeside, "files"> & { files: { name: string; path: string; revision: string; source: string | null }[] };

/**
 * One that cannot be read has no `source`. One that is no text here (another encoding) is left out,
 * unless it may hold a formula that reads another file: that one could not follow.
 */
export async function csvBeside(host: Pick<NoteHost, "listPaths" | "findPaths" | "pathsThere" | "readNote" | "readAttachment">, path: string): Promise<FilesBeside> {
  const folder = path.slice(0, path.lastIndexOf("/") + 1);
  const inFolder = (other: string) => other !== path && other.startsWith(folder) && !other.slice(folder.length).includes("/") && /\.csv$/i.test(other);
  const files = await Promise.all((await pathsOf(host, { folder, direct: true, endings: [".csv"] })).filter(inFolder).map(async (other) => {
    const name = other.slice(folder.length);
    try {
      const { source, revision } = await host.readNote(other);
      return [{ name, path: other, revision, source }];
    } catch {
      const bytes = await host.readAttachment?.(other).then((file) => file.bytes, () => null);
      try {
        if (bytes) new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        if (!bytes!.includes(0x3d) || !bytes!.includes(0x21)) return [];
      }
      return [{ name, path: other, revision: "", source: null }];
    }
  }));
  return { name: path.slice(folder.length), files: files.flat() };
}
