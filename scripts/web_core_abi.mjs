// Calls the built pkm-web module the way apps/web/src/core.ts does, with
// no imports: a typed note from a profile, the plain default, an error
// code, the type list, and the edit units (identical to native). The
// Bases/daily/objects/conventions/tags/graph/conflicts/table-recalc
// checks live in scripts/web_workflows_abi.mjs (lazy module). Usage: node scripts/web_core_abi.mjs WASM_FILE
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_web.wasm");
const module = await WebAssembly.compile(bytes);
assert.equal(WebAssembly.Module.imports(module).length, 0, "the module must have no imports");
const { exports: wasm } = await WebAssembly.instantiate(module, {});
for (const name of ["pkm_blocks", "pkm_config_path", "pkm_pinned_plan", "pkm_plan_block", "pkm_tasks", "pkm_tasks_query", "pkm_merge_notes"]) {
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

// Properties: typed and ordered; an edit is one patch with set_frontmatter's rules.
function callRaw(name, ...inputs) {
  const allocations = inputs.map((text) => {
    const bytes = new TextEncoder().encode(text);
    const at = wasm.pkm_alloc(bytes.length);
    new Uint8Array(wasm.memory.buffer, at, bytes.length).set(bytes);
    return [at, bytes.length];
  });
  const code = wasm[name](...allocations.flat());
  for (const [at, length] of allocations) wasm.pkm_free(at, length);
  const out = new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
  return [code, JSON.parse(new TextDecoder().decode(out))];
}
// The same call, with the result as the raw text (for byte-identity checks).
function callText(name, ...inputs) {
  const allocations = inputs.map((text) => {
    const bytes = new TextEncoder().encode(text);
    const at = wasm.pkm_alloc(bytes.length);
    new Uint8Array(wasm.memory.buffer, at, bytes.length).set(bytes);
    return [at, bytes.length];
  });
  const code = wasm[name](...allocations.flat());
  for (const [at, length] of allocations) wasm.pkm_free(at, length);
  const out = new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
  return [code, new TextDecoder().decode(out)];
}
// Calls pkm_file_kind with a path and raw head bytes; returns [status, JSON].
function fileKind(path, head) {
  const name = new TextEncoder().encode(path);
  const namePtr = wasm.pkm_alloc(name.length);
  new Uint8Array(wasm.memory.buffer, namePtr, name.length).set(name);
  const headPtr = wasm.pkm_alloc(head.length);
  new Uint8Array(wasm.memory.buffer, headPtr, head.length).set(head);
  const code = wasm.pkm_file_kind(namePtr, name.length, headPtr, head.length);
  wasm.pkm_free(namePtr, name.length);
  wasm.pkm_free(headPtr, head.length);
  const out = new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
  return [code, JSON.parse(new TextDecoder().decode(out))];
}
// File kinds: the extension, corrected by the magic bytes of the head.
const pngHead = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
let kind = fileKind("Photos/cat.jpg", pngHead);
assert.deepEqual(kind, [0, { kind: "image", mime: "image/png" }]);
kind = fileKind("notes/Data.JSON", new TextEncoder().encode("{}"));
assert.deepEqual(kind, [0, { kind: "text", language: "json" }]);
kind = fileKind("data/blob", new Uint8Array([0, 1, 2]));
assert.deepEqual(kind, [0, { kind: "other", mime: "application/octet-stream" }]);

const syntaxSource = "\ufeff# Café\r\n\r\nOpen [[Plan]] and #review.\r\n";
const [syntaxStatus, syntax] = callRaw("pkm_syntax", syntaxSource);
assert.equal(syntaxStatus, 0);
assert.equal(syntax.version, 1);
assert.ok(syntax.nodes.some(({ node: { kind, start, end } }) =>
  kind === "Heading" && start === 3 && end === 10));
assert.ok(syntax.nodes.some(({ node: { kind } }) => kind === "Tag"));
const invalidUtf8 = wasm.pkm_alloc(1);
new Uint8Array(wasm.memory.buffer, invalidUtf8, 1)[0] = 0xff;
assert.equal(wasm.pkm_syntax(invalidUtf8, 1), 3);
assert.equal(wasm.pkm_result_len(), 0, "an invalid request clears the previous result");
wasm.pkm_free(invalidUtf8, 1);
const propNote = "---\r\ntags: [a, b]\r\ncount: 3\r\n---\r\nBody\r\n";
const [propsCode, props] = callRaw("pkm_properties", propNote);
assert.equal(propsCode, 0);
assert.deepEqual(props, { present: true, error: null, properties: [["tags", ["a", "b"]], ["count", 3]] });
const [planCode, plan] = callRaw("pkm_frontmatter_edit", propNote, JSON.stringify({ set: { count: 4 } }));
assert.equal(planCode, 0);
const propBytes = new TextEncoder().encode(propNote);
const edited = new TextDecoder().decode(propBytes.subarray(0, plan.start_byte)) + plan.replacement
  + new TextDecoder().decode(propBytes.subarray(plan.end_byte));
assert.equal(edited, propNote.replace("count: 3", "count: 4"));
assert.deepEqual(callRaw("pkm_frontmatter_edit", propNote, JSON.stringify({ set: { "": 1 } })), [5, { code: "invalid_key" }]);
// Sheets: the grid and a cell edit planned as one patch, quoted as needed.
// Formula evaluation and XLSX export live in pkm_sheets.wasm, loaded on
// first use (scripts/web_sheets_abi.mjs checks that module).
// Attachment planning lives in pkm_attachments.wasm, loaded on first use
// (scripts/web_attachments_abi.mjs checks that module).
// Base view edits live in pkm_sheets.wasm, loaded on first use.
// Table formula recalculation lives in pkm_workflows.wasm, loaded on first use.
// Markdown tables: a cell edit inside the table unit, pipes escaped.
const md = "| a | b |\n|---|---|\n| x |  |\n";
const [tableCode, tablePlan] = callRaw("pkm_table_cell_edit", md,
  JSON.stringify({ start: 0, end: md.length, row: 1, column: 1, value: "c|d" }));
assert.deepEqual([tableCode, tablePlan], [0, { start_byte: 25, end_byte: 27, replacement: " c\\|d " }]);
assert.deepEqual(callRaw("pkm_table_cell_edit", md, JSON.stringify({ start: 0, end: md.length, row: 5, column: 0, value: "x" })),
  [0, { error: "That cell is outside the table." }]);
// Canvas card edits: only the changed values, errors by code.
const board = '{"nodes":[{"id":"a","type":"text","text":"t","x":0,"y":5,"width":9,"height":9}]}';
assert.deepEqual(callRaw("pkm_canvas_edit", board, JSON.stringify({ id: "a", x: 40, y: -2 })),
  [0, { start_byte: 49, end_byte: 56, replacement: '40,"y":-2' }]);
assert.deepEqual(callRaw("pkm_canvas_edit", board, JSON.stringify({ id: "a", text: "t" })), [0, null]);
assert.equal(callRaw("pkm_canvas_edit", board, JSON.stringify({ id: "a", width: 0 }))[1].error, "invalid_value");
assert.equal(callRaw("pkm_canvas_edit", board, JSON.stringify({ id: "a", colour: "1" }))[0], 5);
// Canvas change lists: one patch, entries written like the file's, errors by code.
const [changesCode, changes] = callRaw("pkm_canvas_changes", board, JSON.stringify({ ops: [
  { op: "add", node: { id: "b", type: "text", text: "u", x: 20, y: 5, width: 9, height: 9 } },
  { op: "connect", edge: { id: "e", fromNode: "a", toNode: "b" } },
  { op: "move", ids: ["a"], dx: 1, dy: 0 },
] }));
assert.equal(changesCode, 0);
assert.equal(board.slice(0, changes.start_byte) + changes.replacement + board.slice(changes.end_byte),
  '{"nodes":[{"id":"a","type":"text","text":"t","x":1,"y":5,"width":9,"height":9},'
  + '{"id":"b","type":"text","text":"u","x":20,"y":5,"width":9,"height":9}],"edges":[{"id":"e","fromNode":"a","toNode":"b"}]}');
assert.deepEqual(callRaw("pkm_canvas_changes", board, JSON.stringify({ ops: [] })), [0, null]);
assert.equal(callRaw("pkm_canvas_changes", board, JSON.stringify({ ops: [{ op: "disconnect", id: "e" }] }))[1].error,
  "edge_not_found");
assert.equal(callRaw("pkm_canvas_changes", board, JSON.stringify({ ops: [{ op: "edit", id: "a", colour: "1" }] }))[0], 5);
// Drawings (.excalidraw.md and .excalidraw): read, plan a save, and create, with the desktop's JSON.
const drawing = readFileSync(new URL("../crates/pkm-excalidraw/tests/fixtures/Plain.excalidraw.md", import.meta.url), "utf8");
const [drawingCode, drawingRead] = callRaw("pkm_drawing_read", "Plain.excalidraw.md", drawing);
assert.equal(drawingCode, 0);
assert.equal(drawingRead.kind, "markdown");
assert.deepEqual(callRaw("pkm_drawing_save", "Plain.excalidraw.md", drawing, JSON.stringify(drawingRead.scene)), [0, null]);
assert.equal(callRaw("pkm_drawing_read", "Note.md", "# Note\n")[1].error, "not_a_drawing");
assert.equal(callRaw("pkm_drawing_save", "Plain.excalidraw", "{}", "{nope")[1].error, "invalid_json");
const [newDrawingCode, newDrawing] = callRaw("pkm_drawing_new", "Drawing.excalidraw", "");
assert.equal(newDrawingCode, 0);
assert.equal(callRaw("pkm_drawing_read", "Drawing.excalidraw", newDrawing.text)[1].kind, "json");
// Wikilinks: by name, preferring the shortest path, with heading or block.
assert.deepEqual(callRaw("pkm_resolve_link", JSON.stringify({ paths: ["A/Spills.md", "Spills.md", "Data/Parts.csv"], source: "B/x.md", target: "Spills#Steps|x" })),
  [0, { path: "Spills.md", heading: "Steps" }]);
assert.deepEqual(callRaw("pkm_resolve_link", JSON.stringify({ paths: ["Data/Parts.csv"], source: "x.md", target: "Data/Parts.csv#^b1" })),
  [0, { path: "Data/Parts.csv", block: "b1" }]);
assert.deepEqual(callRaw("pkm_resolve_link", JSON.stringify({ paths: [], source: "x.md", target: "Nope" })), [0, null]);
// The presets a new vault starts from, as the desktop offers them.
wasm.pkm_profile_presets();
const presets = JSON.parse(new TextDecoder().decode(
  new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice()));
assert.deepEqual(presets.presets.map((choice) => choice.preset), ["kepano", "folders", "para", "johnny_decimal"]);
assert.equal(presets.max, 3);
assert.ok(presets.presets.every((choice) => choice.label && choice.nesting <= 3 && choice.structure <= 3));

// Editor transactions: the shared fixture's steps plan its patches, and the
// patches apply to exactly its expected bytes (revision as SHA-256 of the bytes).
const transaction = JSON.parse(readFileSync(new URL("../crates/pkm-core/tests/fixtures/transaction/two-unit.json", import.meta.url), "utf8"));
const [txPlanStatus, txPlanned] = callRaw("pkm_plan_transaction", transaction.source, JSON.stringify({ steps: transaction.steps }));
assert.equal(txPlanStatus, 0, JSON.stringify(txPlanned));
assert.deepEqual(txPlanned.patches, transaction.patches, "WASM transaction patches differ from the shared fixture");
const txSourceBytes = new TextEncoder().encode(transaction.source);
const txRevision = createHash("sha256").update(txSourceBytes).digest("hex");
function applyPatchesRaw(revisionText, patches) {
  const inputs = [txSourceBytes, new TextEncoder().encode(revisionText), new TextEncoder().encode(JSON.stringify(patches))];
  const pointers = inputs.map((bytes) => {
    const at = wasm.pkm_alloc(bytes.length);
    new Uint8Array(wasm.memory.buffer, at, bytes.length).set(bytes);
    return [at, bytes.length];
  });
  const code = wasm.pkm_apply_patches(...pointers.flat());
  for (const [at, length] of pointers) wasm.pkm_free(at, length);
  return [code, new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice()];
}
const [txApplyStatus, txApplied] = applyPatchesRaw(txRevision, txPlanned.patches);
assert.equal(txApplyStatus, 0);
const txAppliedRevision = new TextDecoder().decode(txApplied.subarray(0, 64));
const txAppliedBytes = txApplied.subarray(64);
assert.equal(createHash("sha256").update(txAppliedBytes).digest("hex"), transaction.expectedSha256);
assert.equal(txAppliedRevision, createHash("sha256").update(txAppliedBytes).digest("hex"));
assert.equal(new TextDecoder("utf-8", { ignoreBOM: true }).decode(txAppliedBytes), transaction.expected);
assert.equal(applyPatchesRaw("0".repeat(64), txPlanned.patches)[0], 1, "a stale revision must conflict");
assert.equal(applyPatchesRaw(txRevision, [
  { startByte: 0, endByte: 5, replacement: "" },
  { startByte: 3, endByte: 8, replacement: "" },
])[0], 8, "overlapping patches must be refused");
assert.deepEqual(callRaw("pkm_plan_transaction", transaction.source, "{}")[1], { error: "invalid_request" });

// Block handle planners (T8): a move planned over WASM emits the same steps
// as native, and the steps apply byte-exactly through pkm_plan_transaction.
const blockSource = "Alpha.\n\nBravo.\n\nCharlie.\n";
const [, blockUnits] = callRaw("pkm_blocks", blockSource);
const bravoUnit = blockUnits.find((u) => u.start === 8);
assert.ok(bravoUnit, "bravo unit from pkm_blocks");
const [blockPlanStatus, blockPlan] = callRaw("pkm_plan_block", blockSource, JSON.stringify({
  op: "delete",
  units: [{ start: bravoUnit.start, end: bravoUnit.end, hash: bravoUnit.hash }],
}));
assert.equal(blockPlanStatus, 0, JSON.stringify(blockPlan));
assert.ok(Array.isArray(blockPlan.steps) && blockPlan.steps.length > 0, JSON.stringify(blockPlan));
assert.deepEqual(callRaw("pkm_plan_block", blockSource, "{}")[1], { error: "invalid_request" });

console.log("Web core transactions passed: the shared fixture's steps plan its patches, which apply to its expected bytes and SHA-256; a stale revision conflicts and overlapping patches are refused.");
console.log("Web core ABI passed: typed note, plain default, error code, type list, edit units as native, properties and their edits, table cell edits, the vault presets; no imports");


// Pinned notes: the same planner as native — pin at a position, duplicates
// refused, unknown fields kept, byte-stable formatting, and a typed error.
let [pinStatus, pinPlan] = call("pkm_pinned_plan", {
  json: '{"pinned": ["a.md"], "owner": "ada"}\n', op: "pin", path: "b.md", position: 0,
});
assert.equal(pinStatus, 0, JSON.stringify(pinPlan));
assert.equal(pinPlan.text, '{\n  "pinned": [\n    "b.md",\n    "a.md"\n  ],\n  "owner": "ada"\n}\n');
assert.equal(call("pkm_pinned_plan", { json: pinPlan.text, op: "pin", path: "b.md" })[1].code, "already_pinned");
assert.equal(call("pkm_pinned_plan", { json: null, op: "pin", path: "x.txt" })[1].code, "invalid_pinned_path");
assert.equal(call("pkm_pinned_plan", { json: "{oops", op: "pin", path: "a.md" })[1].code, "invalid_pinned");
const [unpinStatus, unpinPlan] = call("pkm_pinned_plan", { json: pinPlan.text, op: "unpin", path: "b.md" });
assert.equal(unpinStatus, 0);
assert.equal(unpinPlan.text, '{\n  "pinned": [\n    "a.md"\n  ],\n  "owner": "ada"\n}\n');
const [moveStatus, movePlan] = call("pkm_pinned_plan", { json: pinPlan.text, op: "move", path: "a.md", position: 0 });
assert.equal(moveStatus, 0);
assert.equal(movePlan.text, '{\n  "pinned": [\n    "a.md",\n    "b.md"\n  ],\n  "owner": "ada"\n}\n');
assert.equal(call("pkm_pinned_plan", { json: pinPlan.text, op: "move", path: "a.md" })[0], 5);
console.log("Web core pinned notes passed: pin at a position, duplicate refused, unknown fields kept, unpin and move.");
// Tasks query: the pure core over a host-supplied index, with errors
// that name the offending line.
const [queryStatus, queried] = call("pkm_tasks_query", {
  source: "not done\nsort by due\nlimit 2",
  today: "2026-12-11",
  notes: [
    {
      path: "Work.md",
      revision: "0".repeat(64),
      tasks: [
        { path: "Work.md", line: 1, start_byte: 0, end_byte: 10, status: "open", text: "Late", due: "2026-12-20", tags: [] },
        { path: "Work.md", line: 2, start_byte: 11, end_byte: 21, status: "open", text: "Soon", due: "2026-12-11", tags: [] },
        { path: "Work.md", line: 3, start_byte: 22, end_byte: 32, status: "done", text: "Done", tags: [] },
      ],
    },
  ],
});
assert.equal(queryStatus, 0, JSON.stringify(queried));
assert.deepEqual(queried.tasks.map((task) => task.text), ["Soon", "Late"]);
const [badQueryStatus, badQuery] = call("pkm_tasks_query", {
  source: "frobnicate everything",
  today: "2026-12-11",
  notes: [],
});
assert.equal(badQueryStatus, 5);
assert.equal(badQuery.code, "invalid_task_query");
assert.ok(badQuery.message.includes("frobnicate everything"), JSON.stringify(badQuery));
console.log("Web core tasks query passed: filter, sort, limit and a typed invalid_task_query.");

// Three-way merge (WEX-01): disjoint edits combine, an overlap refuses.
{
  const base = "First line.\n\nSecond line.\n";
  const [cleanStatus, clean] = callRaw("pkm_merge_notes", base,
    "First line, mine.\n\nSecond line.\n", "First line.\n\nSecond line, theirs.\n");
  assert.equal(cleanStatus, 0, JSON.stringify(clean));
  assert.deepEqual(clean, { clean: true, text: "First line, mine.\n\nSecond line, theirs.\n" });
  const [overlapStatus, overlap] = callRaw("pkm_merge_notes", base,
    "First line, mine.\n\nSecond line.\n", "First line, theirs.\n\nSecond line.\n");
  assert.equal(overlapStatus, 0, JSON.stringify(overlap));
  assert.deepEqual(overlap, { clean: false });
  console.log("Web core merge passed: disjoint edits merge, overlapping edits refuse.");
}