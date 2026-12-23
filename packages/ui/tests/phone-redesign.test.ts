import assert from "node:assert/strict";
import test from "node:test";
import { splitDock } from "../src/dock.ts";
import { knownNoteCount } from "../src/explorer-model.ts";
import { explorerMenuItems } from "../src/context-menu-model.ts";
import { readPhoneHome, writePhoneHome } from "../src/home-choice.ts";
import { markParts, phoneHits } from "../src/phone-search-model.ts";
import { listEdit, wrapEdit, type TextEdit } from "../src/source-tools-model.ts";

const ids = (items: { id: string }[]) => items.map(({ id }) => id);
const screens = (off: string[] = []) => ["home", "files", "tasks", "inbox", "daily", "graph", "agent"].map((id) => ({ id, visible: !off.includes(id) }));

test("the dock holds four screens and Home's tiles the rest", () => {
  const { dock, tiles } = splitDock(screens());
  assert.deepEqual(ids(dock), ["home", "files", "tasks", "daily"]);
  assert.deepEqual(ids(tiles), ["inbox", "agent", "graph"]);
});

test("Inbox takes the place of a screen that is off, and nothing is lost", () => {
  for (const off of ["tasks", "daily"]) {
    const { dock, tiles } = splitDock(screens([off]));
    assert.equal(dock.length, 4);
    assert.ok(ids(dock).includes("inbox"));
    assert.deepEqual(ids(tiles), ["agent", "graph"]);
  }
  const { dock, tiles } = splitDock(screens(["tasks", "daily", "inbox"]));
  assert.deepEqual([...ids(dock), ...ids(tiles)], ["home", "files", "agent", "graph"]);
});

test("the phone's home page is Quick access until Hearth is chosen there, whatever the window uses", () => {
  const kept = new Map([["pkm-settings", '{"home":"hearth"}']]);
  const store = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } };
  assert.equal(readPhoneHome(store), "quick");
  writePhoneHome("hearth", store);
  assert.equal(readPhoneHome(store), "hearth");
  assert.equal(kept.get("pkm-settings"), '{"home":"hearth"}');
  assert.equal(readPhoneHome({ getItem: () => { throw new Error("blocked"); }, setItem: () => {} }), "quick");
});

test("search shows a note once, a name match first, and counts its other places", () => {
  const paths = ["Work/Plan.md", "Work/Notes.md", "Plans/Other.md", "Café.md"];
  const hits = [{ path: "Work/Notes.md", excerpt: "the plan" }, { path: "Work/Notes.md", excerpt: "a plan" }, { path: "Work/Plan.md", excerpt: "plan it" }];
  assert.deepEqual(phoneHits(paths, hits, "plan"), [
    { path: "Work/Plan.md", excerpt: "plan it", more: 0 },
    { path: "Work/Notes.md", excerpt: "the plan", more: 1 },
    { path: "Plans/Other.md", more: 0 },
  ]);
  assert.deepEqual(phoneHits(paths, [], "cafe").map(({ path }) => path), ["Café.md"]);
  assert.deepEqual(phoneHits(paths, hits, "  "), []);
});

test("a match is marked whatever its accents, and the text itself never changes", () => {
  for (const text of ["Café sources", "Cafe\u0301 sources", "nothing", "", "İstanbul café 🎿"]) {
    assert.equal(markParts(text, "cafe").map((part) => part.text).join(""), text);
  }
  assert.deepEqual(markParts("Cafe\u0301 sources", "cafe"), [{ text: "Cafe\u0301", hit: true }, { text: " sources", hit: false }]);
  assert.deepEqual(markParts("a plan", "plan a").filter((part) => part.hit).map((part) => part.text), ["a", "plan"]);
});

test("a folder that has not been read says so instead of counting 0 notes", () => {
  const listings = new Map([
    ["A", { entries: [{ kind: "note", path: "A/1.md" }, { kind: "folder", path: "A/B" }], next: null }],
    ["Long", { entries: [{ kind: "note", path: "Long/1.md" }], next: "more" }],
    ["Empty", { entries: [], next: null }],
  ]) as unknown as Parameters<typeof knownNoteCount>[0];
  assert.equal(knownNoteCount(listings, "Closed"), null);
  assert.equal(knownNoteCount(listings, "A"), null, "its subfolder is still unread");
  assert.equal(knownNoteCount(listings, "Long"), null, "more files than were listed");
  assert.equal(knownNoteCount(listings, "Empty"), 0);
  const all = new Map(listings).set("A/B", { entries: [{ kind: "note", path: "A/B/2.md" }], next: null } as never);
  assert.equal(knownNoteCount(all, "A"), 2);
  const label = (noteCount: number | null) => explorerMenuItems("folder", { canWrite: true, hasDrawing: true, hasBeside: true, noteCount, hasFolderWrite: true, hasRename: true, hasTrash: true })
    .find((item) => item.id === "delete")!.label;
  assert.equal(label(null), "Delete folder");
  assert.equal(label(2), "Delete folder · 2 note(s)");
});

const apply = (value: string, edit: TextEdit) => ({ text: value.slice(0, edit.from) + edit.text + value.slice(edit.to), picked: [edit.start, edit.end] });

test("Source marks wrap and unwrap, and leave every other byte alone", () => {
  const value = "one\r\ntwo words\r\nthree";
  const on = apply(value, wrapEdit(value, 5, 8, "**", "**"));
  assert.equal(on.text, "one\r\n**two** words\r\nthree");
  assert.equal(apply(on.text, wrapEdit(on.text, on.picked[0], on.picked[1], "**", "**")).text, value);
  assert.equal(apply("**two**", wrapEdit("**two**", 2, 5, "*", "*")).text, "***two***", "italic inside bold adds, not strips");
});

test("Source line tools turn the touched lines and nothing else", () => {
  const value = "a\r\nb\nc";
  assert.equal(apply(value, listEdit(value, 3, 3, "bullet")).text, "a\r\n- b\nc");
  assert.equal(apply("- b", listEdit("- b", 1, 1, "bullet")).text, "b");
  assert.equal(apply("- b", listEdit("- b", 1, 1, "task")).text, "- [ ] b");
  assert.equal(apply("## b", listEdit("## b", 4, 4, "bullet")).text, "- b");
  assert.equal(apply("- a\n- b", listEdit("- a\n- b", 0, 7, "indent")).text, "\t- a\n\t- b");
  assert.equal(apply("\t- a", listEdit("\t- a", 2, 2, "outdent")).text, "- a");
  assert.equal(apply("", listEdit("", 0, 0, "task")).text, "- [ ] ");
});
