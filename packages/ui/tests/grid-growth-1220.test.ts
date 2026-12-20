import assert from "node:assert/strict";
import { test } from "node:test";
import { gridGrowthEdits, planExpandedTable } from "../src/grid-growth.ts";

test("growth plans columns and rows before writing cells", () => {
  assert.deepEqual(gridGrowthEdits({ rows: 3, columns: 2 }, [{ at: { row: 4, column: 3 }, value: "x\\|y" }]), [
    { op: "insert_column", column: 2 }, { op: "insert_column", column: 3 },
    { op: "insert_row", row: 3 }, { op: "insert_row", row: 4 },
    { op: "set_cell", row: 4, column: 3, value: "x|y" },
  ]);
});

test("growth refuses invalid or oversized addresses and does not grow for empty outside cells", () => {
  assert.throws(() => gridGrowthEdits({ rows: 1, columns: 1 }, [{ at: { row: 2000, column: 0 }, value: "x" }]));
  assert.throws(() => gridGrowthEdits({ rows: 1, columns: 1 }, [{ at: { row: 1, column: -1 }, value: "x" }]));
  assert.deepEqual(gridGrowthEdits({ rows: 1, columns: 1 }, [{ at: { row: 5, column: 3 }, value: "" }]), []);
});

test("expanded table planning preserves every byte outside its range", async () => {
  const prefix = "Préface\r\n";
  const table = "| h |\r\n|---|\r\n| v |\r\n";
  const suffix = "\r\nTail 🧊\n";
  const source = prefix + table + suffix;
  const start = new TextEncoder().encode(prefix).length;
  const end = start + new TextEncoder().encode(table).length;
  const planner = async (_source: string, range: { start: number; end: number }, edit: { op: string }) => ({
    startByte: range.end, endByte: range.end, replacement: `<${edit.op}>`,
  });
  const patch = await planExpandedTable(source, { start, end }, { rows: 2, columns: 1 },
    [{ at: { row: 2, column: 1 }, value: "x" }], planner);
  assert.ok(patch);
  const bytes = new TextEncoder().encode(source);
  const actual = new TextDecoder().decode(bytes.slice(0, patch.startByte)) + patch.replacement + new TextDecoder().decode(bytes.slice(patch.endByte));
  assert.equal(actual, prefix + table + "<insert_column><insert_row><set_cell>" + suffix);
  await assert.rejects(() => planExpandedTable(source, { start, end }, { rows: 2, columns: 1 },
    [{ at: { row: 2, column: 1 }, value: "x" }], async () => ({ startByte: 0, endByte: 0, replacement: "bad" })));
});
