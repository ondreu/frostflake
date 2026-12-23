// Calls the lazily loaded sheets module (pkm_sheets.wasm) the way
// apps/web/src/core.ts does: no imports, same ABI as pkm_web.
// Usage: node scripts/web_sheets_abi.mjs WASM_FILE
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_sheets.wasm");
const module = await WebAssembly.compile(bytes);
assert.equal(WebAssembly.Module.imports(module).length, 0, "the sheets module must have no imports");
const { exports: wasm } = await WebAssembly.instantiate(module, {});
for (const name of ["pkm_alloc", "pkm_free", "pkm_result_ptr", "pkm_result_len", "pkm_sheet", "pkm_cell_edit", "pkm_sheet_formulas", "pkm_workbook_formulas", "pkm_xlsx_export", "pkm_template_from_fields", "pkm_base_view_edit", "pkm_csv_block", "pkm_csv_block_edit", "pkm_table_to_csv_block", "pkm_csv_block_to_table", "pkm_csv_to_markdown_table"]) {
  assert.equal(typeof wasm[name], "function", `the module must export ${name}`);
}

function call(name, ...inputs) {
  const allocations = inputs.map((text) => {
    const data = new TextEncoder().encode(text);
    const at = wasm.pkm_alloc(data.length);
    new Uint8Array(wasm.memory.buffer, at, data.length).set(data);
    return [at, data.length];
  });
  const code = wasm[name](...allocations.flat());
  for (const [at, length] of allocations) wasm.pkm_free(at, length);
  return [code, new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice()];
}
const decode = (bytes) => new TextDecoder().decode(bytes);

// The grid and a cell edit come from the same module as the formula engine.
const csv = "\ufeffItem;Note\r\nPump;\r\n";
const [gridCode, gridBytes] = call("pkm_sheet", csv);
assert.equal(gridCode, 0);
assert.deepEqual(JSON.parse(decode(gridBytes)), { delimiter: ";", rows: [["Item", "Note"], ["Pump", ""]] });
const [cellCode, cellBytes] = call("pkm_cell_edit", csv, JSON.stringify({ row: 1, column: 1, value: "a; b" }));
assert.equal(cellCode, 0);
const cell = JSON.parse(decode(cellBytes));
const csvBytes = new TextEncoder().encode(csv);
const keepBom = new TextDecoder("utf-8", { ignoreBOM: true });
assert.equal(keepBom.decode(csvBytes.subarray(0, cell.start_byte)) + cell.replacement
  + keepBom.decode(csvBytes.subarray(cell.end_byte)), csv.replace("Pump;", "Pump;\"a; b\""));
assert.deepEqual(JSON.parse(decode(call("pkm_cell_edit", csv, JSON.stringify({ row: 1, column: 0, value: "Pump" }))[1])), null);
assert.equal(call("pkm_cell_edit", csv, "{}")[0], 5);

// Formulas compute values without rewriting the CSV.
const formulaCsv = "Qty,Price,Total\n2,3,=A2*B2\n";
const [formulaCode, formulaBytes] = call("pkm_sheet_formulas", formulaCsv);
assert.equal(formulaCode, 0);
assert.deepEqual(JSON.parse(decode(formulaBytes)), { values: [[null, null, null], [null, null, "6"]] });

const [workbookCode, workbookBytes] = call("pkm_workbook_formulas", JSON.stringify([
  { name: "Costs", rows: [["Item", "Amount"], ["Apple", "2"], ["Pear", "3"]], formulas: false },
  { name: "Totals", rows: [["Total"], ["=SUM('Costs'!B2:B3)"]], formulas: true },
]));
assert.equal(workbookCode, 0);
assert.deepEqual(JSON.parse(decode(workbookBytes)), {
  values: [[[null, null], [null, null], [null, null]], [[null], ["5"]]],
});

// XLSX carries the shown values and the formula text.
const [xlsxCode, xlsx] = call("pkm_xlsx_export", JSON.stringify({
  name: "Budget",
  rows: [
    [{ text: "Qty", formula: null }, { text: "Total", formula: null }],
    [{ text: "2", formula: null }, { text: "6", formula: "A2*3" }],
  ],
}));
assert.equal(xlsxCode, 0);
assert.equal(decode(xlsx.subarray(0, 2)), "PK");
assert.ok(decode(xlsx).includes("<f>A2*3</f><v>6</v>"));
const [tplCode, tplBytes] = call("pkm_template_from_fields", JSON.stringify({
  type_name: "Person", properties: [["age", "number"], ["name", "text"]],
}));
assert.equal(tplCode, 0);
const tpl = JSON.parse(decode(tplBytes));
assert.ok(tpl.startsWith("---\ntype: Person\n"), tpl);
assert.ok(tpl.includes("age:"), tpl);
const baseSource = 'views:\n  - type: table\n    name: Projects\n    order:\n      - file.name\n    groupOrder:\n      - status\n';
const [viewCode, viewBytes] = call("pkm_base_view_edit", JSON.stringify({
  source: baseSource, edit: { view: 0, kind: "cards" },
}));
assert.equal(viewCode, 0);
const viewEdit = JSON.parse(decode(viewBytes));
assert.equal(viewEdit.patches.length, 1);
const viewPatch = viewEdit.patches[0];
const viewBefore = new TextEncoder().encode(baseSource);
const viewAfter = decode(viewBefore.subarray(0, viewPatch.start_byte)) + viewPatch.replacement
  + decode(viewBefore.subarray(viewPatch.end_byte));
