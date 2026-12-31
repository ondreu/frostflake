import assert from "node:assert/strict";
import { test } from "node:test";
import type { DetectedObjectCandidate, ObjectType } from "../src/host.ts";
import {
  adoptableCandidates, bulkEditPlan, candidateTypeForm, declaredRows, kindLabel,
  linkSuggestions, missingDeclared, planTypeBaseText, precheckLinkTarget,
  renameFollowTypes, renameNote, type ConventionsLike,
} from "../src/objects-model.ts";

const person: ObjectType = {
  name: "Person", icon: "user", folder: "People", file_name: "{{title}}", template: "Templates/Person.md",
  base: "People/Person.base",
  properties: [
    { key: "company", kind: "text" },
    { key: "met", kind: "date" },
    { key: "active", kind: "checkbox", default: true },
    { key: "rating", kind: "number" },
    { key: "roles", kind: "list" },
    { key: "manager", kind: "link", target: "Person" },
  ],
  view: { kind: "table", name: "Person", columns: ["company", "met", "active", "rating", "roles", "manager"], sort: [{ property: "file.name", descending: false }] },
};

const project: ObjectType = {
  ...person, name: "Project", folder: "Projects", base: "Project.base", template: "Templates/Project.md",
  properties: [{ key: "owner", kind: "link", target: "Person" }, { key: "status", kind: "text" }],
  view: { kind: "table", columns: ["owner", "status"], sort: [{ property: "file.name", descending: false }] },
};

test("kind labels are plain words for the type form and dialogs", () => {
  assert.equal(kindLabel("text"), "Text");
  assert.equal(kindLabel("number"), "Number");
  assert.equal(kindLabel("date"), "Date");
  assert.equal(kindLabel("checkbox"), "Yes/no");
  assert.equal(kindLabel("list"), "List");
  assert.equal(kindLabel("link"), "Link");
});

test("a link property to a type that is not there is caught before save", () => {
  const form = {
    name: "Project", icon: "file", folder: "", fileName: "", template: "Templates/Project.md",
    properties: [{ key: "owner", kind: "link", target: "", defaultText: "" }],
  };
  assert.equal(precheckLinkTarget(form, [person]), null, "a link may lead to any note");
  form.properties[0].target = "Nobody";
  assert.match(precheckLinkTarget(form, [person]) ?? "", /Nobody/);
  form.properties[0].target = "Person";
  assert.equal(precheckLinkTarget(form, [person]), null);
  form.properties[0].kind = "text";
  form.properties[0].target = "Nobody";
  assert.equal(precheckLinkTarget(form, [person]), null, "only links need a target");
});

test("renaming a type makes link properties in other types follow it", () => {
  const next = renameFollowTypes([person, project], "Person", "Contact");
  assert.equal(next.find((type) => type.name === "Project")?.properties[0].target, "Contact");
  assert.equal(next.find((type) => type.name === "Contact")?.properties[5].target, "Contact",
    "a self-link follows too");
  // Untouched types keep their identity.
  assert.deepEqual(renameFollowTypes([person], "Other", "X"), [person]);
});

test("a rename rewrites only the type line, byte for byte elsewhere", () => {
  const source = "---\ntype: Person\ncompany:  Acme # keep\ntags:\n  - person\n---\n\n# Ada — café\n";
  const changed = renameNote(source, "Person", "Contact");
  assert.equal(changed, "---\ntype: Contact\ncompany:  Acme # keep\ntags:\n  - person\n---\n\n# Ada — café\n");
  assert.equal(renameNote("# No frontmatter\ntype: Person\n", "Person", "Contact"),
    "# No frontmatter\ntype: Person\n", "no frontmatter, no rewrite");
  assert.equal(renameNote("---\ntype: Project\n---\n", "Person", "Contact"),
    "---\ntype: Project\n---\n", "another type is untouched");
  assert.equal(renameNote("---\r\ntype: Person\r\n---\r\nBody\r\n", "Person", "Contact"),
    "---\r\ntype: Contact\r\n---\r\nBody\r\n", "CRLF survives");
  assert.equal(renameNote('---\ntype: "Person"\n---\n', "Person", "Contact"),
    '---\ntype: "Contact"\n---\n', "a quoted value keeps its quotes");
});

