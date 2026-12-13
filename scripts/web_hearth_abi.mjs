// Calls the lazily loaded Hearth module (pkm_hearth.wasm) the way
// apps/web/src/core.ts does: no imports, same ABI as pkm_web.
// Usage: node scripts/web_hearth_abi.mjs WASM_FILE
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_hearth.wasm");
const module = await WebAssembly.compile(bytes);
assert.equal(WebAssembly.Module.imports(module).length, 0, "the Hearth module must have no imports");
const { exports: wasm } = await WebAssembly.instantiate(module, {});
for (const name of ["pkm_alloc", "pkm_free", "pkm_result_ptr", "pkm_result_len", "pkm_hearth_layout_validate", "pkm_hearth_layout_serialize", "pkm_hearth_card_path", "pkm_hearth_default_layout", "pkm_hearth_seed_files"]) {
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
const decode = (value) => new TextDecoder().decode(value);

// The default layout comes from the shared core and validates back.
const [defaultCode, defaultBytes] = call("pkm_hearth_default_layout");
assert.equal(defaultCode, 0);
const defaultLayout = JSON.parse(decode(defaultBytes));
assert.equal(defaultLayout.version, 1);
assert.deepEqual(defaultLayout.cards.map((card) => card.id), ["tasks", "notes", "quick-capture", "daily-note"]);

const [validateCode, validateBytes] = call("pkm_hearth_layout_validate", JSON.stringify(defaultLayout));
assert.equal(validateCode, 0);
assert.deepEqual(JSON.parse(decode(validateBytes)), defaultLayout);

const [badCode, badBytes] = call("pkm_hearth_layout_validate", "not json");
assert.equal(badCode, 5);
assert.equal(JSON.parse(decode(badBytes)).code, "invalid_hearth_layout");

// Serialization is the shared stable pretty form with one trailing newline.
const [serializeCode, serializeBytes] = call("pkm_hearth_layout_serialize", JSON.stringify(defaultLayout));
assert.equal(serializeCode, 0);
const serialized = decode(serializeBytes);
assert.ok(serialized.endsWith("\n") && !serialized.endsWith("\n\n"), "one trailing newline");
assert.ok(serialized.includes('\n  "cards"'), "two-space indentation");
const [roundTripCode] = call("pkm_hearth_layout_validate", serialized);
assert.equal(roundTripCode, 0, "the serialized layout validates again");

const [pathCode, pathBytes] = call("pkm_hearth_card_path", "tasks");
assert.equal(pathCode, 0);
assert.equal(decode(pathBytes), ".frostflake/home/cards/tasks.html");
const [unsafeCode, unsafeBytes] = call("pkm_hearth_card_path", "../outside");
assert.equal(unsafeCode, 5);
assert.equal(JSON.parse(decode(unsafeBytes)).code, "unsafe_card_id");

// The seed files are the four starter cards plus the layout, byte-stable.
const [seedCode, seedBytes] = call("pkm_hearth_seed_files", "2026-12-13");
assert.equal(seedCode, 0);
const seedFiles = JSON.parse(decode(seedBytes)).files;
assert.deepEqual(seedFiles.map((file) => file.path), [
  ".frostflake/home/cards/tasks.html",
  ".frostflake/home/cards/notes.html",
  ".frostflake/home/cards/quick-capture.html",
  ".frostflake/home/cards/daily-note.html",
  ".frostflake/home/layout.json",
]);
assert.equal(seedFiles[4].source, serialized, "the seeded layout is the serialized default layout");
for (const file of seedFiles.slice(0, 4)) {
  assert.ok(file.source.startsWith("<!doctype html>"), `${file.path} is a starter artifact`);
}
console.log("web_hearth_abi: layout validation, serialization, card paths and seed files OK");
