// Calls the built pkm-web module the way apps/web/src/core.ts does, with
// no imports: a typed note from a profile, the plain default, an error
// code, the type list, and the edit units (identical to native). Usage: node scripts/web_core_abi.mjs WASM_FILE
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_web.wasm");
const module = await WebAssembly.compile(bytes);
assert.equal(WebAssembly.Module.imports(module).length, 0, "the module must have no imports");
const { exports: wasm } = await WebAssembly.instantiate(module, {});

function call(name, json) {
  const input = new TextEncoder().encode(JSON.stringify(json));
  const ptr = wasm.pkm_alloc(input.length);
  new Uint8Array(wasm.memory.buffer, ptr, input.length).set(input);
  const status = wasm[name](ptr, input.length);
  wasm.pkm_free(ptr, input.length);
  const out = new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
  return [status, JSON.parse(new TextDecoder().decode(out))];
}

const now = { year: 2026, month: 3, day: 7, hour: 9, minute: 5 };
const profile = { preset: "para", nesting: 2, structure: 2 };

let [status, note] = call("pkm_new_note", { profile, type: "Meeting", title: "Kickoff", now, metadata: { attendees: ["Ana"] } });
assert.equal(status, 0, JSON.stringify(note));
assert.ok(note.path.endsWith(".md") && note.source.includes("Kickoff"), JSON.stringify(note));
assert.deepEqual(note.metadata.find(([key]) => key === "attendees")?.[1], ["Ana"]);

[status, note] = call("pkm_new_note", { profile: null, type: "Note", title: "Inbox", now });
assert.equal(status, 0);
assert.equal(note.path, "Inbox.md");

let [code, error] = call("pkm_new_note", { profile, type: "Recipe", title: "Soup", now });
assert.equal(code, 6);
assert.equal(error.code, "unknown_type");

let [ok, types] = call("pkm_note_types", profile);
assert.equal(ok, 0);
assert.ok(types.types.some((kind) => kind.name === "Meeting"));

// Edit units: the same JSON as the native build for the golden corpus.
const corpus = readFileSync(new URL("../crates/pkm-core/tests/golden/blocks.md", import.meta.url));
const ptr = wasm.pkm_alloc(corpus.length);
new Uint8Array(wasm.memory.buffer, ptr, corpus.length).set(corpus);
const blockStatus = wasm.pkm_blocks(ptr, corpus.length);
wasm.pkm_free(ptr, corpus.length);
const units = new TextDecoder().decode(
  new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice());
assert.equal(blockStatus, 0);
assert.equal(units, readFileSync(new URL("../crates/pkm-core/tests/golden/blocks.json", import.meta.url), "utf8"),
  "WASM units differ from the native golden JSON");
console.log("Web core ABI passed: typed note, plain default, error code, type list, edit units as native; no imports");
