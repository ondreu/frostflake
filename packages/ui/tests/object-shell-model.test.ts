import assert from "node:assert/strict";
import { test } from "node:test";
import type { ObjectType, SchemaChangePlan } from "../src/host.ts";
import {
  appendText, databaseRows, initialMapping, inboxOrder, mappedProperties, mappingCounts, mappingMode, newMenuEntries,
  objectRows, operationProblem, panelModes, planInboxAction, propertyKeyProblem, remap, resolvePanelMode, restorePatch,
  schemaChangeSummary, toInboxItem,
} from "../src/object-shell-model.ts";

const type = (name: string, plural: string, properties: ObjectType["properties"] = [], icon = "file"): ObjectType => ({
  name, plural, icon, folder: plural, file_name: "{{title}}", template: `Templates/${name}.md`,
  base: `Views/${plural}.base`, properties,
  view: { kind: "table", columns: [], sort: [] },
});
const note = type("Note", "Notes");
const task = type("Task", "Tasks", [{ key: "status", kind: "text" }, { key: "due", kind: "date" }], "tasks");
const person = type("Person", "People", [{ key: "company", kind: "text" }, { key: "met", kind: "date" }, { key: "tags", kind: "list" }], "user");
const inbox = type("Inbox item", "Inbox");
const file = type("File", "Files", [{ key: "file", kind: "text" }]);

test("an object notebook shows only Objects; a folder notebook keeps Files and Tags and adds Databases", () => {
  assert.deepEqual(panelModes("objects", true), ["objects"]);
  assert.deepEqual(panelModes("folders", true), ["files", "tags", "databases"]);
  assert.deepEqual(panelModes(undefined, true), ["files", "tags", "databases"]);
  assert.deepEqual(panelModes(null, false), ["files", "databases"]);
  assert.equal(resolvePanelMode("files", panelModes("objects", true)), "objects");
  assert.equal(resolvePanelMode("tags", panelModes("objects", true)), "objects");
  assert.equal(resolvePanelMode("objects", panelModes("folders", true)), "databases");
  assert.equal(resolvePanelMode("tags", panelModes("folders", true)), "tags");
  assert.equal(resolvePanelMode(null, panelModes("folders", true)), "files");
});

test("Objects lists each type with its count, then the file kinds; templates and the File type's own row are not repeated", () => {
  const paths = [
    "Templates/Task.md", "Templates/Note.md", "Templates/File.md",
    "Tasks/One.md", "Tasks/Two.md", "Tasks/Deep/Nested.md", "Notes/Idea.md",
    "Tables/Budget.csv", "Tables/Raw.tsv", "Drawings/Sketch.excalidraw.md", "Canvases/Map.canvas",
    "Views/Tasks.base", "Views/Notes.base", "Attachments/report.pdf", "Files/report.pdf.md",
    ".frostflake/notebook.json",
  ];
  const rows = objectRows([note, task, file], paths);
  assert.deepEqual(rows.map((row) => [row.label, row.count]), [
    ["Note", 1], ["Task", 2], ["Tables", 2], ["Drawings", 1], ["Canvases", 1], ["Views", 2], ["Files", 1],
  ]);
  const files = rows.find((row) => row.id === "files");
  assert.equal(files?.kind === "files" && files.type?.name, "File");
  assert.ok(!rows.some((row) => row.kind === "files" && row.paths.some((path) => path.startsWith("Templates/"))));
  // Without a File type, the loose attachments are the Files.
  const loose = objectRows([note], ["Attachments/a.pdf", "Notes/x.md"]).find((row) => row.id === "files");
  assert.deepEqual(loose?.kind === "files" && loose.paths, ["Attachments/a.pdf"]);
});

test("the New menu offers only typed creation: last used type first, Note by default, then table, drawing and canvas", () => {
  const entries = newMenuEntries([person, note, task, file], null, { drawing: true, files: true });
  assert.deepEqual(entries.map((entry) => entry.label), ["New Note", "New Person", "New Task", "New table", "New drawing", "New canvas"]);
  assert.ok(!entries.some((entry) => /folder/i.test(entry.label) || entry.label === "New note"));
  assert.deepEqual(newMenuEntries([person, note, task], "Task", { drawing: false, files: false }).map((entry) => entry.label),
    ["New Task", "New Person", "New Note"]);
  assert.deepEqual(newMenuEntries([person, note], "Gone", { drawing: false, files: false }).map((entry) => entry.label),
    ["New Note", "New Person"]);
});

