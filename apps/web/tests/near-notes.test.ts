import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NearNotes } from "../src/near-notes.ts";
import { Meaning, pack } from "../src/search-meaning.ts";
import { UNRELATED } from "../src/search-model.ts";

const passage = (...vector: number[]) => pack(Float32Array.from(vector));

// The same notes as `notes_near_in_meaning_pair_up_and_follow_every_change` in similar.rs.
test("notes near in meaning pair up and follow every change, as on the desktop", () => {
  const near = new NearNotes(0.5);
  const all = () => near.pairs().map(({ a, b, score }) => `${a}-${b} ${score.toFixed(2)}`);
  near.set("Tide", [passage(1, 0), passage(0.8, 0.6)]);
  near.set("Moon", [passage(1, 0)]);
  near.set("Tax", [passage(0, 1)]);
  near.set("Empty", []);
  assert.deepEqual(all(), ["Moon-Tide 0.93"]);
  near.set("Moon", [passage(0, 1)]);
  assert.deepEqual(all(), ["Moon-Tax 1.00"]);
  near.remove("Tax");
  assert.deepEqual(all(), []);
});

test("each note keeps to its number of neighbours, the closest first", () => {
  const near = new NearNotes(0.1);
  for (const [name, angle] of [["A", 0], ["B", 0.1], ["C", 0.3], ["D", 0.6]] as const) near.set(name, [passage(Math.cos(angle), Math.sin(angle))]);
  assert.deepEqual(near.pairs(1).map(({ a, b }) => a + b), ["AB", "CD"]);
  assert.equal(near.pairs(5, 2).length, 2);
});

test("the model answers for similar notes only once it has read every note", async () => {
  const texts: Record<string, string> = { "Tide.md": "sea", "Moon.md": "sea", "Tax.md": "money" };
  const core = {
    findPassages: (path: string) => [{ key: texts[path] + path, start: 0, end: 3, chunk: texts[path], brief: false }],
    findWords: (query: string) => query, findMeaning: () => [],
  } as unknown as ConstructorParameters<typeof Meaning>[0];
  let read = { done: 0, total: 1 };
  const meaning = new Meaning(core, async (text) => Float32Array.from(text === "sea" ? [1, 0] : [0, 1]),
    { get: async () => [], put: async () => {}, remove: async () => {} }, (next) => { read = next; });
  const done = async () => { while (read.done < read.total) await new Promise((resolve) => setTimeout(resolve, 1)); };
  meaning.changed(Object.keys(texts), []);
  assert.equal(meaning.pairs(), null);
  await done();
  assert.deepEqual(meaning.pairs()?.map(({ a, b }) => a + b), ["Moon.mdTide.md"]);
  texts["Tax.md"] = "sea";
  meaning.changed(["Tax.md"], ["Moon.md"]);
  await done();
  assert.deepEqual(meaning.pairs()?.map(({ a, b }) => a + b), ["Tax.mdTide.md"]);
});

test("the browser and the desktop agree on what is unrelated", () => {
  const rust = readFileSync(new URL("../../../crates/pkm-embed/src/lib.rs", import.meta.url), "utf8");
  assert.ok(rust.includes(`unrelated: ${UNRELATED}`), "crates/pkm-embed/src/lib.rs has the same number");
});
