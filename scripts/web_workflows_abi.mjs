// Calls the lazily loaded workflows module (pkm_workflows.wasm) the way
// apps/web/src/core.ts does: no imports, same ABI as pkm_web. Covers
// Bases evaluation, daily notes, object types and creation, convention
// detection, the seed plan, the tag tree/notes/rename planner, the note
// graph and similar pairs, conflict copies and version comparison, and
// table formula recalculation. Usage: node scripts/web_workflows_abi.mjs WASM_FILE
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_workflows.wasm");
const module = await WebAssembly.compile(bytes);
assert.equal(WebAssembly.Module.imports(module).length, 0, "the workflows module must have no imports");
const { exports: wasm } = await WebAssembly.instantiate(module, {});
for (const name of ["pkm_alloc", "pkm_free", "pkm_result_ptr", "pkm_result_len", "pkm_query_base", "pkm_base_update", "pkm_base_ask", "pkm_base_page", "pkm_base_source", "pkm_graph", "pkm_similar_pairs", "pkm_file_backlinks", "pkm_tag_tree", "pkm_tag_notes", "pkm_tag_rename_plan", "pkm_conflicts", "pkm_compare", "pkm_kinship", "pkm_moved_note", "pkm_daily_path", "pkm_daily_plan", "pkm_daily_dates", "pkm_rules_call", "pkm_object_types", "pkm_create_object", "pkm_detect_conventions", "pkm_seed_plan"]) {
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
// Backlinks to an attachment: an embed with its block context, a never
// linked file answers an empty list, and a bad request is refused.
const [fileStatus, fileLinks] = callRaw("pkm_file_backlinks", JSON.stringify({
  target: "Assets/Chart.png",
  paths: ["Assets/Chart.png", "Report.md", "Loose.txt"],
  notes: [{ path: "Report.md", text: "The figure ![[Chart.png|300]] shows it.\n" }],
}));
assert.equal(fileStatus, 0, JSON.stringify(fileLinks));
assert.equal(fileLinks.total, 1);
assert.equal(fileLinks.links[0].path, "Report.md");
assert.equal(fileLinks.links[0].embed, true);
assert.equal(fileLinks.links[0].context.context, "The figure ![[Chart.png|300]] shows it.");
assert.deepEqual(callRaw("pkm_file_backlinks", JSON.stringify({ target: "Loose.txt", paths: ["Loose.txt"], notes: [] })),
  [0, { links: [], total: 0 }]);
assert.equal(callRaw("pkm_file_backlinks", "{}")[0], 5);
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
// The rows a page keeps give the same view, and more of it by its id.
for (const [at, { notes, ...request }] of baseRequests.entries()) {
  const whole = JSON.parse(baseResults[at]);
  const files = notes.map((note) => ({ size: 0, mtime_ms: null, ctime_ms: null, text: "", ...note }));
  assert.equal(callRaw("pkm_base_update", JSON.stringify({ clear: true, files }))[0], 0);
  const { view = 0, ...rest } = request;
  const [askCode, answer] = callRaw("pkm_base_ask", JSON.stringify({ ...rest, ask: { view, rows: 1000, properties: true } }));
  assert.equal(askCode, 0, JSON.stringify(answer));
  for (const part of ["total", "columns", "views", "summaries", "properties", "definition", "groupBy", "unsupported"]) assert.deepEqual(answer[part], whole[part], `kept rows: ${part}`);
  const rowsOf = ({ groups }) => groups.map(({ key, rows }) => ({ key, rows }));
  assert.deepEqual(rowsOf(answer), rowsOf(whole));
  const [pageCode, page] = callRaw("pkm_base_page", JSON.stringify({ id: answer.id, ask: { paths: { from: 0, count: 1000 } } }));
  assert.equal(pageCode, 0);
  assert.deepEqual(page.paths, whole.groups.flatMap((group) => group.rows.map((row) => row.path)));
}
assert.deepEqual(callRaw("pkm_base_page", JSON.stringify({ id: "none", ask: {} })), [0, null]);
assert.equal(callRaw("pkm_base_ask", "{}")[0], 5);
// A saved base's path gives `this` its file: this.file.folder is "Views".
const [thisCode, thisResult] = callRaw("pkm_query_base", JSON.stringify({
  base: "formulas:\n  folder: 'this.file.folder'\nviews:\n  - type: table\n    name: T\n    order: [formula.folder]\n",
  path: "Views/Projects.base",
  now_ms: 0,
  notes: [{ path: "Views/Kanban.md", size: 0, mtime_ms: null, text: "" }],
}));
assert.equal(thisCode, 0, JSON.stringify(thisResult));
assert.equal(thisResult.groups[0].rows[0].cells[0], "Views");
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
assert.equal(dailyPlan.source, "---\ndate: 2026-12-09\n---\n# 2026-12-09\n\n08:15\n\n## Carried over\n\n- [ ] Pump check\n- [/] Working\n");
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


// Object types and creation: defaults filled, typed errors, and the base source.
const TYPES = JSON.stringify({ version: 1, types: [{ name: "Person", folder: "People", template: "Templates/Person.md", properties: [{ key: "company", kind: "text" }] }] });
{
  const [code, value] = call("pkm_object_types", { json: TYPES });
  assert.equal(code, 0, JSON.stringify(value));
  assert.equal(value.version, 1);
  assert.equal(value.types[0].name, "Person");
  assert.equal(value.types[0].icon, "file");
  assert.equal(value.types[0].file_name, "{{title}}");
  assert.equal(value.types[0].base, "People/Person.base");
  assert.equal(value.types[0].view.kind, "table");
  assert.equal(call("pkm_object_types", { json: null })[0], 0);
  const [badCode, bad] = call("pkm_object_types", { json: "{oops" });
  assert.equal(badCode, 10);
  assert.equal(bad.code, "invalid_json");
  assert.equal(call("pkm_object_types", JSON.parse('"notanobject"'))[0], 5);
}
{
  const [code, value] = call("pkm_create_object", {
    types: TYPES, type: "Person", title: "Ada Lovelace",
    properties: { company: "Analytical Engines" },
    template: "---\ncompany:\n---\n\nNotes.\n",
    now: { year: 2026, month: 12, day: 9, hour: 9, minute: 5 },
  });
  assert.equal(code, 0, JSON.stringify(value));
  assert.equal(value.path, "People/Ada Lovelace.md");
  assert.ok(value.source.includes("type: Person"), value.source);
  assert.ok(value.source.includes("# Ada Lovelace"), value.source);
  assert.equal(value.base.path, "People/Person.base");
  assert.ok(value.base.source.startsWith("filters: 'type == \"Person\""), value.base.source);
  const [missCode, miss] = call("pkm_create_object", {
    types: TYPES, type: "Project", title: "Apollo", template: "x",
    now: { year: 2026, month: 12, day: 9, hour: 9, minute: 5 },
  });
  assert.equal(missCode, 10);
  assert.equal(miss.code, "unknown_type");
}
// The seed plan: the same files a new vault starts with.
{
  const [code, plan] = call("pkm_seed_plan", { today: "2026-12-11" });
  assert.equal(code, 0, JSON.stringify(plan));
  assert.ok(Array.isArray(plan.files) && plan.files.length > 0, JSON.stringify(plan).slice(0, 200));
  assert.ok(!plan.files.some((f) => f.path === ".frostflake/types.json"), JSON.stringify(plan.files.map((f) => f.path)));
  assert.ok(plan.files.some((f) => f.path === "Templates/Person.md"), JSON.stringify(plan.files.map((f) => f.path)));
  assert.ok(plan.files.some((f) => f.path === "Daily/2026-12-11.md"), JSON.stringify(plan.files.map((f) => f.path)));
  assert.equal(call("pkm_seed_plan", {})[0], 5);
}
// The user's own rules: read, preview and a capture that follows them.
{
  const rules = JSON.stringify({ version: 1, inbox: { rule: { match: "any", conditions: [{ tag: "inbox" }] } } });
  const [status, plan] = call("pkm_rules_call", { rules, request: { op: "capture", objects: false, folder: null, title: "Idea", body: "", source: "app", created: "2026-12-23T10:00:00", tags: [] } });
  assert.equal(status, 0);
  assert.equal(plan.folder, "Inbox");
  assert.match(plan.source, /tags: \[inbox\]/);
  const [refused, problem] = call("pkm_rules_call", { rules: "{", request: { op: "read" } });
  assert.notEqual(refused, 0);
  assert.equal(problem.code, "invalid_rules");
}

console.log("Web workflows ABI passed: Bases as native, daily notes, object types and creation, conventions, tags, graph, attachment backlinks, similar pairs, conflicts, seed plan; no Markdown recalculation; no imports");
