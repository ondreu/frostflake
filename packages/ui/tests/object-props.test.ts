import assert from "node:assert/strict";
import { test } from "node:test";
import type { BaseResult, ObjectType, SchemaChangePlan } from "../src/host.ts";
import {
  countOf, draftOf, incoming, lostValues, mentionQuery, propertyChanges, propertyKey, propertyLabel, relationsOf, typedChoices, typeNameOf,
} from "../src/object-props.ts";

const type = (name: string, plural: string, properties: ObjectType["properties"] = [], extra: Partial<ObjectType> = {}): ObjectType => ({
  name, plural, icon: "file", folder: plural, file_name: "{{title}}", template: `Templates/${name}.md`,
  base: `Views/${plural}.base`, properties, view: { kind: "table", columns: [], sort: [] }, ...extra,
});
const person = type("Person", "People");
const book = type("Book", "Books", [
  { key: "author", kind: "link", target: "Person" },
  { key: "status", kind: "text", choices: ["To read", "Reading", "Read"], default: "To read" },
  { key: "rating", kind: "number", stars: 5 },
], { templates: ["Templates/Novel.md"] });

test("a property's name reads as words and is stored the way the app's own are", () => {
  assert.equal(propertyLabel("due_date"), "Due date");
  assert.equal(propertyKey(" Due  date "), "due date");
  assert.equal(countOf(1, book), "1 book");
  assert.equal(countOf(6, book), "6 books");
});

test("a note's type is read from its own text only", () => {
  assert.equal(typeNameOf("\uFEFF---\r\ntype: \"Book\"\r\n---\r\n"), "Book");
  assert.equal(typeNameOf("---\ntitle: x\ntype: Inbox item # own\n---\n"), "Inbox item");
  assert.equal(typeNameOf("# A\n---\ntype: Book\n---\n"), "");
});

test("removing a property names every object that loses something, and no template", () => {
  const file = (path: string, former_value?: unknown) => ({ path, expected_revision: "r", splice: { start_byte: 0, end_byte: 1, replacement: "" }, former_value });
  const plan = { id: "p", registry_revision: null, files: [file("Templates/Book.md", "To read"), file("Templates/Novel.md", "Read"),
    file("Books/Saturnin.md", "Read"), file("Books/Krakatit.md", ""), file("Books/Babička.md", ["[[People/Božena|B]]", "x"]), file("Books/Empty.md", null)] } as SchemaChangePlan;
  assert.deepEqual(lostValues(book, plan).map(({ name, value }) => [name, value]), [["Babička", "B, x"], ["Saturnin", "Read"]]);
});

test("editing a property asks only for what changed", () => {
  const status = book.properties[1];
  const draft = draftOf(status, [person, book]);
  assert.deepEqual(propertyChanges(status, draft), []);
  assert.deepEqual(propertyChanges(status, { ...draft, label: "State" }), [{ action: "rename", key: "status", to: "state" }]);
  assert.deepEqual(propertyChanges(null, { ...draftOf(null, [person]), label: "Pages", look: "number" }), [{ action: "add", key: "pages", kind: "number" }]);
});

test("options that trade names stay two options", () => {
  const status = book.properties[1];
  const renames = (names: string[]) => {
    const held = new Map(status.choices!.map((name) => [name, name]));
    for (const change of propertyChanges(status, { ...draftOf(status, []), preset: null, options: names.map((name, index) => ({ from: status.choices![index], name })) })) {
      if (change.action === "rename_choice") for (const [first, now] of held) if (now === change.from) held.set(first, change.to);
    }
    return [...held.values()];
  };
  assert.deepEqual(renames(["To read", "Read", "Reading"]), ["To read", "Read", "Reading"]);
  assert.deepEqual(renames(["Reading", "Read", "Done"]), ["Reading", "Read", "Done"]);
});

test("an overview shows a type's properties by name, with their own controls", () => {
  const choices = typedChoices([{ id: "note.status", name: "status", kind: "text", values: ["Lost"] }, { id: "note.rating", name: "My stars", kind: "number", values: [] }], book, [person, book]);
  assert.deepEqual(choices.map((choice) => [choice.id, choice.name, choice.kind]),
    [["note.status", "Status", "choice"], ["note.rating", "My stars", "number"], ["note.author", "Author", "link"]]);
  assert.deepEqual(choices[0].values, ["To read", "Reading", "Read", "Lost"]);
  assert.equal(choices[1].stars, 5);
});

test("links from a property show on the other object, apart from plain mentions", () => {
  assert.deepEqual(incoming(person, [person, book]).map(({ type: other, property }) => `${other.name}.${property.key}`), ["Book.author"]);
  // A property's link is not among a note's links: without the type in the filter the relation stays empty.
  assert.match(mentionQuery(person, [person, book]), /type == "Book"/);
  assert.match(mentionQuery(person, [person, { ...book, name: "Child's book" }]), /type == "Child''s book"/);
  const row = (path: string, links: string[], kind: string, author: unknown, status: unknown) => ({ path, cells: [path, links, kind, author, status] });
  const result = { total: 5, columns: ["file.name", "file.links", "note.type", "note.author", "note.status"].map((id) => ({ id, name: id })), groups: [{ key: null, rows: [
    row("Books/R.U.R..md", [], "Book", "[[People/Karel Čapek]]", "Read"),
    row("Books/Krakatit.md", [], "Book", ["[[karel čapek|KČ]]"], "To read"),
    row("Books/Other.md", [], "Book", "[[People/Someone]]", "Read"),
    row("Notes/Club.md", ["Karel Čapek"], "Note", null, null),
    row("Templates/Novel.md", [], "Book", "[[Karel Čapek]]", "Read"),
  ] }] } as unknown as BaseResult;
  const { relations, mentions } = relationsOf(result, "People/Karel Čapek.md", person, [person, book]);
  assert.deepEqual(relations[0].items.map((item) => [item.name, item.note]), [["Krakatit", "To read"], ["R.U.R.", "Read"]]);
  assert.deepEqual(mentions.map((item) => item.name), ["Club"]);
});
