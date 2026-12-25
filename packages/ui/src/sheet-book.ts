// The sheets that formulas may name: the tables of a note, and the CSV files
// beside a CSV file. No React here, so `node --test` runs it.
import { sheetNames } from "./grid-formula.ts";
import { splitCellComments, unescapeCell } from "./grid-parity.ts";
import { workbookSheets, type WorkbookRows } from "./grid-workbook.ts";
import type { NoteHost, SheetFormulas } from "./host.ts";
import { sliceBytes } from "./units.ts";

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

/** `own` and the sheets its formulas read, and those that they read in turn. */
async function withOthers(own: WorkbookRows, read: (name: string) => Promise<WorkbookRows | null>): Promise<WorkbookRows[]> {
  const book = [own];
  const wanted = sheetNames(own.rows);
  for (let at = 0; at < wanted.length && book.length <= SHEETS_READ; at += 1) {
    const sheet = await read(wanted[at]);
    if (!sheet) continue;
    book.push({ ...sheet, name: wanted[at] });
    if (!sheet.formulas) continue;
    for (const name of sheetNames(sheet.rows)) {
      if (!wanted.some((known) => known.toLowerCase() === name.toLowerCase())) wanted.push(name);
    }
  }
  return book;
}

/** A CSV file and the files its formulas read: `'Costs'!B2` is `Costs.csv` beside it. */
export function fileBook(host: Pick<NoteHost, "readNote" | "sheet">, path: string, rows: string[][]): Promise<WorkbookRows[]> {
  const folder = path.slice(0, path.lastIndexOf("/") + 1);
  const name = path.slice(folder.length).replace(/\.csv$/i, "");
  return withOthers({ name, rows, formulas: [] }, async (other) => {
    if (/[\\/]/.test(other)) return null;
    if (other.toLowerCase() === name.toLowerCase()) return null;
    try {
      const grid = await host.sheet((await host.readNote(`${folder}${other}.csv`)).source);
      return "error" in grid ? null : { name: other, rows: grid.rows, formulas: [] };
    } catch {
      // No such file: the formula shows #REF!.
      return null;
    }
  });
}

/** A CSV block of a note and the tables its formulas read. */
export async function blockBook(host: Pick<NoteHost, "blocks" | "csvBlock">, source: string, blockIndex: number): Promise<WorkbookRows[]> {
  const sheets = await readSheets(host, source);
  const own = sheets.find((sheet) => sheet.csvIndex === blockIndex);
  if (!own) return [];
  return withOthers(plainSheet(own), async (name) => {
    const sheet = sheets.find((one) => one !== own && !one.error && one.name.toLowerCase() === name.toLowerCase());
    return sheet ? plainSheet(sheet) : null;
  });
}

/** What the formulas of a CSV file show, with the files that they read. */
export async function fileValues(host: Pick<NoteHost, "readNote" | "sheet" | "sheetFormulas" | "workbookFormulas">, path: string, source: string,
  rows: string[][]): Promise<SheetFormulas> {
  if (!host.workbookFormulas || !sheetNames(rows).length) return host.sheetFormulas(source);
  const book = await fileBook(host, path, rows);
  const { values } = await host.workbookFormulas(book.map((sheet) => ({ name: sheet.name, rows: sheet.rows, formulas: true })));
  return { values: values[0] };
}