test("Databases lists every .base once and shows the folder only when names repeat", () => {
  const rows = databaseRows(["Projects/Board.base", "Board.base", "Reading/Books.base", "Reading/Books.base", "Notes/a.md", ".hidden/x.base"]);
  assert.deepEqual(rows, [
    { path: "Board.base", label: "Board", detail: "/" },
    { path: "Projects/Board.base", label: "Board", detail: "Projects" },
    { path: "Reading/Books.base", label: "Books", detail: "" },
  ]);
});

const plan = (files: SchemaChangePlan["files"]): SchemaChangePlan => ({ id: "p", files, registry_revision: null });
const splice = { start_byte: 0, end_byte: 0, replacement: "x" };

test("the schema dialog states the exact counts from the preview", () => {
  const tasks = Array.from({ length: 41 }, (_, index) => ({ path: `Tasks/T${index}.md`, expected_revision: "r", splice }));
  const add = schemaChangeSummary(task, { action: "add", key: "due", kind: "date" },
    plan([{ path: "Templates/Task.md", expected_revision: "r", splice }, ...tasks]));
  assert.equal(add.sentence, "Adds due to 41 Tasks and the Task template.");
  assert.equal(add.valueNote, "");
  const one = schemaChangeSummary(task, { action: "add", key: "due", kind: "date" },
    plan([{ path: "Tasks/T.md", expected_revision: "r", splice }, { path: "Tasks/U.md", expected_revision: "r", splice: null }]));
  assert.equal(one.sentence, "Adds due to 1 Task.");
  const removed = schemaChangeSummary(task, { action: "remove", key: "status" }, plan([
    { path: "Templates/Task.md", expected_revision: "r", splice, former_value: "" },
    { path: "Tasks/A.md", expected_revision: "r", splice, former_value: "open" },
    { path: "Tasks/B.md", expected_revision: "r", splice, former_value: null },
    { path: "Tasks/C.md", expected_revision: "r", splice, former_value: ["x"] },
  ]));
  assert.equal(removed.sentence, "Removes status from 3 Tasks and the Task template.");
  assert.equal(removed.valueNote, "2 of them have a value for status; after this it is kept only in version history.");
  const renamed = schemaChangeSummary(task, { action: "rename", key: "status", to: "state" }, plan([
    { path: "Tasks/A.md", expected_revision: "r", splice, former_value: "open" },
  ]));
  assert.equal(renamed.sentence, "Renames status to state in 1 Task.");
  assert.equal(renamed.valueNote, "1 of them have a value for status; it moves to state.");
  for (const summary of [add, removed, renamed]) {
    assert.doesNotMatch(`${summary.title} ${summary.sentence} ${summary.valueNote}`, /fingerprint|receipt|journal|frontmatter/i);
  }
});

test("refusals are plain sentences without internal words", () => {
  for (const code of ["conflict", "invalid_receipt", "property_kind_mismatch", "duplicate_destination_property", "exists", "whatever"]) {
    const sentence = operationProblem({ kind: "failed", code });
    assert.match(sentence, /\.$/);
    assert.doesNotMatch(sentence, /fingerprint|receipt|journal|frontmatter|_/i);
    assert.match(sentence, /nothing was changed|read-only/i);
  }
  assert.equal(propertyKeyProblem("", []), "Give the property a name.");
  assert.match(propertyKeyProblem("type", []), /used by Frostflake/);
  assert.match(propertyKeyProblem("due", ["due"]), /already has/);
  assert.match(propertyKeyProblem("a:b", []), /Use letters/);
  assert.equal(propertyKeyProblem("due date", []), "");
});

test("the mapping keeps same-named properties, renames, drops, or starts from the template", () => {
  const start = initialMapping([["type", "Inbox item"], ["title", "Ada"], ["company", "Analytical"], ["created", "2026-12-20"],
    ["processed", false], ["processed_to", null], ["source", "web"], ["tags", ["a", "b"]]], person);
  assert.deepEqual(start.rows.map((row) => [row.from, row.to]), [["title", null], ["company", "company"], ["created", null], ["tags", "tags"]]);
  const renamed = remap(start, "created", "met");
  assert.deepEqual(mappingMode(renamed), { mode: "map", mapping: { title: null, company: "company", created: "met", tags: "tags" } });
  // Taking a destination another row held frees it there.
  const moved = remap(renamed, "title", "company");
  assert.deepEqual(mappingMode(moved), { mode: "map", mapping: { title: "company", company: null, created: "met", tags: "tags" } });
  assert.deepEqual(mappingCounts(moved), { kept: 3, dropped: 1 });
  assert.deepEqual(mappedProperties(renamed, person), { company: "Analytical", met: "2026-12-20", tags: "a, b" });
  const template = { ...renamed, mode: "template" as const };
  assert.deepEqual(mappingMode(template), { mode: "template" });
  assert.deepEqual(mappedProperties(template, person), {});
  assert.deepEqual(mappingCounts(template), { kept: 0, dropped: 4 });
});

