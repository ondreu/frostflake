import assert from "node:assert/strict";
import { test } from "node:test";
import type { ObjectType } from "../src/host.ts";
import {
  createdSentence, defaultFromText, defaultToText, emptyTypeForm, formFromType, initialInput, linkedFrom, startingInputs, startingTypeName,
  objectErrorMessage, precheckObject, precheckType, propertyValues, serializeTypes, typeFromForm, withType,
} from "../src/objects-model.ts";

const person: ObjectType = {
  name: "Person", icon: "user", folder: "People", file_name: "{{title}}", template: "Templates/Person.md",
  base: "People/Person.base",
  properties: [
    { key: "company", kind: "text" },
    { key: "met", kind: "date" },
    { key: "active", kind: "checkbox", default: true },
    { key: "roles", kind: "list", default: ["a", "b"] },
  ],
  view: { kind: "table", name: "Person", columns: ["company", "met", "active", "roles"], sort: [{ property: "file.name", descending: false }] },
};

test("defaults convert between form text and JSON by kind", () => {
  assert.equal(defaultFromText("number", " 4.5 "), 4.5);
  assert.equal(defaultFromText("number", "abc"), "abc");
  assert.equal(defaultFromText("checkbox", "true"), true);
  assert.equal(defaultFromText("checkbox", "false"), false);
  assert.deepEqual(defaultFromText("list", "a, b,, c"), ["a", "b", "c"]);
  assert.equal(defaultFromText("text", ""), undefined);
  assert.equal(defaultFromText("date", "2026-12-10"), "2026-12-10");
  assert.equal(defaultToText("list", ["a", "b"]), "a, b");
  assert.equal(defaultToText("checkbox", true), "true");
  assert.equal(defaultToText("text", undefined), "");
});

test("a type round-trips through its form and keeps its base and view", () => {
  const back = typeFromForm(formFromType(person), person);
  assert.deepEqual(back.properties, person.properties);
  assert.equal(back.file_name, undefined, "the default file name pattern is left out");
  assert.equal(back.base, "People/Person.base");
  assert.deepEqual(back.view?.columns, ["company", "met", "active", "roles"]);
  assert.equal(back.view?.name, undefined, "a view name that is the type name stays implicit");
});

test("removing a property also drops it from the view columns and sort", () => {
  const sorted = { ...person, view: { ...person.view, sort: [{ property: "met", descending: true }] } };
  const form = formFromType(sorted);
  form.properties = form.properties.filter((property) => property.key !== "met");
  const back = typeFromForm(form, sorted);
  assert.deepEqual(back.view?.columns, ["company", "active", "roles"]);
  assert.deepEqual(back.view?.sort, []);
});

test("custom columns keep their choice and only lose removed properties", () => {
  const custom = { ...person, view: { ...person.view, columns: ["met", "company"] } };
  const form = formFromType(custom);
  form.properties.push({ key: "rating", kind: "number", target: "", defaultText: "" });
  assert.deepEqual(typeFromForm(form, custom).view?.columns, ["met", "company"]);
});

test("a new type leaves base and view to the core", () => {
  const form = emptyTypeForm();
  form.name = " Project ";
  form.template = "Templates/Project.md";
  form.properties.push({ key: "status", kind: "text", target: "", defaultText: "" });
  form.properties.push({ key: "owner", kind: "link", target: "Person", defaultText: "" });
  const type = typeFromForm(form);
  assert.equal(type.name, "Project");
  assert.equal(type.icon, "file");
  assert.equal("base" in type, false);
  assert.equal("view" in type, false);
  assert.equal("folder" in type, false, "an empty folder (the vault root) is left to the core's default");
  assert.deepEqual(type.properties[1], { key: "owner", kind: "link", target: "Person" });
});

test("a renamed type keeps a custom base and follows the default one", () => {
  const form = formFromType(person);
  form.name = "Contact";
  const plain = { ...person, base: "Person.base" };
  assert.equal(typeFromForm(form, plain).base, undefined, "the default base follows the new name");
  assert.equal(typeFromForm(form, person).base, "People/Person.base", "a chosen base stays");
});

test("the file is two-space JSON with a final newline", () => {
  const text = serializeTypes([person]);
  assert.ok(text.endsWith("}\n"));
  assert.ok(text.startsWith('{\n  "version": 1,\n  "types": [\n'));
  assert.deepEqual(JSON.parse(text).types[0], person);
  const replaced = withType([person], "Person", { ...typeFromForm(formFromType(person)), name: "Contact" });
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].name, "Contact");
  assert.equal(withType([person], null, { ...typeFromForm(formFromType(person)), name: "Other" }).length, 2);
});

test("links into a type are found before it is removed", () => {
  const project: ObjectType = { ...person, name: "Project", properties: [{ key: "owner", kind: "link", target: "Person" }] };
  assert.deepEqual(linkedFrom([person, project], "Person"), ["Project"]);
  assert.deepEqual(linkedFrom([person, project], "Project"), []);
});

test("obvious gaps are caught before the core runs", () => {
  assert.equal(precheckType(emptyTypeForm()), "Give the type a name.");
  const form = emptyTypeForm();
  form.name = "Book";
  // The template path is derived now (decision A); no template field is asked.
  assert.equal(precheckType(form), null);
  form.properties.push({ key: " ", kind: "text", target: "", defaultText: "" });
  assert.match(precheckType(form) ?? "", /key/);
  assert.equal(precheckObject("  "), "Give the object a title.");
  assert.equal(precheckObject("Ada"), null);
});

