// Written by the formula engine (crates/pkm-formula/src/functions.rs); do not edit.
// UPDATE_FORMULA_FUNCTIONS=1 cargo test -p pkm-formula writes it anew.
export type FormulaFunction = { name: string; args: string[]; about: string; alias?: string };

/** Optional arguments stand in brackets, `…` takes any number. */
export const FORMULA_FUNCTIONS: readonly FormulaFunction[] = [
  { name: "SUM", args: ["value", "…"], about: "Adds numbers" },
  { name: "AVERAGE", args: ["value", "…"], about: "The mean of numbers", alias: "AVG" },
  { name: "MIN", args: ["value", "…"], about: "The smallest number" },
  { name: "MAX", args: ["value", "…"], about: "The largest number" },
  { name: "COUNT", args: ["value", "…"], about: "How many numbers" },
  { name: "COUNTA", args: ["value", "…"], about: "How many filled cells" },
  { name: "ROUND", args: ["number", "[digits]"], about: "Rounds a number" },
  { name: "ABS", args: ["number"], about: "A number without its sign" },
  { name: "IF", args: ["condition", "then", "[else]"], about: "One value or another" },
  { name: "AND", args: ["condition", "…"], about: "True when all are" },
  { name: "OR", args: ["condition", "…"], about: "True when one is" },
  { name: "NOT", args: ["condition"], about: "Turns true and false round" },
  { name: "CONCAT", args: ["value", "…"], about: "Joins texts" },
  { name: "LEN", args: ["text"], about: "How long a text is" },
  { name: "LOOKUP", args: ["value", "search", "result"], about: "Finds the first cell of search that equals value, in any order, and gives the cell in the same place of result; #N/A without one" },
];

/** What an error in place of a value means, and what to do about it. */
export const FORMULA_ERRORS: Readonly<Record<string, string>> = {
  "#ERROR!": "the formula does not read as one; write it anew",
  "#NAME?": "an unknown function or a bare word; a column is [Header], text goes in double quotes",
  "#REF!": "it reads a cell or a header that is not in this sheet; check the names and the row numbers",
  "#VALUE!": "text where a number is needed, or a range where one cell is; check the cells it reads",
  "#DIV/0!": "it divides by zero or averages no numbers; guard it with IF",
  "#N/A": "LOOKUP found no equal value",
  "#CYCLE!": "it reads its own cell, directly or through others; name a range without it",
};

/** What the assistant is told before it writes a formula. */
export const FORMULA_HELP = `Formulas live only in CSV: .csv and .tsv files, and \`\`\`csv or \`\`\`tsv blocks in a note. A Markdown table never holds one; there =… stays plain text. A cell below the header that starts with = is a formula, e.g. =[@Qty]*[@Price], =SUM([Total]), =IF([@Qty]>10, "many", "few"). [@Header] is the cell in this row and is the safest, [Header] the whole column, B2 one cell, B2:C5 a range. In B2 the header is row 1, so the first row below it is row 2. There is no $. A formula must not read its own cell, so a total under a column names a range (=SUM(B2:B9)), not [Header]. Arguments are apart by commas, decimals in a formula take a point, text is in double quotes; operators + - * / ^ & = <> < <= > >=. Values are worked out again on every read and never written to the file, so there is nothing to recalculate. Functions, and no others: SUM(value, …): adds numbers; AVERAGE(value, …) (or AVG): the mean of numbers; MIN(value, …): the smallest number; MAX(value, …): the largest number; COUNT(value, …): how many numbers; COUNTA(value, …): how many filled cells; ROUND(number, [digits]): rounds a number; ABS(number): a number without its sign; IF(condition, then, [else]): one value or another; AND(condition, …): true when all are; OR(condition, …): true when one is; NOT(condition): turns true and false round; CONCAT(value, …): joins texts; LEN(text): how long a text is; LOOKUP(value, search, result): finds the first cell of search that equals value, in any order, and gives the cell in the same place of result; #n/a without one.`;
