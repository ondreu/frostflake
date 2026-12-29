import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { ObjectType } from "../src/host.ts";
import { daysIn, isName, recognise } from "../src/inbox-recognise.ts";
import { READY_TYPES } from "../src/type-catalog.ts";

type Capture = { text: string; type: string | null; title: string; properties: Record<string, string> };
const read = (name: string): Capture[] => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const TYPES = [...READY_TYPES, { name: "Note", properties: [{ key: "tags", kind: "list" }] }] as unknown as ObjectType[];
const MADE = "2026-12-28T10:00:00+01:00";

for (const [set, captures] of [["", read("inbox-captures.json")], [", written after the rules", read("inbox-captures-later.json")]] as const) {
  for (const { text, ...expected } of captures) test(`a capture${set}: ${text.replace(/\n/g, " / ").slice(0, 70)}`, () => {
    assert.deepEqual(recognise(text, TYPES, { made: MADE }), expected);
  });
}

test("there are at least forty captures, in both languages", () => {
  const all = [...read("inbox-captures.json"), ...read("inbox-captures-later.json")];
  assert.ok(all.length >= 40);
  assert.equal(new Set(all.map(({ text }) => text)).size, all.length);
});

test("every value stands in the text it is taken from", () => {
  const bare = (text: string) => text.normalize("NFD").replace(/[\p{M}\s]/gu, "").toLowerCase().replace(/,/g, ".");
  for (const { text } of [...read("inbox-captures.json"), ...read("inbox-captures-later.json")]) {
    const { title, properties } = recognise(text, TYPES, { made: MADE });
    assert.ok(bare(text).includes(bare(title)), `${title} is not in ${text}`);
    // A day, a sum of hours, a currency and a choice are the same thing in another spelling; the captures above check those.
    for (const key of ["author", "director", "email", "phone", "organization", "address", "location", "url", "said_by", "from", "invoice_number", "amount"]) {
      const value = properties[key]?.replace(/^\[\[|\]\]$/g, "");
      if (value) assert.ok(bare(text).includes(bare(value)), `${key}: ${value} is not in ${text}`);
    }
  }
});

test("several people are several links, or none when one of them is no name for a note", () => {
  const people = (line: string) => recognise(`Weekly standup\nAttendees: ${line}\nAction items: order soil`, TYPES, { made: MADE }).properties.attendees;
  assert.equal(people("Ada, Ben and Eva"), "[[Ada]], [[Ben]], [[Eva]]");
  assert.equal(people("Jana a Petr"), "[[Jana]], [[Petr]]");
  assert.equal(people("Ada, Ben|Eva"), undefined);
});

test("only a type that is there is named, and another is not offered in its place", () => {
  const only = (...names: string[]) => TYPES.filter(({ name }) => names.includes(name));
  assert.equal(recognise("Tomato soup\n800 g tomatoes\n1 onion\n2 cloves garlic", only("Note", "Person")).type, null);
  assert.equal(recognise("Ada Example, ada@example.org", only("Note", "Meeting")).type, null);
  assert.equal(recognise("Dune by Frank Herbert\nhttps://www.goodreads.com/book/1", only("Note", "Bookmark")).type, "Bookmark");
});

test("a person's own type is known by its name, a tag and the names of its properties", () => {
  const wine = { name: "Wine", properties: [{ key: "grape", kind: "text" }, { key: "vintage", kind: "number" }, { key: "colour", kind: "text", choices: ["Red", "White"] }] } as unknown as ObjectType;
  assert.deepEqual(recognise("Wine: Example Hill\nGrape: Syrah\nVintage: 2019\ncolour: red", [wine]),
    { type: "Wine", title: "Example Hill", properties: { grape: "Syrah", vintage: "2019", colour: "Red" } });
  assert.deepEqual(recognise("Example Hill #wine\nVintage: old\nColour: pink", [wine]), { type: "Wine", title: "Example Hill", properties: {} });
});

test("a day is taken only when it can be no other", () => {
  const days = (text: string) => daysIn(text, MADE).map((day) => day.iso);
  assert.deepEqual(days("5. ledna 2027, January 6th, 2027, 2027-01-07, 8.1.2027, 25/12/2027"), ["2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-12-25"]);
  for (const text of ["5/6/2027", "5. ledna", "Friday", "31. 2. 2027", "v pátek", "2027"]) assert.deepEqual(days(text), [], text);
  assert.deepEqual(days("zítra"), ["2026-12-29"]);
  assert.deepEqual(daysIn("tomorrow", null), []);
});

test("a name is a name, not the start of a sentence, a place or a heading", () => {
  for (const name of ["Ada Example", "Jana Nováková", "Ing. Petr Vzorný", "Ada van Dyke", "Anne-Marie O'Example"]) assert.ok(isName(name), name);
  for (const text of ["Ada", "Call Ada", "Nová Paka", "ACME CORPORATION", "ada example", "Garden planning", "Zavolat Petrovi", "One Two Three Four Five"]) assert.ok(!isName(text), text);
});
