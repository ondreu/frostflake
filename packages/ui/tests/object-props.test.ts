import assert from "node:assert/strict";
import { test } from "node:test";
import type { NoteHost, ObjectType, SchemaChangePlan } from "../src/host.ts";
import {
  changedObjects, countOf, draftOf, withOwnDay, incoming, lostValues, propertyChoice, propertyDetail, withMany, linkQueries, linksTo, moreLinks, presetValue, propertyChanges, withPreset, type PropertyDraft, propertyKey, propertyLabel, shownPair, shownValue, typedChoices,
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

test("removing a property names every object that loses something, and no template", () => {
  const file = (path: string, former_value?: unknown) => ({ path, expected_revision: "r", splice: { start_byte: 0, end_byte: 1, replacement: "" }, former_value });
  const plan = { id: "p", registry_revision: null, base_revision: null, files: [file("Templates/Book.md", "To read"), file("Templates/Novel.md", "Read"),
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

/** What the changes make of values and of the default, the way the core carries them out. */
function played(property: ObjectType["properties"][number], options: { from: string | null; name: string; starts?: true }[], extra: string[] = [], preset = property.default ?? null) {
  const values = [...property.choices!, ...extra];
  let held = [...values];
  let start: unknown = property.default ?? null;
  for (const change of propertyChanges(property, { ...draftOf(property, []), options, preset } as PropertyDraft)) {
    if (change.action === "define" && "preset" in change) start = change.preset || null;
    if (change.action !== "rename_choice") continue;
    const next = (value: unknown) => value === change.from ? change.to : change.swap && value === change.to ? change.from : value;
    held = held.map((value) => next(value) as string);
    start = next(start);
  }
  return { held, start };
}
const status = book.properties[1];
const called = (names: string[], choices = status.choices!) => names.map((name, index) => ({ from: choices[index], name }));

test("options that trade names stay two options", () => {
  assert.deepEqual(played(status, called(["To read", "Read", "Reading"])).held, ["To read", "Read", "Reading"]);
  assert.deepEqual(played(status, called(["Reading", "Read", "Done"])).held, ["Reading", "Read", "Done"]);
  assert.deepEqual(played(status, called(["Reading", "Read", "To read"])).held, ["Reading", "Read", "To read"]);
});

test("options that trade names never meet an option or a value called like one in between", () => {
  const letters = { ...status, choices: ["A", "B", "A (4)"], default: "A" };
  assert.deepEqual(played(letters, called(["B", "A", "A (4)"], letters.choices), ["A (3)", "A (5)"]).held, ["B", "A", "A (4)", "A (3)", "A (5)"]);
  for (const change of propertyChanges(letters, { ...draftOf(letters, []), options: called(["B", "A", "A (4)"], letters.choices) })) {
    if (change.action === "rename_choice") assert.ok(["A", "B"].includes(change.to), change.to);
  }
});

test("the starting value stays the same option when options are renamed", () => {
  assert.equal(played(status, called(["Wanted", "Reading", "Read"])).start, "Wanted");
  assert.equal(played(status, called(["Reading", "To read", "Read"])).start, "Reading");
  assert.equal(played(status, called(["Reading", "Read", "To read"])).start, "Reading");
  assert.equal(played(status, called(["To read", "Read", "Reading"])).start, "To read");
  // Untouched, removed and picked by hand.
  assert.deepEqual(propertyChanges(status, { ...draftOf(status, []), options: called(["Wanted", "Reading", "Read"]) }).map((change) => change.action), ["rename_choice"]);
  assert.equal(played(status, called(["To read", "Reading", "Read"]).slice(1)).start, null);
  const swapped = { ...draftOf(status, []), options: called(["Reading", "To read", "Read"]) };
  const picked = withPreset(swapped, "To read");
  assert.equal(presetValue(picked), "To read");
  assert.equal(played(status, picked.options, [], null).start, "To read");
  assert.equal(played(status, picked.options.map((option) => option.starts ? { ...option, name: "Now" } : option), [], null).start, "Now");
  assert.equal(presetValue(withPreset(picked, null)), null);
});

test("the overview in a plan is not counted as an object", () => {
  const file = (path: string) => ({ path, expected_revision: "r", splice: { start_byte: 0, end_byte: 1, replacement: "" } });
  assert.equal(changedObjects(book, { id: "p", registry_revision: null, base_revision: "r", files: [file("Templates/Book.md"), file("Books/A.md"), file("Views/Books.base")] }), 1);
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
  // A property's link is not among a note's links, so its text is looked at.
  const asked = linkQueries("People/Karel Čapek.md", person, [person, book]);
  assert.match(asked.relations[0].source, /type == "Book" && .*note\["author"\]/);
  assert.match(asked.mentions, /file\.hasLink\(this\.file\)/);
  assert.match(asked.mentions, /file\.path != "Templates\/Novel\.md"/, "a template is no object");
  assert.match(linkQueries("a.md", person, [person, { ...book, name: "Child's book" }]).relations[0].source, /type == "Child''s book"/);
});

test("what links to an object comes a page at a time, with how many there are", async () => {
  const rows = Array.from({ length: 150 }, (_, at) => ({ path: `Books/${String(at).padStart(3, "0")}.md`, cells: ["", "Book", "Read"] }));
  const looks: unknown[] = [];
  const host = {
    askBase: async (_base: null, ask: { rows: number }, options: { source: string; changed?: string[] }) => {
      looks.push(options.changed);
      const own = options.source.includes("author") && !options.source.includes("hasLink") ? rows : [{ path: "Notes/Club.md", cells: ["", "Note"] }];
      return { id: `${own.length}`, shown: own.length, groups: [{ key: null, count: own.length, rows: own.slice(0, ask.rows) }] };
    },
    basePage: async (_id: string, { windows: [{ group, from, count }] }: { windows: { group: number; from: number; count: number }[] }) =>
      ({ windows: [{ group, from, rows: rows.slice(from, from + count) }] }),
  } as unknown as NoteHost;
  const { relations: [authors], mentions } = await linksTo(host, "People/Karel Čapek.md", person, [person, book]);
  assert.deepEqual([authors.count, authors.items.length, authors.items[0].note], [150, 100, "Read"]);
  assert.deepEqual(mentions.items.map((item) => item.name), ["Club"]);
  assert.deepEqual(looks, [undefined, []], "the files are looked at once for both questions");
  const more = await moreLinks(host, authors, true);
  assert.deepEqual([more?.items.length, more?.items[149].name], [150, "149"]);
});

test("dates in a warning or a choice read as everywhere else", () => {
  const year = new Date().getFullYear();
  assert.equal(shownValue(`${year}-06-30`), "Jun 30");
  assert.equal(shownValue("1965-08-01"), "Aug 1, 1965");
  assert.equal(shownValue(`${year}-06-30T10:15:00+02:00`), "Jun 30, 10:15");
  assert.equal(shownValue(["1965-08-01", "x"]), "Aug 1, 1965, x");
  for (const text of ["2026-13-01", "2026-02-30", "2026-06-30 or so", "2026-06-30Tea"]) assert.equal(shownValue(text), text);
  assert.deepEqual(shownPair(`${year}-06-30`, "Herbert"), ["Jun 30", "Herbert"]);
  // Two values that would look the same are shown as written.
  const [one, two] = [`${year}-06-30T10:15:01Z`, `${year}-06-30T10:15:09Z`];
  assert.deepEqual(shownPair(one, two), [one, two]);
  assert.deepEqual(shownPair(1, "1"), ["1", '"1"']);
});

test("a list becomes several links and back without a word about its values", () => {
  const attendees = { key: "attendees", kind: "list" } as const;
  const draft = { ...draftOf(attendees, [person, book]), look: "link" as const };
  assert.deepEqual(propertyChanges(attendees, draft), [{ action: "define", key: "attendees", kind: "link", target: "Person", many: true }]);
  const links = { key: "attendees", kind: "link", target: "Person", many: true } as const;
  assert.deepEqual(propertyChanges(links, draftOf(links, [person])), []);
  assert.deepEqual(propertyChanges(links, { ...draftOf(links, [person]), many: false }), [{ action: "define", key: "attendees", kind: "link", target: "Person" }]);
  assert.equal(propertyDetail(links), "Links to Person");
  assert.equal(propertyChoice(links, [person]).many, true);
  assert.deepEqual(withMany({ ...draftOf(book.properties[0], [person]), preset: "[[Ada]]" }, true).preset, ["[[Ada]]"]);
  assert.equal(withMany({ ...draftOf(links, [person]), preset: ["[[Ada]]", "[[Bo]]"] }, false).preset, "[[Ada]]");
});

test("a link may lead to anything, and to one type later", () => {
  const context = { key: "context", kind: "link" as const };
  assert.equal(propertyDetail(context), "Link to anything");
  const draft = draftOf(context, [person]);
  assert.equal(draft.target, "", "it is not taken for a link to a person");
  assert.deepEqual(propertyChanges(context, draft), []);
  assert.deepEqual(propertyChanges(null, { ...draft, label: "Context" }), [{ action: "add", key: "context", kind: "link" }]);
  assert.deepEqual(propertyChanges(context, { ...draft, target: "Person" }), [{ action: "define", key: "context", kind: "link", target: "Person" }]);
  assert.deepEqual(propertyChanges({ ...context, target: "Person" }, draft), [{ action: "define", key: "context", kind: "link" }]);
  // What points at a person in such a property is shown on the person's page.
  assert.deepEqual(incoming(person, [person, type("Idea", "Ideas", [context])]).map(({ type: from, property }) => `${from.name}.${property.key}`), ["Idea.context"]);
});

test("the day of a daily note stands among its type's properties, as the app writes it", () => {
  const daily = { name: "Daily", properties: [{ key: "created", kind: "date", auto: true }] } as unknown as Parameters<typeof withOwnDay>[0];
  assert.deepEqual(withOwnDay(daily).properties.map(({ key }) => key), ["date", "created"]);
  assert.equal(propertyDetail(withOwnDay(daily).properties[0], daily), propertyDetail(daily.properties[0]), "the same words as created");
  const named = { ...daily, properties: [...daily.properties, { key: "date", kind: "date" }] } as typeof daily;
  assert.equal(withOwnDay(named), named, "a template that names it keeps its place");
  const person = { ...daily, name: "Person", properties: [{ key: "date", kind: "date" }] } as typeof daily;
  assert.equal(withOwnDay(person), person);
  assert.equal(propertyDetail(person.properties[0], person), "Date");
});