test("the object Inbox puts unprocessed items first and keeps processed ones with their destination", () => {
  const order = inboxOrder([
    { path: "Inbox/Old.md", properties: [["type", "Inbox item"], ["processed", false], ["created", "2026-12-01"]] },
    { path: "Inbox/New.md", properties: [["type", "Inbox item"], ["processed", false], ["created", "2026-12-20"], ["source", "web"]] },
    { path: "Inbox/Done.md", properties: [["type", "Inbox item"], ["processed", true], ["processed_to", "[[People/Ada]]"], ["created", "2026-12-10"]] },
    { path: "Inbox/Done2.md", properties: [["type", "Inbox item"], ["processed", "true"], ["processed_to", null], ["created", "2026-12-11"]] },
    { path: "Notes/Other.md", properties: [["type", "Note"]] },
  ]);
  assert.deepEqual(order.open.map((item) => item.path), ["Inbox/New.md", "Inbox/Old.md"]);
  assert.deepEqual(order.processed.map((item) => [item.path, item.processedTo]), [["Inbox/Done2.md", ""], ["Inbox/Done.md", "People/Ada"]]);
  assert.equal(order.open[0].source, "web");
  assert.equal(toInboxItem({ path: "Notes/x.md", properties: [["type", "Note"]] }), null);
});

test("the three Inbox actions plan the processed record, and Append adds a dated heading keeping line endings", () => {
  assert.deepEqual(planInboxAction({ kind: "processed" }), { mark: { set: { processed: true } } });
  assert.deepEqual(planInboxAction({ kind: "convert", type: "Person" }, { path: "People/Ada.md" }),
    { mark: { set: { processed: true, processed_to: "[[People/Ada]]" } } });
  const day = new Date(2026, 11, 20);
  const appended = planInboxAction({ kind: "append", target: "Projects/Plan.md" },
    { target: "# Plan\r\nLine\r\n", body: "\nCaptured thought\nsecond line\n\n", day });
  assert.deepEqual(appended.mark, { set: { processed: true, processed_to: "[[Projects/Plan]]" } });
  assert.equal(appended.append, "\r\n## 2026-12-20\r\n\r\nCaptured thought\r\nsecond line\r\n");
  assert.equal(appendText("# Plan", "x", day), "\n\n## 2026-12-20\n\nx\n");
  assert.equal(appendText("", "x", day), "## 2026-12-20\n\nx\n");
});

test("Undo restores the exact earlier bytes over the current text", () => {
  const current = "\uFEFF---\ntype: Inbox item\nprocessed: true\n---\nnaïve\n";
  const patch = restorePatch(current, "earlier");
  assert.equal(patch.startByte, 0);
  assert.equal(patch.endByte, new TextEncoder().encode(current).length);
  assert.equal(patch.replacement, "earlier");
});

test("a converted object gets the captured text below its own body", async () => {
  const { convertBodyText } = await import("../src/object-shell-model.ts");
  assert.equal(convertBodyText("---\ntype: Person\n---\n# Ada\n", "\nMet at the fair\n"), "\nMet at the fair\n");
  assert.equal(convertBodyText("# Ada", "x\r\ny"), "\n\nx\ny\n");
  assert.equal(convertBodyText("# Ada\r\n", "x\ny"), "\r\nx\r\ny\r\n");
  assert.equal(convertBodyText("# Ada\n", "  \n"), "");
  assert.equal(convertBodyText("# Welcome capture\n", "# Welcome capture\n\nAn item.\n", "Welcome capture"), "\nAn item.\n");
  assert.equal(convertBodyText("# Other\n", "# Welcome capture\n\nAn item.\n", "Other"), "\n# Welcome capture\n\nAn item.\n");
});

test("the switcher names each object's type and hides templates", async () => {
  const { objectTypeLabel } = await import("../src/object-shell-model.ts");
  assert.equal(objectTypeLabel("Tasks/Plan.md", [note, task, person]), "Task");
  assert.equal(objectTypeLabel("People/Ada.md", [note, task, person]), "Person");
  assert.equal(objectTypeLabel("Tables/Budget.csv", [note]), "Table");
  assert.equal(objectTypeLabel("Drawings/S.excalidraw.md", [note]), "Drawing");
  assert.equal(objectTypeLabel("Canvases/M.canvas", [note]), "Canvas");
  assert.equal(objectTypeLabel("Views/Tasks.base", [note]), "View");
  assert.equal(objectTypeLabel("Attachments/a.pdf", [note]), "File");
  assert.equal(objectTypeLabel("Templates/Task.md", [task]), null);
});
