// Calls the lazily loaded sheets module (pkm_sheets.wasm) the way
// apps/web/src/core.ts does: no imports, same ABI as pkm_web.
// Usage: node scripts/web_sheets_abi.mjs WASM_FILE
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_sheets.wasm");
const module = await WebAssembly.compile(bytes);
assert.equal(WebAssembly.Module.imports(module).length, 0, "the sheets module must have no imports");
const { exports: wasm } = await WebAssembly.instantiate(module, {});
for (const name of ["pkm_alloc", "pkm_free", "pkm_result_ptr", "pkm_result_len", "pkm_template_from_fields", "pkm_base_view_edit"]) {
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
console.log("web_sheets_abi: templates and Base view edits OK");
