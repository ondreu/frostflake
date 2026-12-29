import assert from "node:assert/strict";
import test from "node:test";
import type { BaseDefinition, BaseFilter } from "../src/host.ts";
import {
  addMonths, countFilters, dateLabel, filterLabel, filterValue, movedValue, freeName, isChoice, layoutDefaults, markdownHead, markdownRow, monthDays, newNoteLabel,
  numberLabel, operatorsFor, planNewNote, propertyExpression, readExpression, readFilter, writeFilter, writeRow,
  type FilterRow, type PropertyChoice, type ValueKind,
} from "../src/base-model.ts";

const choices: PropertyChoice[] = [
  { id: "note.status", name: "Status", kind: "choice", values: ["Idea", "Done"] },
  { id: "note.due", name: "Due", kind: "date", values: [] },
  { id: "note.start", name: "Start", kind: "date", values: [] },
  { id: "note.budget", name: "Budget", kind: "number", values: [] },
  { id: "note.tags", name: "Tags", kind: "tags", values: ["web"] },
  { id: "note.done", name: "Done", kind: "checkbox", values: [] },
  { id: "note.cover", name: "Cover", kind: "text", values: [] },
];
const kindOf = (id: string): ValueKind => choices.find((choice) => choice.id === id)?.kind ?? "text";
const definition = (filters: BaseFilter | null, baseFilters: BaseFilter | null = null): BaseDefinition => ({
  baseFilters, filters, sort: [], limit: null, groupBy: null, groupAscending: true, groupOrder: null, dateField: null,
  endField: null, coverImage: null, imageFit: null, columnSize: {}, formulas: {}, customSummaries: [],
});

test("every row the app offers is written and read back as the same row", () => {
  const kinds: [string, ValueKind, string][] = [
    ["note.status", "choice", 'A "quoted" \\ value'], ["note.due", "date", "2026-12-24"], ["note.due", "date", "today-7"],
    ["note.budget", "number", "-2.5"], ["note.tags", "tags", "web"], ["note.done", "checkbox", ""],
    ["note.due date", "text", "x"], ["file.tags", "tags", "a/b"], ["file.folder", "text", "Projects/2026"],
    ["file.links", "list", "Home"], ["file.name", "file", "plan"], ["formula.late by", "number", "3"],
  ];
  for (const [property, kind, value] of kinds) {
    for (const op of operatorsFor(property, kind)) {
      const source = writeRow({ type: "row", property, op, value }, kind);
      assert.ok(source, `${property} ${op}`);
      const read = readExpression(source) as FilterRow;
      assert.equal(read.type, "row", source);
      assert.deepEqual([read.property, read.op], [property, op], source);
      if (read.value) assert.equal(read.value, value, source);
    }
  }
});

test("a filter that was not touched keeps its exact text, whatever it says", () => {
  const filter: BaseFilter = { or: [
    "status=='Done'", "note.status != \"Idea\"", { and: ["price * 2 > 10", "due < today() + '1 month'"] },
    { not: ["file.hasTag(\"a\", \"b\")", "done == false", "name == \"\""] }, "!done",
  ] };
  assert.deepEqual(writeFilter(readFilter(filter), kindOf), filter);
  assert.equal(countFilters(filter), 8);
});

test("or and not groups stay groups", () => {
  const group = readFilter({ or: ['status == "Done"', { not: ['status == "Idea"'] }] });
  assert.equal(group.match, "or");
  assert.equal(group.items[1].type === "group" && group.items[1].match, "not");
  assert.equal(filterLabel(group, choices), "Status is Done or Not: Status is Idea");
});

test("startsWith is not read as contains, and code stays code", () => {
  assert.equal((readExpression('name.startsWith("A")') as FilterRow).op, "startsWith");
  for (const source of ['!name.startsWith("A")', "status", 'a == b', 'status == "a" && x', 'list(a).contains("b")',
    'a.contains("x").toString()', 'x == ""', '"a" == b', "today() > due"]) {
    assert.deepEqual(readExpression(source), { type: "code", source });
  }
});

test("a row without a value is left out, not written as an empty filter", () => {
  assert.equal(writeFilter({ type: "group", match: "and", items: [
    { type: "row", property: "note.status", op: "is", value: " " }, { type: "group", match: "or", items: [] },
  ] }, kindOf), null);
  assert.equal(writeRow({ type: "row", property: "note.budget", op: "gt", value: "abc" }, "number"), null);
});

test("names that are not plain words are indexed", () => {
  assert.equal(propertyExpression("note.due date"), 'note["due date"]');
  assert.equal(propertyExpression("status"), "status");
  assert.equal(propertyExpression("note.file"), 'note["file"]');
  assert.equal(propertyExpression("formula.a b"), 'formula["a b"]');
});

test("a new note gets what the view asks for, and the rest is named", () => {
  const plan = planNewNote(definition(
    { and: ['status == "Idea"', "budget == 5", 'due == today() + "1 days"', "done == true", 'tags.contains("web")',
      'status != "Done"', "!start.isEmpty()", "budget * 2 > 3"] },
    { and: ['file.inFolder("Projects")', 'type == "Project"', 'file.ext.lower() == "md"', 'file.hasTag("work")'] },
  ), choices, "2026-12-31");
  assert.equal(plan.folder, "Projects");
  assert.deepEqual(plan.properties, { type: "Project", tags: ["work", "web"], status: "Idea", budget: 5, due: "2027-01-01", done: true });
  assert.deepEqual(plan.unmet.map((node) => filterLabel(node, choices)), ["Start is not empty", "budget * 2 > 3"]);
  // A column's + and a calendar day give the value themselves.
  const placed = planNewNote(definition("!start.isEmpty()"), choices, "2026-12-31", { "note.status": "Done", "note.start": "2027-02-01" });
  assert.deepEqual([placed.properties, placed.unmet], [{ status: "Done", start: "2027-02-01" }, []]);
});

