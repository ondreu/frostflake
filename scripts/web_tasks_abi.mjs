// Calls the lazily loaded tasks module (pkm_tasks.wasm) the way
// apps/web/src/core.ts does: no imports, same ABI as pkm_web.
// Usage: node scripts/web_tasks_abi.mjs WASM_FILE
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_tasks.wasm");
const module = await WebAssembly.compile(bytes);
assert.equal(WebAssembly.Module.imports(module).length, 0, "the tasks module must have no imports");
const { exports: wasm } = await WebAssembly.instantiate(module, {});
for (const name of ["pkm_alloc", "pkm_free", "pkm_result_ptr", "pkm_result_len", "pkm_task_api"]) {
  assert.equal(typeof wasm[name], "function", `the module must export ${name}`);
}

/** One request about `source`: its status and its JSON answer. */
function call(source, request) {
  const allocations = [source, typeof request === "string" ? request : JSON.stringify(request)].map((text) => {
    const data = new TextEncoder().encode(text);
    const at = wasm.pkm_alloc(data.length);
    new Uint8Array(wasm.memory.buffer, at, data.length).set(data);
    return [at, data.length];
  });
  const code = wasm.pkm_task_api(...allocations.flat());
  for (const [at, length] of allocations) wasm.pkm_free(at, length);
  const out = new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
  return [code, JSON.parse(new TextDecoder().decode(out))];
}
function ask(source, request) {
  const [code, answer] = call(source, request);
  assert.equal(code, 0, JSON.stringify(answer));
  return answer;
}
const today = "2026-12-11";
const apply = (source, patch) => {
  const bytes = new TextEncoder().encode(source);
  return new TextDecoder().decode(bytes.subarray(0, patch.start_byte)) + patch.replacement + new TextDecoder().decode(bytes.subarray(patch.end_byte));
};

// The list: lines with the tag and Task objects; a plain checkbox is not a task.
const source = "# Žlutá\n- [ ] Sweep floors [due:: 2026-12-11] [repeat:: every week] #task\n- [ ] milk\n";
const [task, ...more] = ask(source, { op: "list", path: "Home.md", filter: "#task" });
assert.equal(more.length, 0);
assert.deepEqual([task.text, task.due, task.heading, task.tags], ["Sweep floors", today, "Žlutá", []]);
const object = "---\ntype: Task\nstatus: open\ndue: 2026-12-20\n---\nWords.\n";
const [own] = ask(object, { op: "list", path: "Tasks/Plan.md", filter: "#task" });
assert.deepEqual([own.object, own.text, own.due], [true, "Plan", "2026-12-20"]);

// A repeating task done on Friday is stamped, and the next one is a week on.
const edit = (range, change) => ({ op: "edit", request: { start_byte: range.start_byte, end_byte: range.end_byte, object: !!range.object, edit: change } });
const done = ask(source, edit(task, { kind: "update", status: "done", today, filter: "#task" }));
assert.equal(apply(source, done), source.replace("- [ ] Sweep floors [due:: 2026-12-11] [repeat:: every week] #task",
  "- [x] Sweep floors [due:: 2026-12-11] [repeat:: every week] #task [completion:: 2026-12-11]"));
assert.equal(done.next_line, "- [ ] Sweep floors [due:: 2026-12-18] [repeat:: every week] #task");
const cancelled = ask(source, edit(task, { kind: "update", status: "cancelled", today, filter: "#task" }));
assert.equal(cancelled.next_line, null, "cancelling ends the repeat");
const objectDone = apply(object, ask(object, edit(own, { kind: "update", status: "done", today, filter: "#task" })));
assert.ok(objectDone.includes("completion: 2026-12-11\n") && objectDone.endsWith("---\nWords.\n"), objectDone);
assert.equal(call(source, "{}")[0], 5);
assert.equal(call(source, edit({ start_byte: 3, end_byte: 4 }, { kind: "update", status: "done", today }))[0], 5);

// Quick words, natural dates, and a new line in the note's own line endings.
const quick = ask("", { op: "quick", text: "Call Ada tomorrow important #phone", today });
assert.deepEqual(quick, { text: "Call Ada", fields: { due: "2026-12-12", priority: "high" }, tags: ["phone"] });
assert.equal(ask("", { op: "date", text: "next friday", today }).date, "2026-12-18");
assert.equal(ask("", { op: "date", text: "whenever", today }).date, null);
assert.equal(ask("a\r\n", { op: "add", text: "Call", fields: { due: "tomorrow" }, tags: [], filter: "#task", today }).replacement,
  "- [ ] Call #task [due:: 2026-12-12]\r\n");

// Queries run over the tasks the host collected; a bad line is named.
const tasks = [
  { path: "Work.md", line: 1, start_byte: 0, end_byte: 10, status: "open", text: "Late", due: "2026-12-20", tags: [] },
  { path: "Work.md", line: 2, start_byte: 11, end_byte: 21, status: "open", text: "Soon", due: "2026-12-11", tags: [] },
  { path: "Work.md", line: 3, start_byte: 22, end_byte: 32, status: "done", text: "Done", tags: [] },
];
const query = (text) => call(text, { op: "query", today, tasks });
assert.deepEqual(query("not done\nsort by due\nlimit 2")[1].tasks.map(({ text }) => text), ["Soon", "Late"]);
assert.deepEqual(query("filter by function task.descriptionWithoutTags.startsWith('L')")[1].tasks.map(({ text }) => text), ["Late"]);
const [badCode, bad] = query("frobnicate everything");
assert.equal(badCode, 5);
assert.equal(bad.code, "invalid_task_query");
assert.ok(bad.message.includes("frobnicate everything"), JSON.stringify(bad));
console.log("web_tasks_abi: list, edits, objects, quick words, dates and queries OK");
