// The artifact card shows the rendered card only. Its Markdown source stays
// reachable in the note's own Source view; the card no longer carries a
// "See raw text" disclosure (user, December 19).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const runner = readFileSync(new URL("../src/artifact-runner.tsx", import.meta.url), "utf8");

test("A1: artifact cards do not render a See raw text disclosure", () => {
  assert.doesNotMatch(runner, /See raw text/, "the card must not offer the useless disclosure");
  assert.doesNotMatch(runner, /t\("artifact\.source"/, "the artifact.source key is no longer used on the card");
  assert.doesNotMatch(runner, /<details>/, "no details/summary disclosure remains on the card");
});
