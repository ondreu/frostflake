// Sheet helpers without React. Self-contained so `node --test` runs it.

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
  if (row > rows.length || (row === rows.length && key !== "Enter")) return null;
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