test("any-of filters are met by the first one that can be", () => {
  const plan = planNewNote(definition({ or: ["budget > 3", 'file.hasTag("a")'] }), choices, "2026-12-31");
  assert.deepEqual([plan.properties, plan.unmet], [{ tags: ["a"] }, []]);
});

test("the button names the type", () => {
  assert.equal(newNoteLabel(definition(null, { and: ['type == "Project"'] })), "New project");
  assert.equal(newNoteLabel(definition({ or: ['type == "A"', 'type == "B"'] })), "New note");
});

test("text with a few repeated answers is a choice, free text is not", () => {
  const property = (id: string, count: number, distinct: number) => ({ id, kind: "text" as const, count, distinct });
  assert.equal(isChoice(property("note.status", 1, 1)), true);
  assert.equal(isChoice(property("note.owner", 12, 3)), true);
  assert.equal(isChoice(property("note.summary", 12, 12)), false);
  assert.equal(isChoice(property("note.status", 0, 0)), false);
});

test("a layout starts with a property that suits it", () => {
  assert.deepEqual(layoutDefaults("board", definition(null), choices), { groupBy: { property: "note.status", ascending: true } });
  assert.deepEqual(layoutDefaults("calendar", definition(null), choices), { dateField: "note.due" });
  assert.deepEqual(layoutDefaults("timeline", definition(null), choices), { dateField: "note.start", endField: "note.due" });
  assert.deepEqual(layoutDefaults("gallery", definition(null), choices), { coverImage: "note.cover" });
  assert.deepEqual(layoutDefaults("calendar", { ...definition(null), dateField: "note.start" }, choices), {});
});

test("calendar months are whole weeks, and month steps keep the month", () => {
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonths("2026-03-31", -1), "2026-02-28");
  const days = monthDays("2026-12-22");
  assert.deepEqual([days[0], days.at(-1), days.length], ["2026-11-30", "2027-01-03", 35]);
});

test("labels, names and copies", () => {
  assert.equal(dateLabel("2027-01-04", "2026-12-22"), "Jan 4, 2027");
  assert.equal(dateLabel("2026-01-04T09:30:00", "2026-12-22"), "Jan 4, 09:30");
  assert.equal(numberLabel(2026), "2026");
  assert.equal(numberLabel(216500), "216\u202f500");
  assert.equal(freeName("Table", ["table", "Table 2"]), "Table 3");
  assert.equal(`${markdownHead([{ id: "a", name: "A|B" }])}\n${markdownRow({ cells: ["1|2\n3"] })}`,
    "| A\\|B |\n| --- |\n| 1\\|2 3 |");
});

test("conditions joined by && in one line are read one by one, and a new note meets them", () => {
  const source = 'type == "Book" && file.ext == "md"';
  const group = readFilter(source);
  assert.equal(group.match, "and");
  assert.equal(filterLabel(group.items[0], [{ id: "note.type", name: "Type", kind: "choice", values: ["Book"] }]), "Type is Book");
  const definition = { baseFilters: source, filters: null, groupBy: null } as unknown as BaseDefinition;
  assert.deepEqual(planNewNote(definition, choices, "2026-12-22"), { folder: "", properties: { type: "Book" }, unmet: [] });
  assert.deepEqual(readFilter({ and: [source, "done"] }).items.length, 3);
  for (const whole of ['a == 1 && b == 2 || c == 3', 'title == "a && b"', "(a && b)", "/&&\"/.matches(title)", "a &&"]) {
    assert.equal(readFilter(whole).items.length, 1, whole);
  }
});

test("a card dropped on another person changes only the one it was under", () => {
  const who = ["[[People/Ada|Ada]]", "[[Bo]]", "Someone"];
  assert.deepEqual(movedValue(who, "[[Bo]]", "[[Cy]]", true), ["[[People/Ada|Ada]]", "[[Cy]]", "Someone"]);
  assert.deepEqual(movedValue(who, "[[Bo]]", "[[people/ada]]", true), ["[[people/ada]]", "Someone"]);
  assert.deepEqual(movedValue(who, "[[Bo]]", null, true), ["[[People/Ada|Ada]]", "Someone"]);
  assert.deepEqual(movedValue(["[[Bo]]"], "[[Bo]]", null, true), null);
  assert.deepEqual(movedValue(null, null, "[[Bo]]", true), ["[[Bo]]"]);
  assert.equal(movedValue("Idea", "Idea", "Done"), "Done");
  assert.deepEqual(movedValue(["red", "blue"], ["red", "blue"], ["red"]), ["red"]);
});

test("a filter by a linked note takes its name", () => {
  const values = ["[[People/Ada|Ada]]", "[[Bo]]"];
  assert.equal(filterValue("ada", values), "[[People/Ada|Ada]]");
  assert.equal(filterValue("Bo", values, true), "[[Bo]]");
  assert.equal(filterValue("New one", values, true), "[[New one]]");
  assert.equal(filterValue("New one", values), "New one");
  assert.deepEqual(operatorsFor("note.who", "link", true), ["contains", "notContains", "empty", "notEmpty"]);
});
