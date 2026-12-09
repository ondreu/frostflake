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