assert.equal(viewAfter, baseSource.replace("type: table", "type: cards"));
assert.ok(viewAfter.includes("    groupOrder:\n      - status\n"));
// Group order is editable too: a byte-exact replacement and a removal.
const [groupCode, groupBytes] = call("pkm_base_view_edit", JSON.stringify({
  source: baseSource, edit: { view: 0, groupOrder: ["priority", "status"] },
}));
assert.equal(groupCode, 0);
const groupEdit = JSON.parse(decode(groupBytes));
assert.equal(groupEdit.patches.length, 1);
const groupPatch = groupEdit.patches[0];
const groupAfter = decode(viewBefore.subarray(0, groupPatch.start_byte)) + groupPatch.replacement
  + decode(viewBefore.subarray(groupPatch.end_byte));
assert.equal(groupAfter, baseSource.replace("      - status\n", "      - priority\n      - status\n"));
assert.ok(groupAfter.includes("    order:\n      - file.name\n"));
const [removeCode, removeBytes] = call("pkm_base_view_edit", JSON.stringify({
  source: baseSource, edit: { view: 0, groupOrder: [] },
}));
assert.equal(removeCode, 0);
const removePatch = JSON.parse(decode(removeBytes)).patches[0];
const removed = decode(viewBefore.subarray(0, removePatch.start_byte)) + removePatch.replacement
  + decode(viewBefore.subarray(removePatch.end_byte));
assert.equal(removed, baseSource.replace("    groupOrder:\n      - status\n", ""));
// CSV fences in notes: read, edit a formula cell, and convert both ways.
const note = "# Parts\n\n```csv\nname,qty\nPump,2\n```\n\nEnd.\n";
const [blockCode, blockBytes] = call("pkm_csv_block", note, JSON.stringify({ index: 0 }));
assert.equal(blockCode, 0);
const block = JSON.parse(decode(blockBytes));
assert.deepEqual(block.grid.rows, [["name", "qty"], ["Pump", "2"]]);
assert.equal(note.slice(block.start_byte, block.end_byte).startsWith("```csv"), true);
assert.equal(call("pkm_csv_block", note, JSON.stringify({ index: 3 }))[0], 5);
const [blockEditCode, blockEditBytes] = call("pkm_csv_block_edit", note, JSON.stringify({
  index: 0, edit: { op: "set_cell", row: 1, column: 1, value: "=2*3" },
}));
assert.equal(blockEditCode, 0);
const blockPatch = JSON.parse(decode(blockEditBytes));
const editedNote = note.slice(0, blockPatch.start_byte) + blockPatch.replacement + note.slice(blockPatch.end_byte);
assert.equal(editedNote, note.replace("Pump,2", "Pump,=2*3"));
assert.deepEqual(JSON.parse(decode(call("pkm_csv_block", editedNote, JSON.stringify({ index: 0 }))[1])).values, [[null, null], [null, "6"]]);
// A whole CSV file, without an index: a block of cells in one write, and rows that move formulas with them.
const file = "\ufeffItem;Qty;Total\r\nPump;2;=B2*2\r\nFan;3;=B3*2\r\n";
const fileEdit = (source, edit) => {
  const [code, out] = call("pkm_csv_block_edit", source, JSON.stringify({ edit }));
  assert.equal(code, 0, JSON.stringify(edit));
  const patch = JSON.parse(decode(out)), data = new TextEncoder().encode(source);
  return keepBom.decode(data.subarray(0, patch.start_byte)) + patch.replacement + keepBom.decode(data.subarray(patch.end_byte));
};
assert.equal(fileEdit(file, { op: "set_cells", cells: [{ row: 1, column: 1, value: "7" }, { row: 2, column: 1, value: "8" }] }),
  file.replace("Pump;2", "Pump;7").replace("Fan;3", "Fan;8"));
assert.equal(fileEdit(file, { op: "insert_row", row: 2, values: ["", "", ""] }).includes("Fan;3;=B4*2\r\n"), true, "a formula follows its row");
assert.equal(fileEdit(file, { op: "insert_column", column: 1 }).includes("Pump;;2;=C2*2\r\n"), true, "and its column");
const table = "| Name | Qty |\n| --- | --- |\n| Pump | 6 |\n";
const [wrapCode, wrapBytes] = call("pkm_table_to_csv_block", table, JSON.stringify({ start: 0, end: table.length, info: "csv" }));
assert.equal(wrapCode, 0);
const wrapPatch = JSON.parse(decode(wrapBytes));
assert.equal(wrapPatch.replacement, "```csv\nName,Qty\nPump,6\n```\n");
const back = JSON.parse(decode(call("pkm_csv_to_markdown_table", "name,qty\nPump,=2*3\n", "{}")[1]));
assert.equal(back.markdown, "| name | qty |\n| --- | --- |\n| Pump | 6 |\n");
const [backCode, backBytes] = call("pkm_csv_block_to_table", editedNote, JSON.stringify({ index: 0 }));
assert.equal(backCode, 0);
assert.equal(JSON.parse(decode(backBytes)).replacement, "| name | qty |\n| --- | --- |\n| Pump | 6 |\n");

console.log("web_sheets_abi: sheets, workbook formulas, XLSX, templates and Base view edits OK");
