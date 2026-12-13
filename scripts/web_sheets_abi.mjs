// Calls the lazily loaded sheets module (pkm_sheets.wasm) the way
// apps/web/src/core.ts does: no imports, same ABI as pkm_web.
// Usage: node scripts/web_sheets_abi.mjs WASM_FILE
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_sheets.wasm");
const module = await WebAssembly.compile(bytes);
assert.equal(WebAssembly.Module.imports(module).length, 0, "the sheets module must have no imports");
const { exports: wasm } = await WebAssembly.instantiate(module, {});
for (const name of ["pkm_alloc", "pkm_free", "pkm_result_ptr", "pkm_result_len", "pkm_sheet_formulas", "pkm_xlsx_export"]) {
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

// Formulas compute values without rewriting the CSV.
const csv = "Qty,Price,Total\n2,3,=A2*B2\n";
const [formulaCode, formulaBytes] = call("pkm_sheet_formulas", csv);
assert.equal(formulaCode, 0);
assert.deepEqual(JSON.parse(decode(formulaBytes)), { values: [[null, null, null], [null, null, "6"]] });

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
console.log("web_sheets_abi: sheet formulas and XLSX export OK");
