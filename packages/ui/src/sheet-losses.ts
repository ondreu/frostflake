// What a table loses on its way to or from another file, in the user's words.
// No React here, so `node --test` runs it.
import type { SheetIssue, SheetLoss } from "./host.ts";
import { t } from "./i18n.ts";

/** What only the file has, or only the note: the app finds these itself. */
export type FileLoss = "merged" | "style" | "comment" | "chart" | "picture" | "macro" | "rule" | "hidden" | "protected" | "names"
  | "embeds" | "long_text" | "sheet_name" | "csv_formulas";
/** One thing that does not survive; `cells` are the places, where that helps. */
export type Loss = { kind: SheetLoss | FileLoss; cells: string[] };

/** The core's findings with the sheets by name, where there is more than one. */
export function lossesOf(issues: SheetIssue[], sheets: string[]): Loss[] {
  const found = new Map<Loss["kind"], string[]>();
  for (const { kind, sheet, cell } of issues) {
    const cells = found.get(kind) ?? [];
    cells.push(sheets.length > 1 ? `${sheets[sheet]}!${cell}` : cell);
    found.set(kind, cells);
  }
  return [...found].map(([kind, cells]) => ({ kind, cells }));
}

const PLACES = 6;

/** `B2, B3 and 4 more` */
export function placesText(cells: string[]): string {
  const shown = cells.slice(0, PLACES).join(", ");
  return cells.length > PLACES ? t("sheets.places", "{cells} and {count} more", { cells: shown, count: cells.length - PLACES }) : shown;
}

export function lossText(kind: Loss["kind"]): string {
  switch (kind) {
    case "formula_text": return t("sheets.lossFormulaText", "Formulas that do not work here are saved as text");
    case "long_number": return t("sheets.lossLongNumber", "Numbers with more than 15 digits are saved as text");
    case "column_names": return t("sheets.lossColumnNames", "Column names in formulas, such as [Price], become cell addresses");
    case "lookup": return t("sheets.lossLookup", "LOOKUP needs sorted rows in Excel and may find another row there");
    case "joined": return t("sheets.lossJoined", "Text made from a date, a percentage or money: Excel puts the plain number in it, this app what the cell shows");
    case "formula_value": return t("sheets.lossFormulaValue", "Formulas that this app cannot work out the same way: their values are kept");
    case "look": return t("sheets.lossLook", "Number and date formats that a table here does not have: the value is kept, times to the second");
    case "text_number": return t("sheets.lossTextNumber", "Text that looks like a number or a date counts as one here");
    case "merged": return t("sheets.lossMerged", "Merged cells: the text stays in the first cell");
    case "style": return t("sheets.lossStyle", "Colors, borders, alignment and fonts");
    case "comment": return t("sheets.lossComment", "Comments");
    case "chart": return t("sheets.lossChart", "Charts and pivot tables");
    case "picture": return t("sheets.lossPicture", "Pictures");
    case "macro": return t("sheets.lossMacro", "Macros");
    case "rule": return t("sheets.lossRule", "Conditional formatting and rules for what a cell accepts");
    case "hidden": return t("sheets.lossHidden", "Hidden sheets, rows and columns are shown");
    case "protected": return t("sheets.lossProtected", "Protection against changes");
    case "names": return t("sheets.lossNames", "Named ranges become cell addresses");
    case "embeds": return t("sheets.lossEmbeds", "Links to notes and pictures stay as the text you typed");
    case "long_text": return t("sheets.lossLongText", "Text is cut after 32,767 characters");
    case "sheet_name": return t("sheets.lossSheetName", "Sheet names that Excel does not allow are changed");
    case "csv_formulas": return t("sheets.lossCsvFormulas", "Formulas: a CSV file for other programs holds their values");
    case "separators": return t("sheets.lossSeparators", "How thousands and decimals are written follows the computer’s settings in Excel");
  }
}
