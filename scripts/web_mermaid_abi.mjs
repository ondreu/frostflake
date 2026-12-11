// Calls the lazily loaded mermaid module (pkm_mermaid.wasm) the way
// apps/web/src/core.ts does: no imports, same ABI as pkm_web.
// Usage: node scripts/web_mermaid_abi.mjs WASM_FILE
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_mermaid.wasm");
const module = await WebAssembly.compile(bytes);
assert.equal(WebAssembly.Module.imports(module).length, 0, "the mermaid module must have no imports");
const { exports: wasm } = await WebAssembly.instantiate(module, {});
for (const name of ["pkm_alloc", "pkm_free", "pkm_result_ptr", "pkm_result_len", "pkm_mermaid_model", "pkm_mermaid_edit"]) {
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
  const out = new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
  return [code, JSON.parse(new TextDecoder().decode(out))];
}

// Two fences: edit the first only; model reads types; errors by code.
const note = "# Doc\n\n```mermaid\nflowchart TD\n    A[One] --> B[Two]\n```\n\n```mermaid\nsequenceDiagram\n    A->>B: hi\n```\n";
const [modelCode, model] = call("pkm_mermaid_model", note, JSON.stringify({}));
assert.equal(modelCode, 0);
assert.equal(model.fences.length, 2);
assert.equal(model.fences[0].kind, "flowchart");
assert.equal(model.fences[1].kind, "sequence");
assert.equal(model.fences[0].model.nodes.length, 2);
const [editCode, edit] = call("pkm_mermaid_edit", note, JSON.stringify({ index: 0, operations: [{ op: "relabel_node", id: "A", label: "Uno" }] }));
assert.equal(editCode, 0, JSON.stringify(edit));
assert.equal(edit.changed, true);
const [start, end] = [edit.patches[0].start_byte, edit.patches[0].end_byte];
const noteBytes = new TextEncoder().encode(note);
const edited = new TextDecoder().decode(noteBytes.subarray(0, start)) + edit.patches[0].replacement + new TextDecoder().decode(noteBytes.subarray(end));
assert.ok(edited.includes("A[Uno]"), edited);
assert.ok(edited.includes("sequenceDiagram\n    A->>B: hi"), "second fence changed:\n" + edited);
assert.equal(call("pkm_mermaid_edit", note, JSON.stringify({ index: 9, operations: [] }))[1].error, "diagram_not_found");

// State and class fences ride the same entry points.
const kindsNote = "# Doc\n\n```mermaid\nstateDiagram-v2\n    [*] --> Idle\n    Idle --> Running : start\n```\n\n```mermaid\nclassDiagram\n    class Animal {\n        +int age\n    }\n    Animal <|-- Duck\n```\n";
const [kindsModelCode, kindsModel] = call("pkm_mermaid_model", kindsNote, JSON.stringify({}));
assert.equal(kindsModelCode, 0);
assert.equal(kindsModel.fences[0].kind, "state");
assert.equal(kindsModel.fences[1].kind, "class");
assert.deepEqual(kindsModel.fences[0].model.states.map((s) => s.id), ["Idle", "Running"]);
assert.equal(kindsModel.fences[1].model.classes[0].members[0].name, "age");
const [stateEditCode, stateEdit] = call("pkm_mermaid_edit", kindsNote, JSON.stringify({ index: 0, operations: [{ op: "relabel_state", id: "Idle", description: "Waiting" }] }));
assert.equal(stateEditCode, 0, JSON.stringify(stateEdit));
assert.equal(stateEdit.changed, true);
const [classEditCode, classEdit] = call("pkm_mermaid_edit", kindsNote, JSON.stringify({ index: 1, operations: [{ op: "add_member", class: "Animal", member: "+String name" }] }));
assert.equal(classEditCode, 0, JSON.stringify(classEdit));
assert.equal(classEdit.changed, true);
console.log("web_mermaid_abi: mermaid model and edit OK");
