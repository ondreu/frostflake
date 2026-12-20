import { test } from "node:test";
import assert from "node:assert/strict";
import { rebaseSourceEdit } from "../src/source-edit-model.ts";

test("a Source edit and a separate change elsewhere both survive", () => {
  const base = "Alpha\n\nBeta\n\nGamma\n";
  const mine = "Alpha one\n\nBeta\n\nGamma\n";
  const latest = "Alpha\n\nBeta\n\nGamma two\n";
  assert.equal(rebaseSourceEdit(base, mine, latest), "Alpha one\n\nBeta\n\nGamma two\n");
});

test("overlapping changes are a conflict", () => {
  const base = "Alpha\n\nBeta\n";
  assert.equal(rebaseSourceEdit(base, "Alpha\n\nBetter\n", "Alpha\n\nBest\n"), null);
});

test("changes that meet at one point are a conflict (order would be a guess)", () => {
  const base = "Alpha Beta\n";
  assert.equal(rebaseSourceEdit(base, "Alpha X Beta\n", "Alpha Y Beta\n"), null);
});

test("no edit of mine takes the latest text; no change elsewhere keeps mine", () => {
  assert.equal(rebaseSourceEdit("a\n", "a\n", "b\n"), "b\n");
  assert.equal(rebaseSourceEdit("a\n", "c\n", "a\n"), "c\n");
});

test("an append elsewhere at the end does not touch an edit at the start", () => {
  const base = "Draft the outline\nThursday\n";
  const mine = "Draft the outline and the summary\nThursday\n";
  const latest = base + "Added in another tab.\n";
  assert.equal(rebaseSourceEdit(base, mine, latest), mine + "Added in another tab.\n");
});

test("half a surrogate pair is found; whole pairs and plain text are not", async () => {
  const { hasLoneSurrogate } = await import("../src/source-edit-model.ts");
  assert.equal(hasLoneSurrogate("wave 👋🏽 ok"), false);
  assert.equal(hasLoneSurrogate("plain"), false);
  assert.equal(hasLoneSurrogate("\uD83Dx\uDC4B"), true);
  assert.equal(hasLoneSurrogate("x\uDC4B"), true);
  assert.equal(hasLoneSurrogate("\uD83D"), true);
});

test("two changes on the same line are a conflict, even a few characters apart", () => {
  // The case a character diff produced: the agent's new line was placed after
  // "- [" of the next line, beside a Source edit at that line's start.
  const base = "Intro\n- [x] Draft\n";
  const mine = "Intro\nMine - [x] Draft\n";
  const latest = "Intro\n- [ ] Agent task\n- [x] Draft\n";
  assert.equal(rebaseSourceEdit(base, mine, latest), null);
});

test("changes on neighbouring lines still merge", () => {
  const base = "One\nTwo\nThree\n";
  assert.equal(rebaseSourceEdit(base, "One!\nTwo\nThree\n", "One\nTwo?\nThree\n"), "One!\nTwo?\nThree\n");
});
