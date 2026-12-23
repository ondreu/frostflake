import assert from "node:assert/strict";
import { test } from "node:test";
import { sharedNext } from "../src/shared-next.ts";

test("listings asked for at once share a walk, but never one that began before", async () => {
  const files = ["a.md"];
  let walks = 0;
  const list = sharedNext(async () => { walks += 1; const seen = [...files]; await new Promise((done) => setTimeout(done, 5)); return seen; });
  const first = list();
  files.push("b.md");
  const rest = await Promise.all([list(), list(), list()]);
  assert.deepEqual(await first, ["a.md"]);
  for (const paths of rest) assert.deepEqual(paths, ["a.md", "b.md"]);
  assert.equal(walks, 2);
  rest[0].length = 0;
  assert.equal(rest[1].length, 2, "each caller has a list of its own");
});

test("a failed walk fails its own caller only", async () => {
  let walks = 0;
  const list = sharedNext(async () => { walks += 1; await new Promise((done) => setTimeout(done, 1)); if (walks === 1) throw new Error("busy"); return ["a.md"]; });
  const first = list();
  const second = list();
  await assert.rejects(first, /busy/);
  assert.deepEqual(await second, ["a.md"]);
});
