import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const src = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const expectMatch = (text: string, re: RegExp, label: string) =>
  assert.ok(re.test(text), `${label}: expected ${re}`);
const expectNoMatch = (text: string, re: RegExp, label: string) =>
  assert.ok(!re.test(text), `${label}: must not contain ${re}`);
const capture = (text: string, re: RegExp, label: string): RegExpExecArray => {
  const found = re.exec(text);
  assert.ok(found, `${label}: expected ${re}`);
  return found;
};

/** The tableCell function only — a source contract, not a guess at the rendered DOM. */
function tableCellSource(): string {
  const parts = src("preview-parts.tsx");
  const start = parts.indexOf("function tableCell(");
  const end = parts.indexOf("async function convertTable(", start);
  assert.ok(start >= 0 && end > start, "tableCell must exist");
  return parts.slice(start, end);
}

test("empty table cells keep a one-line row height in both densities and on phone", () => {
  const tokens = src("tokens.css");
  const css = src("ui.css") + src("workspace.css");
  expectMatch(tokens, /--row-height:\s*38px/, "comfortable row height");
  expectMatch(tokens, /\[data-density="compact"\][^}]*--row-height:\s*28px/, "compact row height");
  expectMatch(tokens, /:root[^}]*--row-height:\s*44px/, "phone row height");
  const rule = capture(css, /\.u-table\s+:is\(th,\s*td\)[^{]*\{([^}]*)\}/, "cell height rule");
  expectMatch(rule[1], /height:\s*var\(--row-height\)/, "row height on cells");
  // The whole cell, not a text run inside it, is the click target.
  expectMatch(tableCellSource(), /onClick=/, "click target on cell");
});

test("Markdown tables use hairline token borders and the 8px outer radius", () => {
  const css = src("ui.css");
  const wrapper = capture(css, /\.u-table\s*\{([^}]*)\}/, "wrapper rule");
  expectMatch(wrapper[1], /border:\s*1px solid var\(--color-border\)/, "hairline outer border");
  expectMatch(wrapper[1], /border-radius:\s*8px/, "8px outer radius");
  const cells = capture(css, /\.u-table\s+:is\(th,\s*td\)\s*\{([^}]*)\}/, "cell rule");
  expectMatch(cells[1], /var\(--color-border\)/, "hairline cell border token");
  expectNoMatch(cells[1], /--color-border-strong/, "no strong cell border");
});

test("editing a table cell edits in place and never swaps in a sized input", () => {
  const cell = tableCellSource();
  expectMatch(cell, /inPlaceCellEditable\(true, canWrite\)/, "in-place editable cell helper");
  expectMatch(src("grid-tools.ts"), /contentEditable:\s*editing && canWrite/, "helper edits the cell itself");
  expectNoMatch(cell, /cell-input/, "no replacement input");
  expectMatch(cell, /\{cell\?\.draft \?\? ""\}/, "React owns the draft text node");
});

test("the full-grid toolbar spans the pane and offers the designed tools", async () => {
  const sheet = src("sheet.tsx");
  const css = src("workspace.css");
  expectMatch(sheet, /className=\{`grid-view/, "grid view class");
  expectMatch(sheet, /className="grid-tools/, "grid tools class");
  expectMatch(sheet, /className="grid-pill/, "grid tool pill");
  expectMatch(sheet, /className="sheet-wrap/, "sheet scroll wrapper");
  expectMatch(css, /\.grid-view\s*\{[^}]*flex-direction:\s*column/, "grid column layout");
  expectMatch(css, /\.grid-tools\s*\{[^}]*justify-content:\s*space-between/, "toolbar spans pane");
  const { GRID_TOOLS } = await import("../src/grid-tools.ts") as {
    GRID_TOOLS: { id: string; key: string; english: string }[];
  };
  const ids = new Set(GRID_TOOLS.map((tool) => tool.id));
  for (const id of ["sort", "filter", "addRow", "addColumn", "columnType", "formula",
    "freeze", "delete", "undo", "redo", "export"]) {
    assert.ok(ids.has(id), `the ${id} tool must be in the shared tool set`);
  }
  expectMatch(sheet, /GRID_TOOLS/, "sheet uses the shared tools");
  expectMatch(src("markdown-grid.tsx"), /GRID_TOOLS/, "markdown grid uses the shared tools");
  for (const tool of GRID_TOOLS) {
    assert.ok(tool.key.startsWith("grid.") && tool.english.length > 0,
      `${tool.id} needs a stable i18n key with an English default`);
  }
});

test("converting a Markdown table to CSV refreshes the open note", () => {
  const table = src("preview-parts.tsx");
  const editor = src("rich-editor.tsx");
  expectMatch(table, /onConverted/, "conversion callback in table");
  expectMatch(editor, /adoptExternal/, "controller adoption of external edit");
  expectMatch(editor, /onConverted:/, "callback wired from the editor");
  expectMatch(table, /onConverted\?\.\(saved\)/, "conversion passes the saved snapshot");
});
