// Report differences in unit ranges and content ranges for the synthetic notes.
import assert from "node:assert/strict";
import { notes, runNative } from "./notes.mjs";

const [native] = process.argv.slice(2);
let passed = 0;
let rangesDiffer = 0;
let contentDiffers = 0;
let kindsDiffer = 0;
const differences = [];
for (const [id, source] of notes) {
  const result = runNative(native, "blocks", source);
  assert.equal(result.status, 0, `native ${id}: ${result.stderr}`);
  const { legacy, projected } = JSON.parse(result.stdout);
  let cursor = 0;
  for (const [kind, start, end, contentStart, contentEnd] of projected) {
    assert.equal(start, cursor, `${id} ${kind}: unit coverage`);
    assert.ok(start <= contentStart && contentStart <= contentEnd && contentEnd <= end, `${id} ${kind}: content coverage`);
    cursor = end;
  }
  assert.equal(cursor, Buffer.byteLength(source), `${id}: units do not cover the source`);
  if (resultEqual(legacy, projected)) {
    passed++;
    continue;
  }
  const ranges = !resultEqual(legacy.map((unit) => unit.slice(1, 3)), projected.map((unit) => unit.slice(1, 3)));
  const content = !resultEqual(legacy.map((unit) => unit.slice(3)), projected.map((unit) => unit.slice(3)));
  const kinds = !resultEqual(legacy.map(([kind]) => kind), projected.map(([kind]) => kind));
  if (ranges) rangesDiffer++;
  if (content) contentDiffers++;
  if (kinds) kindsDiffer++;
  differences.push({ id, legacy, projected });
}
console.log(JSON.stringify({ cases: notes.length, passed, rangesDiffer, contentDiffers, kindsDiffer, differences }, null, 2));

function resultEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}
