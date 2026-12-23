// Which CSV cells hold inline Markdown, and how the core gets to read them.
// No React here, so `node --test` runs it.

const MARKS = /[*_~`[\]<>=$#&\\!%]|https?:|www\./;

/** The texts that may hold Markdown, each once. Plain words and numbers need no reading. */
export function markdownCells(rows: string[][]): string[] {
  const found = new Set<string>();
  rows.forEach((row, index) => row.forEach((text) => {
    // A line break cannot stand in a Markdown table's cell: such a text stays plain.
    if (MARKS.test(text) && !/[\r\n]/.test(text) && !(index > 0 && text.startsWith("="))) found.add(text);
  }));
  return [...found];
}

/** One column with a row for each text, a pipe escaped as in any Markdown table. */
export function markdownTable(texts: string[]): string {
  return ["| cell |", "| --- |", ...texts.map((text) => `| ${text.replace(/\|/g, "\\|")} |`), ""].join("\n");
}
