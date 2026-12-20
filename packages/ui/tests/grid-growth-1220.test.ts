import assert from "node:assert/strict";
import { test } from "node:test";
import { gridGrowthEdits, planExpandedTable } from "../src/grid-growth.ts";

test("growth plans columns and rows before writing cells", () => {
  assert.deepEqual(gridGrowthEdits({ rows: 3, columns: 2 }, [{ at: { row: 4, column: 3 }, value: "x\\|y" }]), [
    { op: "insert_column", column: 2 }, { op: "insert_column", column: 3 },
    { op: "insert_row", row: 3 }, { op: "insert_row", row: 4 },
    { op: "set_cell", row: 4, column: 3, value: "x\\|y" },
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
  const noCells = async () => [[{ start: end, end: end }, { start: end, end: end }], [], [{ start: end, end: end }, { start: end, end: end }]];
  const patch = await planExpandedTable(source, { start, end }, { rows: 2, columns: 1 },
    [{ at: { row: 2, column: 1 }, value: "x" }], planner, async () => {
      const cell = { start: end + "<insert_column><insert_row>".length, end: end + "<insert_column><insert_row>".length };
      return [[cell, cell], [cell, cell], [cell, cell]];
    });
  assert.ok(patch);
  const bytes = new TextEncoder().encode(source);
  const actual = new TextDecoder().decode(bytes.slice(0, patch.startByte)) + patch.replacement + new TextDecoder().decode(bytes.slice(patch.endByte));
  assert.equal(actual, prefix + table + "<insert_column><insert_row>x" + suffix);
  await assert.rejects(() => planExpandedTable(source, { start, end }, { rows: 2, columns: 1 },
    [{ at: { row: 2, column: 1 }, value: "x" }], async () => ({ startByte: 0, endByte: 0, replacement: "bad" }), noCells));
});

// A small GFM table model for the growth tests: rows appended at the table
// end, cell ranges trimmed between unescaped pipes (header first, no
// delimiter row), byte offsets into the UTF-8 source including any BOM.
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { ignoreBOM: true });
function tableLines(bytes: Uint8Array, start: number) {
  const lines: { start: number; end: number; next: number }[] = [];
  let at = start;
  while (at < bytes.length && bytes[at] === 0x7c) {
    let stop = at;
    while (stop < bytes.length && bytes[stop] !== 0x0a) stop += 1;
    const end = stop > at && bytes[stop - 1] === 0x0d ? stop - 1 : stop;
    lines.push({ start: at, end, next: Math.min(stop + 1, bytes.length) });
    at = stop + 1;
  }
  return lines;
}
async function fakeCells(source: string, start: number) {
  const bytes = enc.encode(source);
  return tableLines(bytes, start).filter((_, index) => index !== 1).map((line) => {
    const pipes: number[] = [];
    for (let i = line.start; i < line.end; i += 1) {
      let slashes = 0;
      for (let j = i - 1; j >= line.start && bytes[j] === 0x5c; j -= 1) slashes += 1;
      if (bytes[i] === 0x7c && slashes % 2 === 0) pipes.push(i);
    }
    const cells = [];
    for (let k = 0; k + 1 < pipes.length; k += 1) {
      let a = pipes[k] + 1;
      let b = pipes[k + 1];
      while (a < b && bytes[a] === 0x20) a += 1;
      while (b > a && bytes[b - 1] === 0x20) b -= 1;
      cells.push(a === b ? { start: pipes[k] + 1, end: pipes[k] + 1 } : { start: a, end: b });
    }
    return cells;
  });
}
async function fakePlanner(source: string, range: { start: number; end: number }, edit: { op: string }) {
  if (edit.op !== "insert_row") return null;
  const bytes = enc.encode(source);
  const lines = tableLines(bytes, range.start);
  const header = lines[0];
  const columns = (dec.decode(bytes.subarray(header.start, header.end)).match(/(?<!\\)\|/g)?.length ?? 2) - 1;
  const eol = dec.decode(bytes.subarray(header.end, header.next));
  const last = lines[lines.length - 1];
  const row = "|" + " |".repeat(columns);
  return { startByte: last.next, endByte: last.next, replacement: (last.next === last.end ? eol : "") + row + eol };
}
function applied(source: string, patch: { startByte: number; endByte: number; replacement: string }) {
  const bytes = enc.encode(source);
  return dec.decode(bytes.subarray(0, patch.startByte)) + patch.replacement + dec.decode(bytes.subarray(patch.endByte));
}

test("growing a table in a note with a BOM keeps every byte outside it and edits the right cells", async () => {
  const prefix = "\uFEFFPréface\r\n\r\n";
  const table = "| A | B |\r\n|:--|--:|\r\n| x | y |\r\n";
  const suffix = "\r\nTail 🧊\n";
  const source = prefix + table + suffix;
  const start = enc.encode(prefix).length;
  const end = start + enc.encode(table).length;
  const patch = await planExpandedTable(source, { start, end }, { rows: 2, columns: 2 },
    [{ at: { row: 2, column: 0 }, value: "zz" }, { at: { row: 2, column: 1 }, value: "yy" }], fakePlanner, fakeCells);
  assert.ok(patch);
  assert.equal(patch.startByte, start);
  assert.equal(patch.endByte, end);
  assert.equal(applied(source, patch), prefix + "| A | B |\r\n|:--|--:|\r\n| x | y |\r\n| zz| yy|\r\n" + suffix);
});

test("growing a table writes backslash and escaped-pipe cells byte for byte", async () => {
  const table = "| a | b |\n|---|---|\n| 1 | 2 |\n";
  const source = "Intro\n\n" + table + "\nEnd\n";
  const start = enc.encode("Intro\n\n").length;
  const end = start + enc.encode(table).length;
  const patch = await planExpandedTable(source, { start, end }, { rows: 2, columns: 2 },
    [{ at: { row: 2, column: 0 }, value: "C:\\temp" }, { at: { row: 2, column: 1 }, value: "x\\\\\\|y" }], fakePlanner, fakeCells);
  assert.ok(patch);
  assert.equal(applied(source, patch), "Intro\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| C:\\temp| x\\\\\\|y|\n\nEnd\n");
});
