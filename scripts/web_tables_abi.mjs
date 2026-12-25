// Calls the lazily loaded tables module (pkm_tables.wasm) the way
// apps/web/src/core.ts does: no imports, same ABI as pkm_web.
// Usage: node scripts/web_tables_abi.mjs WASM_FILE
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_tables.wasm");
const module = await WebAssembly.compile(bytes);
assert.equal(WebAssembly.Module.imports(module).length, 0, "the tables module must have no imports");
const { exports: wasm } = await WebAssembly.instantiate(module, {});
for (const name of ["pkm_alloc", "pkm_free", "pkm_result_ptr", "pkm_result_len", "pkm_set_clock", "pkm_sheet", "pkm_cell_edit", "pkm_sheet_formulas", "pkm_check_cell", "pkm_workbook_formulas", "pkm_sheet_exchange", "pkm_csv_block", "pkm_csv_block_edit", "pkm_table_to_csv_block", "pkm_csv_block_to_table", "pkm_csv_to_markdown_table"]) {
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

// Cells go to an XLSX file with their type, number format and formula, and come back.
const exchange = (request) => {
  const [code, out] = call("pkm_sheet_exchange", JSON.stringify(request));
  assert.equal(code, 0, decode(out));
  return JSON.parse(decode(out));
};
const budget = { name: "Budget", formulas: true, rows: [["Qty", "Price", "Total"], ["2", "$3.50", "=[@Qty]*[@Price]"]] };
const sent = exchange({ op: "export", sheets: [budget] });
assert.deepEqual(sent.sheets[0].cells[1], [{ t: "n", v: 2 }, { t: "n", v: 3.5, z: "[$$]0.00" }, { t: "n", v: 7, z: "[$$]0.00", f: "$A2*$B2" }]);
assert.deepEqual(sent.issues, [{ kind: "column_names", sheet: 0, cell: "C2" }]);
const returned = exchange({ op: "import", sheets: sent.sheets });
assert.deepEqual(returned.sheets[0].rows, [["Qty", "Price", "Total"], ["2", "$3.50", "=$A2*$B2"]]);
assert.equal(call("pkm_sheet_exchange", "{}")[0], 5);

// The module has no clock: the host tells it the time.
const today = () => JSON.parse(decode(call("pkm_sheet_formulas", "Day\n=TODAY()\n")[1])).values[1][0];
assert.equal(today(), "#N/A");
wasm.pkm_set_clock(46381.5);
assert.equal(today(), "2026-12-25");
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

console.log("web_tables_abi: sheets, formulas, CSV blocks and the XLSX exchange OK");
