// What two versions of a file differ in, said in words the core has read.
import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";

const ui = <T>(name: string): Promise<T> => import(`../../../../packages/ui/src/${name}.ts`) as Promise<T>;
const { asSentence, canvasChanges, gridChanges, notePassages, readPassages, sayGrid, sayNote } = await ui<typeof import("../../../../packages/ui/src/history-changes.ts")>("history-changes");
const { parseCanvas } = await ui<typeof import("../../../../packages/ui/src/canvas.ts")>("canvas");

test("a table says its rows, columns and cells", async () => {
  const { host } = await realVault({});
  const then = [["Item", "Price"], ["Tent", "80"], ["Stove", "35"], ["Rope", "12"]];
  const say = (now: string[][], from = then) => sayGrid(host, gridChanges(from, now), from, now).then(asSentence);
  assert.equal(await say([["Item", "Price"], ["Tent", "90"], ["Stove", "35"], ["Rope", "12"]]), "Changed 1 cell");
  assert.equal(await say([...then, ["Lamp", "20"]]), "Added row “Lamp”");
  assert.equal(await say([then[0], then[3]]), "Removed 2 rows");
  assert.equal(await say(then.map((row, index) => [...row, index ? "yes" : "Packed"])), "Added column “Packed”");
  assert.equal((await say(then.map((row) => [row[1], row[0]]))).includes("column"), true);
  assert.equal(await say(then), "Changed only the spacing");
  const renamed = gridChanges(then, [["Item", "Cost"], ...then.slice(1)]);
  assert.deepEqual([renamed.columns, renamed.cells, renamed.rows.every(({ same }) => same)], [[{ then: 0, now: 0 }, { then: 1, now: 1 }], 1, true]);
  assert.deepEqual(gridChanges([], []), { columns: [], rows: [], cells: 0 });
});

test("a canvas says its cards and connections", async () => {
  const { host } = await realVault({});
  const canvas = (nodes: object[], edges: object[] = []) => parseCanvas(JSON.stringify({ nodes, edges }));
  const card = (id: string, text: string, x = 0) => ({ id, type: "text", text, x, y: 0, width: 100, height: 60 });
  const then = canvas([card("a", "# Plan"), card("b", "Second")]);
  const changes = await canvasChanges(host, then, canvas([card("a", "# Plan", 40), card("c", "**Third**")], [{ id: "e", fromNode: "a", toNode: "c" }]));
  assert.equal(changes.say, "added card “Third”, removed card “Second”, moved card “Plan”, changed 1 connection");
  assert.deepEqual([...changes.marks], [["a", "moved"], ["c", "added"], ["b", "removed"]]);
});

test("names hold no Markdown, whatever it is", async () => {
  const { host } = await realVault({});
  const canvas = (text: string) => parseCanvas(JSON.stringify({ nodes: text ? [{ id: "a", type: "text", text, x: 0, y: 0, width: 9, height: 9 }] : [], edges: [] }));
  const card = async (text: string) => (await canvasChanges(host, canvas(""), canvas(text))).say;
  assert.equal(await card("Plan\n===\n\nx"), "added card “Plan”");
  assert.equal(await card("- [x] \\*done\\* [a\\]b](c.md)"), "added card “*done* a]b”");
  assert.equal(await card("`[[Hut]]` [[Hut|cabin]]"), "added card “[[Hut]] cabin”");
  const row = await sayGrid(host, gridChanges([["A"]], [["A"], ["`**x**` *y*"]]), [["A"]], [["A"], ["`**x**` *y*"]]);
  assert.equal(row, "added row “**x** y”");
  assert.equal(asSentence(sayNote(notePassages([], await readPassages(host, "> [!tip] Warm\n> gloves [[Hut|here]]\n")), [])), "Added “Warm gloves here”");
});
