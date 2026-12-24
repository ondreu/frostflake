import assert from "node:assert/strict";
import test from "node:test";
import { wholeNotePatches } from "../src/units.ts";

const written = (before: string, after: string) => {
  const bytes = Buffer.from(before);
  const [patch] = wholeNotePatches(before, after);
  return Buffer.concat([bytes.subarray(0, patch.startByte), Buffer.from(patch.replacement), bytes.subarray(patch.endByte)]).toString();
};

test("a change between characters that share half a UTF-16 pair writes the new text", () => {
  // 😀 and 😁 share the first half; 🌀 and 🔀 (U+1F300, U+1F500) the first; U+1F600 and U+1FA00 differ in both.
  for (const [before, after] of [["a,😀,z\n", "a,😁,z\n"], ["😀", "😁"], ["x 𝔸 y", "x 𝕊 y"], ["a😀", "a😀😁"], ["😀a", "😁a"], ["é🌀é", "é🔀é"]]) {
    assert.equal(written(before, after), after, `${before} → ${after}`);
    assert.equal(written(after, before), before, `${after} → ${before}`);
  }
});

test("the patch covers only what changed", () => {
  assert.deepEqual(wholeNotePatches("ab😀cd", "ab😁cd"), [{ startByte: 2, endByte: 6, replacement: "😁" }]);
});
