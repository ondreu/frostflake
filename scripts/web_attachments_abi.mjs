// Calls the lazily loaded attachments module (pkm_attachments.wasm) the way
// apps/web/src/core.ts does: no imports, same ABI as pkm_web. The folder and
// unique-name rules are the shared core's (pkm_core::attachments), pinned
// here against the web boundary so the hosts cannot diverge.
// Usage: node scripts/web_attachments_abi.mjs WASM_FILE
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_attachments.wasm");
const module = await WebAssembly.compile(bytes);
assert.equal(WebAssembly.Module.imports(module).length, 0, "the attachments module must have no imports");
const { exports: wasm } = await WebAssembly.instantiate(module, {});
for (const name of ["pkm_alloc", "pkm_free", "pkm_result_ptr", "pkm_result_len", "pkm_plan_attachment", "pkm_plan_folder_import"]) {
  assert.equal(typeof wasm[name], "function", `the module must export ${name}`);
}

function call(name, json) {
  const input = new TextEncoder().encode(JSON.stringify(json));
  const ptr = wasm.pkm_alloc(input.length);
  new Uint8Array(wasm.memory.buffer, ptr, input.length).set(input);
  const status = wasm[name](ptr, input.length);
  wasm.pkm_free(ptr, input.length);
  const out = new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
  return [status, JSON.parse(new TextDecoder().decode(out))];
}

function callRaw(name, text) {
  const input = new TextEncoder().encode(text);
  const ptr = wasm.pkm_alloc(input.length);
  new Uint8Array(wasm.memory.buffer, ptr, input.length).set(input);
  const status = wasm[name](ptr, input.length);
  wasm.pkm_free(ptr, input.length);
  return [status, JSON.parse(new TextDecoder().decode(
    new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice()))];
}

// One attachment: the default folder, unique-ified against the taken names.
let [status, plan] = call("pkm_plan_attachment", {
  name: "photo.png", size: 10, limit: 64 * 1024 * 1024,
  app_json: null, folder: null, note_path: null, taken: ["photo.png"],
});
assert.equal(status, 0, JSON.stringify(plan));
assert.deepEqual(plan, { path: "Attachments/photo 1.png", embed: "![[Attachments/photo 1.png]]" });

// A note-relative Obsidian folder resolves against the note.
[status, plan] = call("pkm_plan_attachment", {
  name: "photo.png", size: 10, limit: 64 * 1024 * 1024,
  app_json: JSON.stringify({ attachmentFolderPath: "./sub" }), folder: null,
  note_path: "Research/N.md", taken: [],
});
assert.equal(status, 0, JSON.stringify(plan));
assert.equal(plan.path, "Research/sub/photo.png");

// A plain file gets a link, not an embed.
[status, plan] = call("pkm_plan_attachment", {
  name: "data.json", size: 10, limit: 64 * 1024 * 1024,
  app_json: null, folder: null, note_path: null, taken: [],
});
assert.equal(status, 0, JSON.stringify(plan));
assert.deepEqual(plan, { path: "Attachments/data.json", embed: "[[Attachments/data.json]]" });

// Refusals keep their codes: a traversal name and an oversized file.
[status, plan] = call("pkm_plan_attachment", {
  name: "../photo.png", size: 10, limit: 64 * 1024 * 1024,
  app_json: null, folder: null, note_path: null, taken: [],
});
assert.equal(status, 5);
assert.equal(plan.error, "invalid_attachment_name");

[status, plan] = call("pkm_plan_attachment", {
  name: "big.png", size: 100, limit: 10,
  app_json: null, folder: null, note_path: null, taken: [],
});
assert.equal(status, 5);
assert.equal(plan.error, "too_large");

// Truly invalid JSON (the string "not json" would parse as a JSON string
// value and default to an empty request, like the old entry points did).
assert.equal(callRaw("pkm_plan_attachment", "not json")[0], 5);

// A whole folder: shape kept, hidden and taken entries handled.
[status, plan] = call("pkm_plan_folder_import", {
  taken: ["a.md", "sub/b.md"],
  sources: ["a.md", "sub/b.md", ".obsidian/app.json", "sub/c.md"],
});
assert.equal(status, 0, JSON.stringify(plan));
assert.deepEqual(plan, {
  copied: ["a 1.md", "sub/b 1.md", "sub/c.md"],
  skipped: [[".obsidian/app.json", "hidden"]],
});

assert.equal(callRaw("pkm_plan_folder_import", "not json")[0], 5);

console.log("web_attachments_abi: attachment planning OK");