test("property inputs become text by kind, leaving empty ones to the defaults", () => {
  const values = propertyValues(person, { company: " Analytical Engines ", met: "", active: false, roles: "x,  y ,," });
  assert.deepEqual(values, { company: "Analytical Engines", active: "false", roles: "x, y" });
  // An untouched checkbox is omitted, so the core's own preset still applies.
  assert.equal(propertyValues(person, {}).active, undefined);
  assert.equal(propertyValues(person, { active: true }).active, "true");
  assert.equal(initialInput(person.properties[2]), true);
  assert.equal(initialInput(person.properties[3]), "a, b");
  assert.equal(initialInput(person.properties[0]), "");
});

test("the New object dialog starts with empty fields and shows presets only as placeholders", () => {
  const inputs = startingInputs(person);
  assert.deepEqual(inputs, { company: "", met: "", active: undefined, roles: "" },
    "no preset may reach a field's DOM value");
  assert.deepEqual(propertyValues(person, inputs), {},
    "an untouched form sends no fake data");
  assert.deepEqual(startingInputs(undefined), {});
});

test("the New object dialog picks its type once the types arrive, and keeps a chosen one", () => {
  const company: ObjectType = { ...person, name: "Company" };
  // Opened before the types were read: nothing to show yet.
  assert.equal(startingTypeName([], "Person", ""), "");
  // The types arrive: the requested type, else the first.
  assert.equal(startingTypeName([company, person], "Person", ""), "Person");
  assert.equal(startingTypeName([company, person], null, ""), "Company");
  // A type the user chose stays when the types are read again.
  assert.equal(startingTypeName([company, person], "Person", "Company"), "Company");
});

test("the base status gets its own sentence", () => {
  const path = "People/Ada Example.md";
  assert.equal(createdSentence({ path, base: { status: "created", path: "People/Person.base" } }),
    "Created People/Ada Example.md. Its base People/Person.base was created.");
  assert.equal(createdSentence({ path, base: { status: "unchanged", path: "People/Person.base" } }),
    "Created People/Ada Example.md.");
  assert.equal(createdSentence({ path, base: { status: "base_modified", path: "People/Person.base" } }),
    "Created People/Ada Example.md. The base People/Person.base was edited by hand, so it was left as it is.");
  assert.equal(createdSentence({ path, base: { status: "failed", path: "People/Person.base", message: "disk full" } }),
    "Created People/Ada Example.md. The base could not be written: disk full");
});

test("a property-kind error becomes a plain sentence", () => {
  assert.equal(objectErrorMessage({ kind: "failed", code: "property_kind_mismatch", property: "age", expected_kind: "number", given: "soon" }),
    "Age must be a number.");
  assert.equal(objectErrorMessage({ kind: "failed", code: "property_kind_mismatch", message: "Age must be a number.", given: "soon" }),
    "Age must be a number.");
});

test("the core's codes become readable sentences with the core's message", () => {
  assert.equal(objectErrorMessage({ kind: "failed", code: "invalid_type", message: "Person.properties: bad key" }),
    "This type definition is not valid: Person.properties: bad key");
  assert.equal(objectErrorMessage({ kind: "conflict", current_revision: "x" }), "types.json changed on disk. Reload and try again.");
  assert.equal(objectErrorMessage({ kind: "failed", code: "read_only", message: "whatever" }), "This vault is open read-only.");
  assert.match(objectErrorMessage({ kind: "failed", code: "exists", message: "People/Ada.md is already in this vault." }),
    /^This folder already has something with this name/);
  assert.equal(objectErrorMessage({ kind: "failed", code: "invalid_title" }), "The title cannot be used as a file name.");
  assert.equal(objectErrorMessage({ kind: "failed", code: "storage_failed", message: "disk" }), "disk");
  assert.equal(objectErrorMessage(new Error("boom")), "boom");
});

test("plurals derive the way a person says them", async () => {
  const { pluralOf } = await import("../src/objects-model.ts");
  assert.equal(pluralOf("Person"), "People");
  assert.equal(pluralOf("Book"), "Books");
  assert.equal(pluralOf("Category"), "Categories");
  assert.equal(pluralOf("Box"), "Boxes");
  assert.equal(pluralOf("Day"), "Days");
});

test("the type form no longer asks for a template path", async () => {
  const { precheckType } = await import("../src/objects-model.ts");
  const form = { ...emptyTypeForm(), name: "Book", plural: "Books" };
  assert.equal(precheckType(form as never), null);
  const back = typeFromForm(form as never);
  assert.equal(back.template, "Templates/Book.md");
  assert.equal((back as { plural?: string }).plural, "Books");
});

test("property type choices cover the registry kinds with human labels", async () => {
  const { PROPERTY_TYPE_CHOICES, valueFitsKind, conflictLines } = await import("../src/property-types.ts");
  assert.deepEqual(PROPERTY_TYPE_CHOICES.map((c: { value: string }) => c.value),
    ["text", "list", "number", "checkbox", "date", "datetime", "tags", "aliases"]);
  assert.equal(valueFitsKind("soon", "number"), false);
  assert.equal(valueFitsKind(5, "number"), true);
  assert.equal(valueFitsKind("2026-12-01", "date"), true);
  assert.deepEqual(conflictLines(person, { company: "number" }),
    ["company: declared as text but the vault registry says number"]);
});
