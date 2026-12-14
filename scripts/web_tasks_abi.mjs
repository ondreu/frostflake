// Calls the lazily loaded tasks module (pkm_tasks.wasm) the way
// apps/web/src/core.ts does: no imports, same ABI as pkm_web.
// Usage: node scripts/web_tasks_abi.mjs WASM_FILE
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_tasks.wasm");
const module = await WebAssembly.compile(bytes);
assert.equal(WebAssembly.Module.imports(module).length, 0, "the tasks module must have no imports");
const { exports: wasm } = await WebAssembly.instantiate(module, {});
for (const name of ["pkm_alloc", "pkm_free", "pkm_result_ptr", "pkm_result_len", "pkm_task_completion", "pkm_natural_date"]) {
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

// A recurring weekly task completed on Friday 2026-12-11: the done line
// is stamped, the spawn is open with its due advanced a week.
const source = "- [ ] Sweep floors [due:: 2026-12-11] [repeat:: every week]\n";
const task = { start_byte: 0, end_byte: source.indexOf("\n"), };
const [code, patch] = call("pkm_task_completion", source, JSON.stringify({ ...task, done: true, today: "2026-12-11" }));
assert.equal(code, 0, JSON.stringify(patch));
assert.ok(patch.replacement.startsWith("- [x] Sweep floors"), patch.replacement);
assert.ok(patch.replacement.includes("[completion:: 2026-12-11]"), patch.replacement);
assert.equal(patch.next_line, "- [ ] Sweep floors [due:: 2026-12-18] [repeat:: every week]");
// Reopening never spawns; a malformed request is refused by code.
const doneSource = "- [x] Sweep floors [due:: 2026-12-11] [repeat:: every week] [completion:: 2026-12-11]\n";
const [reopenCode, reopen] = call("pkm_task_completion", doneSource, JSON.stringify({ start_byte: 0, end_byte: doneSource.indexOf("\n"), done: false, today: "2026-12-11" }));
assert.equal(reopenCode, 0, JSON.stringify(reopen));
assert.equal(reopen.next_line, null);
assert.equal(call("pkm_task_completion", source, "{}")[0], 5);

// Natural dates resolve against the injected today, in words.
const [dateCode, date] = call("pkm_natural_date", JSON.stringify({ text: "next friday", today: "2026-12-11" }));
assert.equal(dateCode, 0, JSON.stringify(date));
assert.equal(date.date, "2026-12-18");
const [badCode, bad] = call("pkm_natural_date", JSON.stringify({ text: "whenever", today: "2026-12-11" }));
assert.equal(badCode, 0, JSON.stringify(bad));
assert.equal(bad.error, "invalid_date");
assert.equal(call("pkm_natural_date", "{}")[0], 5);
console.log("web_tasks_abi: task completion and natural dates OK");
