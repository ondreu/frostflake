import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCanvas } from "../src/canvas.ts";
import { align, asSentence, byDay, canvasChanges, dayName, drawingChanges, gridChanges, notePassages, passages, propertyChanges, sayGrid, sayNote } from "../src/history-changes.ts";
import { restoreUndoProblem, undoRestore } from "../src/history-undo.ts";
import type { Unit } from "../src/units.ts";

const bytes = (text: string) => new TextEncoder().encode(text).length;
/** The units of a simple note, one for each line: headings, list items, tasks and paragraphs. */
function read(source: string) {
  let at = 0;
  const units = source.split("\n").map((line): Unit => {
    const [, mark, text] = /^(#+ |- \[[ x]\] |- |)(.*)$/.exec(line)!;
    const start = at, end = at + bytes(line);
    at = end + 1;
    return { kind: !line ? "blank" : mark.startsWith("#") ? "heading" : mark ? "list_item" : "paragraph", start, end, content_start: start + bytes(mark), content_end: end, level: 0,
      ordered: false, task: mark.includes("[") ? { offset: start + 3, checked: mark.includes("x"), mark: mark[3] } : null, hash: "",
      inline: [{ t: "strong", children: [{ t: "text", text: text.replaceAll("*", ""), start: 0, end: 0 }], start: 0, end: 0 }], cells: [], aligns: [] };
  });
  return passages(source, units);
}
const said = (then: string, now: string, was: [string, string][] = [], is: [string, string][] = []) =>
  asSentence(sayNote(notePassages(read(then), read(now)), propertyChanges(new Map(was), new Map(is))));

test("a note's change is said in its words, never in Markdown", () => {
  assert.equal(said("# Trip\n\nPack.", "# Trip\n\nPack.\n\n**Book** the *train*."), "Added “Book the train.”");
  assert.equal(said("- Milk\n- Bread", "- Bread"), "Removed “Milk”");
  assert.equal(said("Meet at nine by the old gate.", "Meet at ten by the old gate."), "Changed “Meet at ten by the old gate.”");
  assert.equal(said("- [ ] Call Eva", "- [x] Call Eva"), "Ticked off “Call Eva”");
  assert.equal(said("- [x] Call Eva", "- [ ] Call Eva"), "Opened “Call Eva” again");
  assert.equal(said("One\n\nTwo words here", "Two words here\n\nOne"), "Moved “One”");
  assert.equal(said("A", "A\n\nMilk\n\nBread"), "Added “Milk” and 1 more change");
  assert.equal(said("A", "A\n\nMilk\n\nBread\n\nEggs"), "Added “Milk” and 2 more changes");
  assert.equal(said("One\nTwo", "One\n\nTwo"), "Changed only the spacing");
  for (const text of [said("A", "A\n\n**x**"), said("A", "# A"), said("A", "- [x] A")]) assert.doesNotMatch(text, /[*#[\]]/);
});

test("a long passage is cut between words, and accents survive", () => {
  assert.equal(said("", "Příliš žluťoučký kůň úpěl ďábelské ódy a pak odešel domů."), "Added “Příliš žluťoučký kůň úpěl ďábelské ódy a…”");
});

test("properties are named, and `updated` alone says nothing", () => {
  assert.equal(said("A", "A", [["status", "Draft"], ["updated", "1"]], [["status", "Done"], ["updated", "2"]]), "Changed status");
  assert.equal(said("A", "A", [["updated", "1"]], [["updated", "2"]]), "Changed only the spacing");
});

test("a rewritten passage stands beside the one it took the place of", () => {
  const steps = notePassages(read("Same\nThe river runs north here.\nEnd"), read("Same\nBrand new thing\nThe river runs south here.\nEnd"));
  assert.deepEqual(steps.map(({ then, now, same }) => [then?.words, now?.words, same]), [["Same", "Same", true], [undefined, "Brand new thing", false],
    ["The river runs north here.", "The river runs south here.", false], ["End", "End", true]]);
});

test("long texts are aligned in time, and nothing is lost or made up", () => {
  const then = Array.from({ length: 9_000 }, (_, index) => `a${index}`), now = then.map((text, index) => index % 2 ? text : `b${index}`);
  const steps = align(then, now, (text) => text);
  assert.deepEqual(steps.flatMap((step) => step.then ?? []), then);
  assert.deepEqual(steps.flatMap((step) => step.now ?? []), now);
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) % 4;
  for (let run = 0; run < 200; run += 1) {
    const [a, b] = [Array.from({ length: random() * 3 }, random), Array.from({ length: random() * 3 }, random)].map((list) => list.map(String));
    const steps = align(a, b, (text) => text);
    assert.deepEqual(steps.flatMap((step) => step.then ?? []), a);
    assert.deepEqual(steps.flatMap((step) => step.now ?? []), b);
    for (const step of steps) if (step.then !== undefined && step.now !== undefined) assert.equal(step.then, step.now);
  }
});

test("a table says its rows, columns and cells", () => {
  const then = [["Item", "Price"], ["Tent", "80"], ["Stove", "35"], ["Rope", "12"]];
  const say = (now: string[][], from = then) => asSentence(sayGrid(gridChanges(from, now), from, now));
  assert.equal(say([["Item", "Price"], ["Tent", "90"], ["Stove", "35"], ["Rope", "12"]]), "Changed 1 cell");
  assert.equal(say([...then, ["Lamp", "20"]]), "Added row “Lamp”");
  assert.equal(say([then[0], then[3]]), "Removed 2 rows");
  assert.equal(say(then.map((row, index) => [...row, index ? "yes" : "Packed"])), "Added column “Packed”");
  assert.equal(say(then.map((row) => [row[1], row[0]])).includes("column"), true);
  assert.equal(say(then), "Changed only the spacing");
  const renamed = gridChanges(then, [["Item", "Cost"], ...then.slice(1)]);
  assert.deepEqual([renamed.columns, renamed.cells, renamed.rows.every(({ same }) => same)], [[{ then: 0, now: 0 }, { then: 1, now: 1 }], 1, true]);
  assert.deepEqual(gridChanges([], []), { columns: [], rows: [], cells: 0 });
});

test("a canvas says its cards and connections", () => {
  const canvas = (nodes: object[], edges: object[] = []) => parseCanvas(JSON.stringify({ nodes, edges }));
  const card = (id: string, text: string, x = 0) => ({ id, type: "text", text, x, y: 0, width: 100, height: 60 });
  const then = canvas([card("a", "# Plan"), card("b", "Second")]);
  const changes = canvasChanges(then, canvas([card("a", "# Plan", 40), card("c", "**Third**")], [{ id: "e", fromNode: "a", toNode: "c" }]));
  assert.equal(changes.say, "added card “Third”, removed card “Second”, moved card “Plan”, changed 1 connection");
  assert.deepEqual([...changes.marks], [["a", "moved"], ["c", "added"], ["b", "removed"]]);
});

test("a drawing says its shapes, and what Excalidraw rewrites by itself is no change", () => {
  const shape = (id: string, more: object = {}) => ({ id, type: "rectangle", x: 0, y: 0, version: 1, versionNonce: 1, ...more });
  const then = { elements: [shape("a"), shape("b")] };
  assert.equal(drawingChanges(then, { elements: [shape("a", { version: 9, versionNonce: 4 }), shape("b", { isDeleted: true }), shape("c", { text: "Lake" })] }).say, "added “Lake”, removed 1 shape");
  assert.equal(drawingChanges(then, { elements: [shape("a", { x: 5 }), shape("b", { strokeColor: "red" })] }).say, "changed 1 shape, moved 1 shape");
  assert.equal(drawingChanges(then, { elements: [shape("a", { version: 2 }), shape("b")] }).say, "changed nothing you can see");
});

test("versions stand under their day", () => {
  const now = Date.parse("2026-01-01T09:00:00Z"), date = (day: string, year: boolean) => `${day}${year ? " y" : ""}`;
  assert.deepEqual(["2026-01-01T08:00:00Z", "2025-12-31T23:00:00Z", "2025-12-30T10:00:00Z", ""].map((time) => dayName(Date.parse(time), now, date, "UTC")), ["Today", "Yesterday", "2025-12-30 y", ""]);
  assert.deepEqual(byDay(["a1", "a2", "b1"], (row) => row[0]), [{ day: "a", rows: ["a1", "a2"] }, { day: "b", rows: ["b1"] }]);
});

test("undoing a restore puts back every byte, and only over the restored text", async () => {
  const before = { path: "A.md", source: "\ufeffPůvodní\r\n", revision: "r1" }, restored = { path: "A.md", source: "Starší 🌲\n", revision: "r2" };
  const asked: unknown[] = [];
  await undoRestore({ editNote: async (request) => { asked.push(request); return before; } }, restored, before);
  assert.deepEqual(asked, [{ path: "A.md", revision: "r2", patches: [{ startByte: 0, endByte: bytes(restored.source), replacement: before.source }] }]);
  assert.match(restoreUndoProblem({ kind: "conflict" })!, /nothing was undone/);
  assert.equal(restoreUndoProblem(new Error("x")), null);
});
