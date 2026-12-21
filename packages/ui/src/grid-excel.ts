import type { Cell, Font, RichText } from "exceljs";
import { Lexer, type Token } from "marked";
import { GRID_MAX_COLUMNS, GRID_MAX_ROWS } from "./grid-growth";
import { renameWorkbookReferences, type WorkbookRows } from "./grid-workbook";

function richRuns(tokens: Token[], font: Partial<Font> = {}): RichText[] {
  return tokens.flatMap((token) => {
    switch (token.type) {
      case "strong": return richRuns(token.tokens ?? [], { ...font, bold: true });
      case "em": return richRuns(token.tokens ?? [], { ...font, italic: true });
      case "del": return richRuns(token.tokens ?? [], { ...font, strike: true });
      case "codespan": return [{ text: token.text, font: { ...font, name: "Consolas" } }];
      case "escape": return [{ text: token.text, font }];
      default: return [{ text: token.raw, font }];
    }
  });
}

function markdownRun({ text, font }: RichText): string {
  if (!text.trim() || !font) return text;
  if (font.name === "Consolas") text = `\`${text}\``;
  if (font.strike) text = `~~${text}~~`;
  if (font.italic) text = `*${text}*`;
  if (font.bold) text = `**${text}**`;
  return text;
}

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

function scalar(text: string): string | number {
  const number = Number(text);
  return Number.isFinite(number) && String(number) === text ? number : text;
}

export async function exportWorkbook(sheets: WorkbookRows[]): Promise<Uint8Array> {
  const { Workbook } = await import("exceljs");
  const workbook = new Workbook();
  const names = workbookNames(sheets);
  for (const { name, rows, formulas } of sheets) {
    const sheet = workbook.addWorksheet(names.get(name.toLowerCase()) ?? name);
    rows.forEach((row, r) => row.forEach((value, c) => {
      const cell = sheet.getCell(r + 1, c + 1);
      const computed = formulas?.[r]?.[c];
      if (r > 0 && formulas && value.startsWith("=")) {
        const formula = renameWorkbookReferences(value.slice(1), names);
        cell.value = { formula, result: computed === null || computed === undefined ? undefined : scalar(computed) };
        return;
      }
      const richText = richRuns(Lexer.lexInline(value));
      cell.value = richText.some((run) => run.font && Object.keys(run.font).length)
        ? { richText } : scalar(richText.map((run) => run.text).join(""));
    }));
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

function importedCell(cell: Cell): string {
  if (cell.formula) return `=${cell.formula}`;
  if (cell.value instanceof Date) {
    const iso = cell.value.toISOString();
    if (iso.endsWith("T00:00:00.000Z")) return iso.slice(0, -14);
    return iso.replace(/(?:\.000)?Z$/, "");
  }
  if (cell.value && typeof cell.value === "object" && "richText" in cell.value) {
    return cell.value.richText.map((run) => markdownRun({ ...run, font: { ...cell.font, ...run.font } })).join("");
  }
  if (typeof cell.value === "string") return markdownRun({ text: cell.value, font: cell.font });
  return cell.text;
}

export async function importWorkbook(file: File): Promise<WorkbookRows[]> {
  const { Workbook } = await import("exceljs");
  const workbook = new Workbook();
  await workbook.xlsx.load(await file.arrayBuffer());
  return workbook.worksheets.map((sheet) => {
    if (sheet.rowCount > GRID_MAX_ROWS || sheet.columnCount > GRID_MAX_COLUMNS) {
      throw new RangeError("A worksheet exceeds the grid limits.");
    }
    const rows = Array.from({ length: sheet.rowCount }, (_, r) => {
      const row = sheet.getRow(r + 1);
      return Array.from({ length: Math.max(1, row.cellCount) }, (_, c) => importedCell(row.getCell(c + 1)));
    });
    return { name: sheet.name, rows };
  });
}