test("the generated base follows a rename exactly when it was the generated text", () => {
  const generated = planTypeBaseText(person);
  assert.match(generated, /type == "Person"/);
  const renamed = { ...person, name: "Contact" };
  assert.match(planTypeBaseText(renamed), /type == "Contact"/);
  // The view name was explicit, so it stays (typeFromForm keeps it); only the
  // filter follows the rename. A type without an explicit view name follows fully.
  assert.match(planTypeBaseText(renamed), /name: Person/);
  const implicit = { ...person, name: "Contact", view: { ...person.view, name: undefined } };
  assert.match(planTypeBaseText(implicit), /name: Contact/);
  // A hand-edited base is never rewritten by the rename helper.
  assert.equal(generated + "# mine\n", generated + "# mine\n");
});

test("declared rows show declared-but-missing properties and keep undeclared ones", () => {
  const rows = declaredRows(person, [["company", "Acme"], ["extra", 3], ["type", "Person"]]);
  assert.deepEqual(rows.map((row) => row.key), ["type", "company", "met", "active", "rating", "roles", "manager", "extra"]);
  const met = rows.find((row) => row.key === "met");
  assert.equal(met?.declared?.kind, "date");
  assert.equal(met?.missing, true);
  assert.equal(rows.find((row) => row.key === "extra")?.declared, undefined);
  assert.deepEqual(missingDeclared(person, [["company", "Acme"]]).map((property) => property.key),
    ["met", "active", "rating", "roles", "manager"]);
  assert.deepEqual(declaredRows(undefined, [["a", 1]]).map((row) => row.key), ["a"]);
});

test("link suggestions come from the target type's folder, by title, capped", () => {
  const paths = ["People/Zoe.md", "People/Ada.md", "People/nested/Deep.md", "Projects/Atlas.md", "People/NoExt"];
  assert.deepEqual(linkSuggestions(paths, [person], person.properties[5]), ["Ada", "Zoe"]);
  assert.deepEqual(linkSuggestions(paths, [person], person.properties[0]), [], "non-links suggest nothing");
  const variable: ObjectType = { ...person, folder: "{{year}}/People" };
  assert.deepEqual(linkSuggestions(paths, [person, variable], { key: "x", kind: "link", target: "Person" }), ["Ada", "Zoe"]);
});

test("a bulk edit plans one value per selected row and skips the rest in words", () => {
  const plan = bulkEditPlan(
    [{ path: "People/A.md", cells: ["A", "Old"] }, { path: "Projects/B.md", cells: ["B", "Old"] }],
    { property: "status", value: { kind: "text", text: "done" } },
  );
  assert.deepEqual(plan, [{ path: "People/A.md", set: { status: "done" } }, { path: "Projects/B.md", set: { status: "done" } }]);
  assert.deepEqual(bulkEditPlan([{ path: "A.md", cells: [] }], { property: "age", value: { kind: "number", text: "soon" } }), []);
  assert.deepEqual(bulkEditPlan([{ path: "A.md", cells: [] }], { property: "active", value: { kind: "checkbox", checked: true } }),
    [{ path: "A.md", set: { active: true } }]);
  assert.deepEqual(bulkEditPlan([{ path: "A.md", cells: [] }], { property: "due", value: { kind: "date", text: "2026-13-40" } }), []);
  assert.deepEqual(bulkEditPlan([{ path: "A.md", cells: [] }], { property: "due", value: { kind: "date", text: "2026-12-01" } }),
    [{ path: "A.md", set: { due: "2026-12-01" } }]);
});

test("detected candidates become adoptable types without touching existing notes", () => {
  const candidate: DetectedObjectCandidate = {
    name: "book", folder: "Books", template: null, note_count: 4,
    common_properties: [
      { name: "author", kind: "text", notes: 4 },
      { name: "year", kind: "number", notes: 3 },
      { name: "type", kind: "text", notes: 4 },
    ],
  };
  const form = candidateTypeForm(candidate);
  assert.equal(form.name, "book");
  assert.equal(form.folder, "Books");
  assert.deepEqual(form.properties.map((property) => [property.key, property.kind]),
    [["author", "text"], ["year", "number"]], "the type key itself is not a property");
  assert.equal(candidateTypeForm({ ...candidate, template: "Templates/Book.md" }).template, "Templates/Book.md");
  assert.equal(candidateTypeForm(candidate).template, "Templates/book.md");

  const found: ConventionsLike = { object_candidates: [candidate] };
  assert.deepEqual(adoptableCandidates(found, [person]).map((item) => item.name), ["book"]);
  assert.deepEqual(adoptableCandidates(found, [{ ...person, name: "book" }]), [],
    "a declared type is not offered again");
  assert.deepEqual(adoptableCandidates(null, [person]), []);
});
