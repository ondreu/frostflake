import assert from "node:assert/strict";
import { test } from "node:test";
import type { SearchHit } from "../src/host.ts";
import { searchRequest } from "../src/search-request.ts";
import { criteriaOf, dateFrom, hitGroups, hitPlace, markedParts, markParts, megabytes, NO_FILTERS, noteLabel, typedWords } from "../src/search-view.ts";

const hit = (path: string, by: SearchHit["by"] = "words", place: SearchHit["place"] = "text"): SearchHit => ({
  path, title: path, excerpt: "", by, place, marks: [], start_byte: 40, headings: [], more: 0, note_type: null, updated: null,
});
const paths = (groups: ReturnType<typeof hitGroups>) => groups.map(({ by, hits }) => [by, ...hits.map(({ path }) => path)]);

test("notes found by words come first and none is listed twice", () => {
  const page = { hits: [hit("a.md"), hit("b.md")], partial: false };
  assert.deepEqual(paths(hitGroups(page, [hit("b.md", "meaning"), hit("c.md", "meaning")])), [["words", "a.md", "b.md"], ["meaning", "c.md"]]);
  assert.deepEqual(paths(hitGroups(page, [])), [["words", "a.md", "b.md"]]);
  assert.deepEqual(paths(hitGroups(null, [hit("c.md", "meaning")])), [["meaning", "c.md"]]);
});

test("when no note has every word it is said, and what is near in meaning comes first", () => {
  assert.deepEqual(paths(hitGroups({ hits: [hit("a.md"), hit("b.md")], partial: true }, [hit("b.md", "meaning")])), [["meaning", "b.md"], ["some", "a.md"]]);
  assert.deepEqual(paths(hitGroups({ hits: [hit("a.md")], partial: true }, [])), [["some", "a.md"]]);
});

test("a click opens the passage; a note found by its name or a property opens at the top", () => {
  assert.deepEqual(hitPlace(hit("a.md")), { byte: 40 });
  assert.deepEqual(hitPlace(hit("a.md", "words", "heading")), { byte: 40 });
  assert.equal(hitPlace(hit("a.md", "words", "name")), undefined);
  assert.equal(hitPlace(hit("a.md", "words", "property")), undefined);
});

test("a passage is cut at its marks and only the text between them is cleaned", () => {
  const parts = markedParts("Buy #task milk #task", [[9 + 1, 14]], (text) => text.replaceAll("#task", ""));
  assert.deepEqual(parts, [{ text: "Buy  ", hit: false }, { text: "milk", hit: true }, { text: " ", hit: false }]);
  assert.deepEqual(markedParts("Buy #task", [[4, 9]], (text) => text.replaceAll("#task", "")).at(-1), { text: "#task", hit: true });
});

test("a match in a name is marked whatever its accents, and the name itself never changes", () => {
  for (const text of ["Café sources", "Cafe\u0301 sources", "nothing", "", "İstanbul café 🎿"]) {
    assert.equal(markParts(text, "cafe").map((part) => part.text).join(""), text);
  }
  assert.deepEqual(markParts("Cafe\u0301 sources", "cafe"), [{ text: "Cafe\u0301", hit: true }, { text: " sources", hit: false }]);
  assert.deepEqual(markParts("a plan", "plan a").filter((part) => part.hit).map((part) => part.text), ["a", "plan"]);
});

test("filters in the query are not words to mark or to compare in meaning", () => {
  assert.equal(typedWords("status:done alpine #trip author:\"A. Kask\" huts"), "alpine huts");
  assert.equal(typedWords("#trip"), "");
});

test("dates count today, and leaving a filter empty narrows nothing", () => {
  assert.equal(dateFrom("today", "2026-12-23"), "2026-12-23");
  assert.equal(dateFrom("week", "2026-12-23"), "2026-12-17");
  assert.equal(dateFrom("month", "2027-01-10"), "2026-12-12");
  assert.equal(dateFrom("year", "2026-12-23"), "2026-01-01");
  assert.equal(criteriaOf(NO_FILTERS, "2026-12-23"), null);
  assert.deepEqual(criteriaOf({ ...NO_FILTERS, type: "book", tag: "trip", folder: "A", date: "week" }, "2026-12-23"),
    { noteType: "book", tags: ["trip"], folder: "A", updatedFrom: "2026-12-17", updatedTo: null });
  assert.deepEqual(criteriaOf({ ...NO_FILTERS, date: "own", of: "created", from: "2026-01-01", to: "2026-02-01" }, "2026-12-23"),
    { createdFrom: "2026-01-01", createdTo: "2026-02-01" });
  assert.equal(criteriaOf({ ...NO_FILTERS, date: "own" }, "2026-12-23"), null);
});

test("every host sends a search in the one form the core reads", () => {
  assert.deepEqual(searchRequest("huts", { noteType: "book", tags: ["trip"], updatedFrom: "2026-01-01", folder: null }, null, ["a.md"], 60), {
    query: "huts", criteria: { note_type: "book", tags: ["trip"], updated_from: "2026-01-01" }, recent: ["a.md"], offset_minutes: 60, cursor: null,
  });
});

test("names and sizes read as people say them", () => {
  assert.equal(noteLabel("A/Plan.excalidraw.md"), "Plan");
  assert.equal(noteLabel("Data/Parts.csv"), "Parts");
  assert.equal(megabytes(43_170_958), "43 MB");
});
