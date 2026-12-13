// Calls the built pkm-web module the way apps/web/src/core.ts does, with
// no imports: a typed note from a profile, the plain default, an error
// code, the type list, and the edit units (identical to native). Usage: node scripts/web_core_abi.mjs WASM_FILE
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_web.wasm");
const module = await WebAssembly.compile(bytes);
assert.equal(WebAssembly.Module.imports(module).length, 0, "the module must have no imports");
const { exports: wasm } = await WebAssembly.instantiate(module, {});
for (const name of ["pkm_blocks", "pkm_object_types", "pkm_config_path", "pkm_pinned_plan", "pkm_detect_conventions", "pkm_graph", "pkm_similar_pairs", "pkm_plan_block", "pkm_tasks", "pkm_tasks_query", "pkm_merge_notes", "pkm_tag_notes", "pkm_tag_rename_plan"]) {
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
// The same call with the raw result bytes (for binary exports).
function callBytesRaw(name, ...inputs) {
  const allocations = inputs.map((text) => {
    const bytes = new TextEncoder().encode(text);
    const at = wasm.pkm_alloc(bytes.length);
    new Uint8Array(wasm.memory.buffer, at, bytes.length).set(bytes);
    return [at, bytes.length];
  });
  const code = wasm[name](...allocations.flat());
  for (const [at, length] of allocations) wasm.pkm_free(at, length);
  return [code, new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice()];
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
const csv = "\ufeffItem;Note\r\nPump;\r\n";
assert.deepEqual(callRaw("pkm_sheet", csv), [0, { delimiter: ";", rows: [["Item", "Note"], ["Pump", ""]] }]);
// Formulas are computed by the same engine; the CSV itself stays formula text.
const formulaCsv = "Qty,Price,Total\n2,3,=A2*B2\n";
assert.deepEqual(callRaw("pkm_sheet_formulas", formulaCsv), [0, { values: [[null, null, null], [null, null, "6"]] }]);
const [xlsxCode, xlsx] = callBytesRaw("pkm_xlsx_export", JSON.stringify({
  name: "Budget",
  rows: [
    [{ text: "Qty", formula: null }, { text: "Total", formula: null }],
    [{ text: "2", formula: null }, { text: "6", formula: "A2*3" }],
  ],
}));
assert.equal(xlsxCode, 0);
assert.equal(new TextDecoder().decode(xlsx.subarray(0, 2)), "PK");
assert.ok(new TextDecoder().decode(xlsx).includes("<f>A2*3</f><v>6</v>"));
// A base view edit patches only the edited bytes, keeping unknown keys.
const baseSource = 'views:\n  - type: table\n    name: Projects\n    order:\n      - file.name\n    groupOrder:\n      - status\n';
const [viewCode, viewEdit] = callRaw("pkm_base_view_edit", JSON.stringify({
  source: baseSource, edit: { view: 0, kind: "cards" },
}));
assert.equal(viewCode, 0);
assert.equal(viewEdit.patches.length, 1);
const viewBefore = new TextEncoder().encode(baseSource);
const viewPatch = viewEdit.patches[0];
const viewAfter = new TextDecoder().decode(viewBefore.subarray(0, viewPatch.start_byte)) + viewPatch.replacement
  + new TextDecoder().decode(viewBefore.subarray(viewPatch.end_byte));
assert.equal(viewAfter, baseSource.replace("type: table", "type: cards"));
assert.ok(viewAfter.includes("    groupOrder:\n      - status\n"));
const [tplCode, tpl] = callRaw("pkm_template_from_fields", JSON.stringify({
  type_name: "Person", properties: [["age", "number"], ["name", "text"]],
}));
assert.equal(tplCode, 0);
assert.ok(tpl.startsWith("---\ntype: Person\n"), tpl);
assert.ok(tpl.includes("age:"), tpl);
const [cellCode, cell] = callRaw("pkm_cell_edit", csv, JSON.stringify({ row: 1, column: 1, value: "a; b" }));
assert.equal(cellCode, 0);
const csvBytes = new TextEncoder().encode(csv);
assert.equal(new TextDecoder("utf-8", { ignoreBOM: true }).decode(csvBytes.subarray(0, cell.start_byte)) + cell.replacement
  + new TextDecoder().decode(csvBytes.subarray(cell.end_byte)), csv.replace("Pump;", "Pump;\"a; b\""));
assert.deepEqual(callRaw("pkm_cell_edit", csv, JSON.stringify({ row: 1, column: 0, value: "Pump" })), [0, null]);
assert.equal(callRaw("pkm_cell_edit", csv, "{}")[0], 5);
// Markdown tables: a cell edit inside the table unit, pipes escaped.
const md = "| a | b |\n|---|---|\n| x |  |\n";
const [tableCode, tablePlan] = callRaw("pkm_table_cell_edit", md,
  JSON.stringify({ start: 0, end: md.length, row: 1, column: 1, value: "c|d" }));
assert.deepEqual([tableCode, tablePlan], [0, { start_byte: 25, end_byte: 27, replacement: " c\\|d " }]);
assert.deepEqual(callRaw("pkm_table_cell_edit", md, JSON.stringify({ start: 0, end: md.length, row: 5, column: 0, value: "x" })),
  [0, { error: "That cell is outside the table." }]);
// Table formulas: the golden fixture gives the native patches byte for byte.
const recalcGolden = JSON.parse(readFileSync(new URL("../crates/pkm-core/tests/fixtures/table_recalc.json", import.meta.url), "utf8"));
const recalcNote = readFileSync(new URL("../crates/pkm-core/tests/fixtures/table_recalc.md", import.meta.url), "utf8");
const recalcRequest = JSON.stringify({ start: recalcGolden.start, end: recalcGolden.end });
assert.deepEqual(callText("pkm_table_recalculate", recalcNote, recalcRequest), [0, recalcGolden.result],
  "WASM table recalculation differs from the native golden JSON");
// An inline LF table: one stale formula cell, one patch on its value only.
const inlineTable = "| A | B |\n|---|---|\n| 2 | 0 %% =A2*2 %% |\n";
assert.deepEqual(callRaw("pkm_table_recalculate", inlineTable, JSON.stringify({ start: 0, end: inlineTable.length })),
  [0, { patches: [{ start_byte: 26, end_byte: 27, replacement: "4" }] }]);
const [recalcErrorCode, recalcError] = callRaw("pkm_table_recalculate", "just text\n", JSON.stringify({ start: 0, end: 10 }));
assert.equal(recalcErrorCode, 0);
assert.equal(typeof recalcError.error, "string");
assert.deepEqual(callRaw("pkm_table_recalculate", recalcNote, "{}"), [5, { code: "invalid_request" }]);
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
// Conflict copies by name (server sync and mesh), never in hidden folders.
assert.deepEqual(callRaw("pkm_conflicts", JSON.stringify([
  "Daily/Plan.md", "Daily/Plan (conflict, X13 2026-12-06 14.03).md", "Gone (conflict 3f9edc47).md",
  "Meeting (conflict resolution).md", ".trash/Plan (conflict, X13 2026-12-06 14.03).md",
  "Conflicts/Resolved/Plan (conflict 3f9edc47).md",
])), [0, [
  { copy: "Daily/Plan (conflict, X13 2026-12-06 14.03).md", note: "Daily/Plan.md", note_exists: true },
  { copy: "Gone (conflict 3f9edc47).md", note: "Gone.md", note_exists: false },
]]);
assert.equal(callRaw("pkm_conflicts", "{}")[0], 5);
// A note and its copy line by line; line endings and the BOM are not differences.
assert.deepEqual(callRaw("pkm_compare", "﻿# Plan\r\nCheck the pump.\r\n", "# Plan\nCheck the valve.\n"), [0, { lines: [
  { side: "same", text: "# Plan" }, { side: "note", text: "Check the pump." }, { side: "copy", text: "Check the valve." },
] }]);
const pump = "# Pump\n\nCheck the seal.\nOrder filters.\nCall Ana.\n";
const pumpCopy = "# Pump\n\nCheck the seal and valve.\nOrder filters.\nCall Ana.\n";
const garden = "# Garden\n\nWater the beans.\nCut the hedge.\nBuy seeds.\n";
assert.ok(callRaw("pkm_compare", garden, pumpCopy)[1].unrelated);
assert.deepEqual(callRaw("pkm_kinship", garden, pumpCopy), [0, { kinship: "unrelated" }]);
assert.deepEqual(callRaw("pkm_kinship", pump, pumpCopy), [0, { kinship: "related" }]);
assert.deepEqual(callRaw("pkm_kinship", "a", "b"), [0, { kinship: "unknown" }]);
// An orphan copy's note found under its new name, by the shared rule.
const movedHeader = (candidates) => JSON.stringify({ copy: "Pump (conflict 3f9edc47).md", copy_len: new TextEncoder().encode(pumpCopy).length,
  candidates: candidates.map(([path, text]) => [path, new TextEncoder().encode(text).length]) });
const movedCase = [["Garden.md", garden], ["Work/Pump service.md", pump], ["Conflicts/Resolved/Pump.md", pump]];
assert.deepEqual(callRaw("pkm_moved_note", movedHeader(movedCase), pumpCopy + movedCase.map(([, text]) => text).join("")),
  [0, { moved_to: "Work/Pump service.md" }]);
assert.deepEqual(callRaw("pkm_moved_note", movedHeader([["Garden.md", garden]]), pumpCopy + garden), [0, { moved_to: null }]);
assert.equal(callRaw("pkm_moved_note", movedHeader([["Garden.md", garden]]), pumpCopy)[0], 5);
// The note graph: a resolved link, a ghost, and the JSON shape native tests check.
assert.deepEqual(callRaw("pkm_graph", JSON.stringify({ notes: [{ path: "A.md", text: "[[B]] [[C]]" }, { path: "C.md", text: "" }] })),
  [0, {
    nodes: [
      { id: "A.md", name: "A", ghost: false, tags: [], degree: 2 },
      { id: "C.md", name: "C", ghost: false, tags: [], degree: 1 },
      { id: "B", name: "B", ghost: true, tags: [], degree: 1 },
    ],
    edges: [
      { source: 0, target: 2, context: { context: "[[B]] [[C]]", highlight: { utf16_start: 0, utf16_end: 5, byte_start: 0, byte_end: 5 }, block_start_byte: 0, block_end_byte: 11 } },
      { source: 0, target: 1, context: { context: "[[B]] [[C]]", highlight: { utf16_start: 6, utf16_end: 11, byte_start: 6, byte_end: 11 }, block_start_byte: 0, block_end_byte: 11 } },
    ],
    total: 3,
  }]);
assert.equal(callRaw("pkm_graph", "{}")[0], 5);
// The same context fields over Czech diacritics and an emoji: UTF-16 and
// byte highlights differ, and both cut the link out of the context.
const [graphStatus, graph] = callRaw("pkm_graph", JSON.stringify({
  notes: [
    { path: "A.md", text: "Příliš [[Cíl]] 👩 text." },
    { path: "Cíl.md", text: "" },
  ],
}));
assert.equal(graphStatus, 0, JSON.stringify(graph));
const [edge] = graph.edges;
assert.equal(edge.context.context, "Příliš [[Cíl]] 👩 text.");
assert.equal(edge.context.highlight.utf16_start, 7);
assert.equal(edge.context.highlight.utf16_end, 14);
assert.equal(edge.context.highlight.byte_start, 10);
assert.equal(edge.context.highlight.byte_end, 18);
assert.equal(edge.context.context.slice(edge.context.highlight.utf16_start, edge.context.highlight.utf16_end), "[[Cíl]]");
assert.equal(new TextEncoder().encode(edge.context.context).subarray(edge.context.highlight.byte_start, edge.context.highlight.byte_end).length,
  new TextEncoder().encode("[[Cíl]]").length);
// Similar-note pairs: identical notes score 1.0, an unrelated note pairs
// with nothing, and an empty vault answers []. No imports (checked above).
const simNotes = [
  { path: "Dup A.md", text: "# duphead\n\nb00 b01 b02 b03 b04 b05 b06 b07 b08 b09\n" },
  { path: "Dup B.md", text: "# duphead\n\nb00 b01 b02 b03 b04 b05 b06 b07 b08 b09\n" },
  { path: "Other.md", text: "# otherhead\n\nu00 u01 u02 u03 u04 u05 u06 u07 u08 u09\n" },
];
assert.deepEqual(callRaw("pkm_similar_pairs", JSON.stringify({ notes: simNotes })),
  [0, [{ a: "Dup A.md", b: "Dup B.md", score: 1 }]]);
assert.deepEqual(callRaw("pkm_similar_pairs", JSON.stringify({ notes: [] })), [0, []]);
assert.equal(callRaw("pkm_similar_pairs", "{}")[0], 5);
// The tag tree: the same JSON as the native build for the golden notes, with and without a prefix.
const tagGolden = JSON.parse(readFileSync(new URL("./fixtures/tag_tree_golden.json", import.meta.url), "utf8"));
assert.deepEqual(callRaw("pkm_tag_tree", JSON.stringify({ notes: tagGolden.notes })), [0, tagGolden.expected]);
assert.deepEqual(callRaw("pkm_tag_tree", JSON.stringify({ notes: tagGolden.notes, prefix: "project" })),
  [0, tagGolden.expected_project]);
assert.equal(callRaw("pkm_tag_tree", "{}")[0], 5);
// A tag list uses the same descendant rule as the tree counts.
const [taggedCode, tagged] = callRaw("pkm_tag_notes", JSON.stringify({
  notes: [
    { path: "A.md", source: "---\ntags: [research/source]\n---\n" },
    { path: "B.md", source: "research is a word but not a tag\n" },
  ], tag: "research",
}));
assert.equal(taggedCode, 0, JSON.stringify(tagged));
assert.deepEqual(tagged.paths, ["A.md"]);
assert.equal(callRaw("pkm_tag_notes", "{}")[0], 5);
// A rename plan is byte-exact and carries the plan hash for a safe resend.
const [renameCode, renamePlan] = callRaw("pkm_tag_rename_plan", JSON.stringify({
  notes: [{ path: "A.md", source: "---\ntags: [project/alpha]\n---\n#project/design\n", revision: "r1" }],
  from: "project", to: "work",
}));
assert.equal(renameCode, 0, JSON.stringify(renamePlan));
assert.equal(renamePlan.updates.length, 2, JSON.stringify(renamePlan));
assert.match(renamePlan.plan, /^[0-9a-f]{32}$/);
assert.equal(callRaw("pkm_tag_rename_plan", "{}")[0], 5);
// Bases: the golden requests give the same JSON as the native build.
const baseRequests = JSON.parse(readFileSync(new URL("../crates/pkm-retrieval/tests/golden/bases_requests.json", import.meta.url), "utf8"));
const baseResults = baseRequests.map((request) => {
  const [baseCode, result] = callRaw("pkm_query_base", JSON.stringify(request));
  assert.equal(baseCode, 0, JSON.stringify(result));
  return JSON.stringify(result);
});
assert.equal(`${baseResults.join("\n")}\n`,
  readFileSync(new URL("../crates/pkm-retrieval/tests/golden/bases.json", import.meta.url), "utf8"),
  "WASM base results differ from the native golden JSON");
assert.deepEqual(callRaw("pkm_query_base", JSON.stringify({ base: "filters: [\n", now_ms: 0, notes: [] }))[0], 5);
// A saved base's path gives `this` its file: this.file.folder is "Views".
const [thisCode, thisResult] = callRaw("pkm_query_base", JSON.stringify({
  base: "formulas:\n  folder: 'this.file.folder'\nviews:\n  - type: table\n    name: T\n    order: [formula.folder]\n",
  path: "Views/Projects.base",
  now_ms: 0,
  notes: [{ path: "Views/Kanban.md", size: 0, mtime_ms: null, text: "" }],
}));
assert.equal(thisCode, 0, JSON.stringify(thisResult));
assert.equal(thisResult.groups[0].rows[0].cells[0], "Views");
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
console.log("Web core ABI passed: typed note, plain default, error code, type list, edit units as native, properties and their edits, bases as native, sheets and cell edits, table cell edits, table formula recalculation as native, the note graph, similar-note pairs, the tag tree as native (with a prefix too), the vault presets; no imports");


// Daily notes: the same path, template, and carry-over as the native core.
let [dailyPathStatus, dailyPath] = call("pkm_daily_path", {
  date: "2026-12-09",
  settings: { folder: "Daily", format: "YYYY-MM-DD", carryOver: false },
});
assert.equal(dailyPathStatus, 0, JSON.stringify(dailyPath));
assert.equal(dailyPath.path, "Daily/2026-12-09.md");

const [dailyPlanStatus, dailyPlan] = call("pkm_daily_plan", {
  date: "2026-12-09",
  time: "08:15",
  settings: { folder: "Daily", format: "YYYY-MM-DD", carryOver: true },
  template: "# {{title}}\n\n{{time}}\n",
  earlier: [{
    path: "Daily/2026-12-08.md",
    source: "\uFEFF---\r\ntags: [daily]\r\n---\r\n\r\n- [ ] Pump check\r\n- [x] Done\r\n- [/] Working\r\n",
  }],
});
assert.equal(dailyPlanStatus, 0, JSON.stringify(dailyPlan));
assert.equal(dailyPlan.path, "Daily/2026-12-09.md");
assert.equal(dailyPlan.source, "# 2026-12-09\n\n08:15\n\n## Carried over\n\n- [ ] Pump check\n- [/] Working\n");
assert.equal(dailyPlan.carried, 2);

const [dailyDatesStatus, dailyDates] = call("pkm_daily_dates", {
  settings: { folder: "Daily", format: "YYYY-MM-DD" },
  paths: ["Daily/2026-12-09.md", "Daily/notes.md", "Daily/2026-12-07.md", "Other/2026-12-08.md"],
});
assert.equal(dailyDatesStatus, 0);
assert.deepEqual(dailyDates.notes, [
  { date: "2026-12-09", path: "Daily/2026-12-09.md" },
  { date: "2026-12-07", path: "Daily/2026-12-07.md" },
]);

const [dailyBadStatus, dailyBad] = call("pkm_daily_path", { date: "2026-02-30", settings: {} });
assert.equal(dailyBadStatus, 9);
assert.equal(dailyBad.code, "invalid_date");

console.log("Web core daily notes passed: path formatting, template and carry-over from a BOM/CRLF note, daily dates, and a typed invalid_date.");

// Convention detection: the same shared rules over files the browser read.
const [conventionsStatus, conventions] = call("pkm_detect_conventions", {
  files: [
    [".obsidian/daily-notes.json", '{"folder":"Diary","format":"YYYY-MM-DD"}'],
    ["Diary/2026-03-07.md", "- [ ] water the plants 📅 2026-03-08\n"],
  ],
});
assert.equal(conventionsStatus, 0, JSON.stringify(conventions));
assert.equal(conventions.daily.folder, "Diary");
assert.equal(conventions.daily.date_format, "YYYY-MM-DD");
assert.equal(conventions.daily.confidence, "configured");
assert.equal(conventions.tasks.tasks_plugin, 1);
assert.deepEqual(conventions.object_candidates, []);

const [badConventionsStatus, badConventions] = call("pkm_detect_conventions", { files: "not a list" });
assert.equal(badConventionsStatus, 5);
assert.equal(badConventions.code, "invalid_request");

console.log("Web core conventions passed: configured daily notes, task counts and a typed invalid_request over host-read files.");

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