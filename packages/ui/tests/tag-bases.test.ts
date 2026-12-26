import assert from "node:assert/strict";
import { test } from "node:test";
import { chosenTagView, keepTagView, plainTag, tagBaseName, tagBaseSource, TAG_VIEWS } from "../src/tag-bases.ts";
import { navigateTab, place, type Workspace } from "../src/workspace-navigation.ts";

test("a tag's list asks for the tag and what is under it, whatever is in its name", () => {
  assert.match(tagBaseSource("#work/lab", true), /^filters: 'file\.hasTag\("work\/lab"\)'\nviews:\n/);
  assert.match(tagBaseSource("it's", false), /^filters: 'file\.hasTag\("it''s"\)'\n/);
  assert.match(tagBaseSource('a"b', false), /hasTag\("a\\"b"\)/);
  assert.deepEqual([...tagBaseSource("x", true).matchAll(/ {2}- type: (\w+)/g)].map((match) => match[1]), [...TAG_VIEWS]);
  assert.ok(tagBaseSource("x", true).includes("note.type") && !tagBaseSource("x", false).includes("note.type"));
  assert.equal(plainTag(" ##a/b "), "a/b");
  assert.equal(tagBaseName("#work/lab"), "work lab", "a file's name has no slash");
});

test("tags open in the view last chosen for one", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } };
  assert.equal(chosenTagView(storage), 0);
  keepTagView(2, storage);
  assert.equal(chosenTagView(storage), 2);
  keepTagView(9, storage);
  assert.equal(chosenTagView(storage), 2);
});

test("Back leads from a note to the tag it was opened from, and from there to the note before", () => {
  const start: Workspace = { tabs: [{ id: "Dune.md", label: "Dune", icon: "file", path: "Dune.md" }], active: "Dune.md" };
  const listed = navigateTab(start, { id: "tag:sf", label: "#sf", icon: "table", baseView: 0, tag: "sf" });
  const other = navigateTab(listed, { id: "tag:work", label: "#work", icon: "table", baseView: 0, tag: "work" });
  assert.deepEqual(other.tabs[0].history?.entries.map(place), ["Dune.md", "tag:sf", "tag:work"], "two tags are two places");
  assert.equal(place(other.tabs[0]), "tag:work");
});
