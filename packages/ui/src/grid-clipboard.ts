import { Lexer, type Token, type Tokens } from "marked";
import { flattenCellText } from "./grid";
import { GRID_MAX_COLUMNS, GRID_MAX_ROWS } from "./grid-growth";
import { escapeCell, parseTsv, toTsv, type GridRange } from "./grid-parity";

export function clipboardMarkdown(rows: string[][]): string {
  const [header, ...body] = rows;
  if (!header?.length) return "";
  const line = (row: string[]) => `| ${row.map((cell) => escapeCell(flattenCellText(cell))).join(" | ")} |`;
  return [line(header), line(header.map(() => "---")), ...body.map(line)].join("\n");
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function inlineHtml(tokens: Token[]): string {
  return tokens.map((token) => {
    if (token.type === "strong" || token.type === "em" || token.type === "del") {
      return `<${token.type}>${inlineHtml(token.tokens ?? [])}</${token.type}>`;
    }
    if (token.type === "codespan") return `<code>${escapeHtml(token.text)}</code>`;
    if (token.type === "br") return "<br>";
    return escapeHtml(token.type === "escape" ? token.text : token.raw).replace(/\r\n|\r|\n/g, "<br>");
  }).join("");
}

export function clipboardHtml(rows: string[][], hasHeader: boolean): string {
  const rowHtml = (row: string[], tag: "th" | "td") => `<tr>${row.map((cell) =>
    `<${tag}>${inlineHtml(Lexer.lexInline(cell))}</${tag}>`).join("")}</tr>`;
  const header = hasHeader && rows.length ? `<thead>${rowHtml(rows[0], "th")}</thead>` : "";
  const body = rows.slice(hasHeader ? 1 : 0).map((row) => rowHtml(row, "td")).join("");
  return `<table>${header}<tbody>${body}</tbody></table>`;
}

function markdownCell(node: Node, inCode = false): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = (node.textContent ?? "").replace(/[\t\r\n ]+/g, " ");
    return inCode ? text : text.replace(/[\\`*_~[\]<>!]/g, "\\$&");
  }
  if (!(node instanceof HTMLElement)) return "";
  if (["SCRIPT", "STYLE", "TEMPLATE", "TABLE"].includes(node.tagName) || node.hidden) return "";
  if (node.tagName === "BR") return "\n";
  const code = node.tagName === "CODE";
  const content = Array.from(node.childNodes, (child) => markdownCell(child, inCode || code)).join("");
  let text = content;
  if (inCode || !text.trim()) return text;
  if (code) {
    const runs = text.match(/`+/g) ?? [];
    const fence = "`".repeat(runs.reduce((length, run) => Math.max(length, run.length + 1), 1));
    const padding = text.startsWith("`") || text.endsWith("`") ? " " : "";
    return `${fence}${padding}${text}${padding}${fence}`;
  }
  const { fontWeight, fontStyle, textDecoration, textDecorationLine } = node.style;
  const marked = text.trim();
  text = marked;
  if (["S", "DEL", "STRIKE"].includes(node.tagName) || /line-through/.test(textDecorationLine || textDecoration)) text = `~~${text}~~`;
  if (["I", "EM"].includes(node.tagName) || fontStyle === "italic") text = `*${text}*`;
  if (["B", "STRONG"].includes(node.tagName) || fontWeight === "bold" || Number(fontWeight) >= 600) text = `**${text}**`;
  text = content.replace(marked, () => text);
  return ["DIV", "P", "LI"].includes(node.tagName) ? text + "\n" : text;
}

function readHtmlTable(html: string): string[][] | null {
  if (!html) return null;
  // Template contents are inert. Only text and supported formatting leave the template.
  const template = document.createElement("template");
  template.innerHTML = html;
  const table = template.content.querySelector("table");
  if (!table?.rows.length) return null;
  const source = Array.from(table.rows).slice(0, GRID_MAX_ROWS);
  const rows: string[][] = source.map(() => []);
  source.forEach((row, r) => {
    let c = 0;
    for (const cell of Array.from(row.cells)) {
      while (rows[r][c] !== undefined) c += 1;
      if (c >= GRID_MAX_COLUMNS) break;
      for (let y = r; y < Math.min(source.length, r + Math.max(1, cell.rowSpan)); y += 1) {
        for (let x = c; x < Math.min(GRID_MAX_COLUMNS, c + cell.colSpan); x += 1) rows[y][x] ??= "";
      }
      rows[r][c] = markdownCell(cell).trim();
      c += cell.colSpan;
    }
  });
  return rows;
}

export function clipboardCells(text: string, html = ""): string[][] {
  const rich = readHtmlTable(html);
  if (rich) return rich;
  // A Markdown table must occupy the clipboard selection. Text around it stays plain.
  if (/^ *\|? *:?-+:? *(?:\||$)/m.test(text)) {
    const tables = Lexer.lex(text.trim(), { gfm: true }).filter((token) => token.type !== "space");
    const table = tables[0];
    if (tables.length === 1 && table?.type === "table") {
      const { header, rows } = table as Tokens.Table;
      return [header, ...rows].map((row) => row.map((cell) => cell.text));
    }
  }
  return parseTsv(text);
}

export async function readGridClipboard(clipboard: Clipboard): Promise<string[][]> {
  if (clipboard.read) {
    try {
      const items = await clipboard.read();
      const html = items.find((item) => item.types.includes("text/html"));
      const text = items.find((item) => item.types.includes("text/plain"));
      return clipboardCells(text ? await (await text.getType("text/plain")).text() : "",
        html ? await (await html.getType("text/html")).text() : "");
    } catch (error) {
      if (!clipboard.readText) throw error;
    }
  }
  return clipboardCells(await clipboard.readText());
}

/** The cells of a block as they are read. */
export function blockLines(rows: string[][], block: GridRange, read: (stored: string) => string): string[][] {
  return Array.from({ length: block.bottom - block.top + 1 }, (_, row) =>
    Array.from({ length: block.right - block.left + 1 }, (_, column) => read(rows[block.top + row]?.[block.left + column] ?? "")));
}

export async function writeGridClipboard(clipboard: Clipboard, lines: string[][], format: "tsv" | "markdown" | "html" = "tsv", header = false): Promise<void> {
  if (format !== "html") { await clipboard.writeText(format === "markdown" ? clipboardMarkdown(lines) : toTsv(lines)); return; }
  await clipboard.write([new ClipboardItem({
    "text/html": new Blob([clipboardHtml(lines, header)], { type: "text/html" }),
    "text/plain": new Blob([toTsv(lines)], { type: "text/plain" }),
  })]);
}
