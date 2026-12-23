import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countOf, draftOf, includeUnsure, mergeTypes, patchType, renameType, sameName, splitsOf, splitType, toChoices,
} from "../src/import-draft.ts";
import type { Suggestion, Suggestions } from "../src/import-model.ts";

const kind = (id: string, over: Partial<Suggestion> = {}): Suggestion => ({
  id, name: id, plural: `${id}s`, icon: "file", built_in: false, recommended: true, reasons: [],
  sure: [`${id}/1.md`, `${id}/2.md`, `${id}/3.md`], unsure: [], examples: [], properties: [], ...over,
});
const found: Suggestions = {
  types: [
    kind("Book", {
      unsure: ["Inbox/Maybe.md"],
      properties: [{ from: "writer", to: "author", kind: "text", notes: 3 }, { from: "mood", to: null, kind: "text", notes: 1 }],
      splits: [
        { by: "folder", parts: [{ id: "folder:a", label: "A", name: "Novel", plural: "Novels", notes: 1 }, { id: "folder:b", label: "B", name: "Manual", plural: "Manuals", notes: 1 }] },
        { by: "tag", parts: [{ id: "tag:x", label: "x", name: "X", plural: "Xs", notes: 1 }, { id: "tag:y", label: "y", name: "Y", plural: "Ys", notes: 2 }] },
      ],
    }),
    kind("Person", { properties: [{ from: "phone", to: "phone", kind: "text", notes: 3 }] }),
    kind("Thing", { recommended: false }),
  ],
  undecided: [{ path: "Odd.md", could_be: ["Book", "Person"] }], notes: 12, plain: 2,
};
const type = (draft: ReturnType<typeof draftOf>, key: string) => draft.types.find((item) => item.key === key)!;

test("an untouched answer names only the recommended types and changes no property", () => {
  assert.deepEqual(toChoices(draftOf(found), found), { types: [
    { name: "Book", plural: "Books", icon: "file", from: [{ suggestion: "Book" }], properties: [] },
    { name: "Person", plural: "Persons", icon: "file", from: [{ suggestion: "Person" }], properties: [] },
  ], notes: {} });
});

test("a new name brings its plural until the person wrote one", () => {
  let draft = renameType(draftOf(found), "Book", "Story");
  assert.equal(type(draft, "Book").plural, "Stories");
  draft = renameType(patchType(draft, "Book", { plural: "My stories" }), "Book", "Tale");
  assert.equal(type(draft, "Book").plural, "My stories");
});

test("merging keeps every note, property and single decision", () => {
  let draft = draftOf(found);
  draft = { ...draft, notes: { "Odd.md": "Person" } };
  draft = mergeTypes(draft, "Person", "Book");
  assert.equal(draft.types.length, 2);
  assert.equal(countOf(draft, type(draft, "Book"), found), 7);
  const choices = toChoices(draft, found);
  assert.deepEqual(choices.types[0].from, [{ suggestion: "Book" }, { suggestion: "Person" }]);
  assert.deepEqual(choices.notes, { "Odd.md": "Book" });
  assert.deepEqual(type(draft, "Book").properties.map((map) => map.from), ["writer", "mood", "phone"]);
});

test("a split keeps what is in no part, and drops an empty rest", () => {
  const byFolder = splitType(draftOf(found), "Book", 0, found);
  assert.deepEqual(byFolder.types.map((item) => item.name), ["Book", "Novel", "Manual", "Person", "Thing"]);
  assert.equal(countOf(byFolder, type(byFolder, "Book"), found), 1);
  assert.deepEqual(splitsOf(type(byFolder, "Book/folder:a"), found), [], "a part is not split again");
  const byTag = splitType(draftOf(found), "Book", 1, found);
  assert.deepEqual(byTag.types.map((item) => item.name), ["X", "Y", "Person", "Thing"]);
});

test("a part that is switched off stays plain instead of returning to the whole", () => {
  const draft = patchType(splitType(draftOf(found), "Book", 0, found), "Book/folder:a", { on: false });
  const choices = toChoices(draft, found);
  assert.deepEqual(choices.types.at(-1), { name: "Note", from: [{ suggestion: "Book", part: "folder:a" }] });
  assert.equal(countOf(draft, type(draft, "Book"), found), 1, "its notes are not counted in the whole");
});

test("only edited properties are sent", () => {
  const draft = patchType(draftOf(found), "Book", { properties: [
    { from: "writer", to: "by", kind: "link", notes: 3 }, { from: "mood", to: "mood", kind: "text", notes: 1 },
  ] });
  assert.deepEqual(toChoices(draft, found).types[0].properties, [
    { from: "writer", to: "by", kind: "link" }, { from: "mood", to: "mood" },
  ]);
  const off = patchType(draft, "Book", { properties: [{ from: "writer", to: " ", kind: "text", notes: 3 }] });
  assert.deepEqual(toChoices(off, found).types[0].properties, [{ from: "writer", to: null }], "no name leaves it on the note");
});

test("less certain notes and single notes change the count", () => {
  let draft = includeUnsure(draftOf(found), "Book", true);
  assert.equal(countOf(draft, type(draft, "Book"), found), 4);
  draft = { ...draft, notes: { "Book/1.md": null, "Odd.md": "Book" } };
  assert.equal(countOf(draft, type(draft, "Book"), found), 4);
  assert.deepEqual(toChoices(patchType(draft, "Book", { on: false }), found).notes, { "Book/1.md": null, "Odd.md": null });
});

test("two cards with one name say so", () => {
  const draft = renameType(draftOf(found), "Person", "book");
  assert.equal(sameName(draft, type(draft, "Person")), true);
  assert.equal(sameName(draftOf(found), type(draftOf(found), "Person")), false);
});

test("switching on a type with only doubtful notes takes those notes", () => {
  const doubtful: Suggestions = { types: [kind("Meeting", { recommended: false, sure: [], unsure: ["a.md", "b.md"] })], undecided: [], notes: 2, plain: 2 };
  const draft = patchType(draftOf(doubtful), "Meeting", { on: true });
  assert.equal(countOf(draft, draft.types[0], doubtful), 2);
  assert.deepEqual(toChoices(draft, doubtful).types[0].from, [{ suggestion: "Meeting", include_unsure: true }]);
});
