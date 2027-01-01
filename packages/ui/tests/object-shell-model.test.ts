import assert from "node:assert/strict";
import { test } from "node:test";
import type { ObjectType } from "../src/host.ts";
import {
  appendText, databaseRows, foldedRows, inboxOrder, linkKey, linkNames, linksFile, missingLinks, newMenuEntries, objectRows, operationProblem, panelModes, propertyKeyProblem, resolvePanelMode,
  toInboxItem,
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

test("an empty type waits in the fold, whatever is open, and only a first object takes it out", () => {
  // Nothing says which list is open, so a click cannot move the row it was on.
  const ids = (paths: string[]) => {
    const { filled, empty } = foldedRows(objectRows([note, person, task], paths), () => true);
    return { filled: filled.map((row) => row.id), empty: empty.map((row) => row.id) };
  };
  const before = ids(["Notes/a.md"]);
  assert.deepEqual(before.filled, ["type:Note"]);
  assert.ok(before.empty.includes("type:Person") && before.empty.includes("type:Task"));
  assert.deepEqual(ids(["Notes/a.md", "People/b.md"]).filled, ["type:Note", "type:Person"]);
  // A new notebook shows everything it can hold: its tables and drawings wait no more than its types.
  assert.deepEqual(ids([]), { filled: objectRows([note, person, task], []).map((row) => row.id), empty: [] });
  assert.ok(["tables", "drawings", "canvases", "artifacts"].every((kind) => ids([]).filled.some((id) => id.includes(kind))), String(ids([]).filled));
});

test("a link leads nowhere when no file has its name or path", () => {
  const paths = ["Notes/Dune.md", "People/Zoë.md", "Files/photo.png.md", "Attachments/photo.png", "Maps/v1.2.md"];
  const keys = ["dune", "notes/dune", "zoe\u0308", "photo.png", "v1.2", "other/dune", "dun", "2026-12-31", "", "maps/v1.2"].map(linkKey);
  assert.deepEqual([...missingLinks(keys, paths)], ["other/dune", "dun"]);
  assert.deepEqual(linkNames(["other/dune", "dune"]), ["other/dune", "dune"], "the name alone finds a file in a longer folder");
  assert.ok(linksFile("Attachments/plan.PDF") && !linksFile("Dr. Smith") && !linksFile("v1.2"));
});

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
    ["Notes", 1], ["Task pages", 2], ["Tables", 2], ["Drawings", 1], ["Canvases", 1], ["Artifacts", 0], ["Views", 2], ["Files", 1],
  ]);
  const files = rows.find((row) => row.id === "files");
  assert.equal(files?.kind === "files" && files.type?.name, "File");
  // Without a File type, the loose attachments are the Files.
  const loose = objectRows([note], ["Attachments/a.pdf", "Notes/x.md"]).find((row) => row.id === "files");
  assert.equal(loose?.count, 1);
});

test("the New menu offers only typed creation: last used type first, Note by default, then table, drawing, canvas and artifact", () => {
  const entries = newMenuEntries([person, note, task, file], null, { drawing: true, files: true });
  assert.deepEqual(entries.map((entry) => entry.label), ["Note", "Person", "Task", "Table", "Drawing", "Canvas", "Artifact"]);
  assert.ok(!entries.some((entry) => /folder/i.test(entry.label)));
  assert.deepEqual(newMenuEntries([note], null, { drawing: false, files: true, recording: true }).at(-1), { kind: "recording", label: "Record audio", icon: "microphone" });
  assert.deepEqual(newMenuEntries([person, note, task], "Task", { drawing: false, files: false }).map((entry) => entry.label),
    ["Task", "Person", "Note"]);
  assert.deepEqual(newMenuEntries([person, note], "Gone", { drawing: false, files: false }).map((entry) => entry.label),
    ["Note", "Person"]);
  // A line under each says what it holds; further templates follow their type; a new type comes last.
  const own = newMenuEntries([{ ...person, templates: ["Templates/Client.md"] }, type("Recipe", "Recipes", [{ key: "serves", kind: "number" }])], null, { drawing: false, files: false, types: true });
  assert.deepEqual(own.map((entry) => [entry.label, entry.kind === "type" ? entry.template : entry.kind]),
    [["Person", undefined], ["Client", "Templates/Client.md"], ["Recipe", undefined], ["New type", "newType"]]);
  assert.ok(own.every((entry) => entry.hint));
});

test("Databases lists every .base once and shows the folder only when names repeat", () => {
  const rows = databaseRows(["Projects/Board.base", "Board.base", "Reading/Books.base", "Reading/Books.base", "Notes/a.md", ".hidden/x.base"]);
  assert.deepEqual(rows, [
    { path: "Board.base", label: "Board", detail: "/" },
    { path: "Projects/Board.base", label: "Board", detail: "Projects" },
    { path: "Reading/Books.base", label: "Books", detail: "" },
  ]);
});

test("refusals are plain sentences without internal words", () => {
  for (const code of ["conflict", "property_kind_conflict", "type_in_use", "invalid_choices", "invalid_type", "unsupported_frontmatter_layout", "invalid_receipt", "property_kind_mismatch", "duplicate_destination_property", "exists", "whatever"]) {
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

test("an appended capture goes under the day, with the note's own line endings", () => {
  const day = new Date(2026, 11, 20);
  assert.equal(appendText("# Plan\r\nLine\r\n", "\nCaptured thought\nsecond line\n\n", day), "\r\n## 2026-12-20\r\n\r\nCaptured thought\r\nsecond line\r\n");
  assert.equal(appendText("# Plan", "x", day), "\n\n## 2026-12-20\n\nx\n");
  assert.equal(appendText("", "x", day), "## 2026-12-20\n\nx\n");
});

test("a template made the default is what New starts from, and the type's own one is offered beside it", () => {
  const book = { ...type("Book", "Books"), template: "Templates/Book.md", templates: ["Templates/Novel.md"], default_template: "Templates/Novel.md" };
  const entries = newMenuEntries([book], null, { drawing: false, files: false });
  assert.deepEqual(entries.map((entry) => [entry.label, entry.kind === "type" ? entry.template : ""]), [["Book", undefined], ["Book, basic", "Templates/Book.md"]]);
});
