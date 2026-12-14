// Calls the lazily loaded template module (pkm_template.wasm) the way
// apps/web/src/core.ts does: no imports, plain linear-memory ABI, text JSON
// results. Covers the typed-create planner, note-template rendering through
// the shared Knap engine, and template insertion. Usage:
//   node scripts/web_template_abi.mjs target/wasm32-unknown-unknown/wasm/pkm_template_web.wasm
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_template.wasm");
const module = await WebAssembly.compile(bytes);
assert.equal(WebAssembly.Module.imports(module).length, 0, "the template module must have no imports");
const { exports: wasm } = await WebAssembly.instantiate(module, {});
for (const name of [
  "pkm_alloc", "pkm_free", "pkm_result_ptr", "pkm_result_len",
  "pkm_new_note", "pkm_plan_note", "pkm_plan_template_insert",
]) {
  assert.equal(typeof wasm[name], "function", `the template module must export ${name}`);
}

function call(name, json) {
  const input = new TextEncoder().encode(JSON.stringify(json));
  const ptr = wasm.pkm_alloc(input.length);
  new Uint8Array(wasm.memory.buffer, ptr, input.length).set(input);
  const status = wasm[name](ptr, input.length);
  wasm.pkm_free(ptr, input.length);
  const out = new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
  return [status, JSON.parse(new TextDecoder("utf-8", { ignoreBOM: true }).decode(out))];
}

const now = { year: 2026, month: 3, day: 7, hour: 9, minute: 5 };
const profile = { preset: "para", nesting: 2, structure: 2 };

// Typed create: the same profile rules as desktop and MCP.
let [status, note] = call("pkm_new_note", {
  profile, type: "Meeting", title: "Kickoff", now, metadata: { attendees: ["Ana"] },
});
assert.equal(status, 0, JSON.stringify(note));
assert.ok(note.path.endsWith(".md") && note.source.includes("Kickoff"), JSON.stringify(note));
assert.deepEqual(note.metadata.find(([key]) => key === "attendees")?.[1], ["Ana"]);

[status, note] = call("pkm_new_note", { profile: null, type: "Note", title: "Inbox", now });
assert.equal(status, 0);
assert.equal(note.path, "Inbox.md");

let [code, error] = call("pkm_new_note", { profile, type: "Recipe", title: "Soup", now });
assert.equal(code, 6);
assert.equal(error.code, "unknown_type");

// The profile surface moves with the typed-create planners.
const [typesStatus, types] = call("pkm_note_types", profile);
assert.equal(typesStatus, 0, JSON.stringify(types));
assert.ok(types.types.some((kind) => kind.name === "Meeting"), JSON.stringify(types));
const presetStatus = wasm.pkm_profile_presets();
const presetOut = new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
const presets = JSON.parse(new TextDecoder().decode(presetOut));
assert.equal(presetStatus, 0);
assert.deepEqual(presets.presets.map((choice) => choice.preset), ["kepano", "folders", "para", "johnny_decimal"]);
assert.equal(presets.max, 3);
assert.ok(presets.presets.every((choice) => choice.label && choice.nesting <= 3 && choice.structure <= 3));

// A Knap conditional and {{cursor}} rendered into a note, byte for byte.
const template = "---\ntype: Person\n---\n\n# {{title}}\n\n{% if type %}Kind: {{type}}{% endif %}\n\n{{cursor}}Tail {{date}}.\n";
let [planStatus, plan] = call("pkm_plan_note", {
  title: "Standup", folder: null, body: "", template, now, kind: "Person",
});
assert.equal(planStatus, 0, JSON.stringify(plan));
assert.equal(plan.path, "Standup.md");
// A standalone logic tag trims the surrounding blank lines (Knap whitespace
// control), so the conditional and Tail sit directly under the heading.
assert.equal(plan.source,
  "---\ntype: Person\n---\n\n# Standup\nKind: Person\nTail 2026-03-07.\n", JSON.stringify(plan));
assert.equal(typeof plan.cursor_byte, "number");
assert.equal(plan.source.slice(plan.cursor_byte, plan.cursor_byte + 4), "Tail");

// Insertion: frontmatter keys already in the target win; the body goes at the caret.
const [insertStatus, insert] = call("pkm_plan_template_insert", {
  target: "---\ntags: [work]\n---\n\n# Ada\n",
  template: "---\ntags: [person]\ncompany: Acme\n---\n\nBody.\n",
  title: "Ada", kind: "", date: "2026-12-09", time: "09:05", at_byte: 23, replace_len: 0,
});
assert.equal(insertStatus, 0, JSON.stringify(insert));
assert.equal(insert.patches.length, 2, JSON.stringify(insert));
assert.equal(insert.patches[0].replacement, "company: Acme\n");
assert.equal(insert.patches[1].replacement, "\nBody.\n");

console.log("Template module ABI checks passed: typed create, Knap note plan, insert.");
