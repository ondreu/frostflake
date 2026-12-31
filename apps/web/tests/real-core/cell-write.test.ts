import assert from "node:assert/strict";
import { test } from "node:test";
import type { CellPlace, Unsaved } from "../../../../packages/ui/src/cell-write.ts";
import { realVault } from "./host.ts";

const { CellConflict, CellWriter, sameBlock, sameCell, writeCell } = await import("../../../../packages/ui/src/cell-write.ts");
const { csvFences } = await import("../../../../packages/ui/src/csv-fence.ts");
const { host: core } = await realVault({});
const fencesOf = async (text: string) => csvFences(text, await core.blocks(text));

// A vault with one file: every write is checked against its revision, as in
// the core. Cells here hold no quotes, so a line split is the parser.
function vault(source: string) {
  const file = { source, version: 1, writes: 0, refuse: null as unknown, before: null as (() => void) | null };
  const snapshot = () => ({ path: "Sheets.md", source: file.source, revision: `r${file.version}` });
  const parse = (text: string) => ({ delimiter: ",", rows: text.replace(/\n$/, "").split("\n").map((line) => line.split(",")) });
  const inside = (text: string) => text.split("\n").slice(1, -2).join("\n");
  const plan = (text: string, offset: number, row: number, column: number, value: string) => {
    const rows = parse(text).rows;
    while (rows.length <= row) rows.push([]);
    while (rows[row].length <= column) rows[row].push("");
    if (rows[row][column] === value) return null;
    rows[row][column] = value;
    return { startByte: offset, endByte: offset + text.length, replacement: rows.map((line) => line.join(",")).join("\n") };
  };
  const host = {
    listPaths: async () => ["Sheets.md"],
    blocks: core.blocks.bind(core),
    readNote: async () => snapshot(),
    sheet: async (text: string) => parse(text),
    csvBlock: async (text: string, index: number) => {
      const fence = (await fencesOf(text))[index];
      if (!fence) throw { kind: "failed", code: "not_found", message: "no block" };
      return { grid: parse(inside(fence.text)), values: [] };
    },
    planCellEdit: async (text: string, row: number, column: number, value: string) => plan(text.replace(/\n$/, ""), 0, row, column, value),
    planCsvBlockEdit: async (text: string, index: number | undefined, edit: { op: string; row: number; column: number; value: string; cells: { row: number; column: number; value: string }[] }) => {
      if (index === undefined) {
        // A whole file, as the core plans it: enough for these tests.
        const rows = parse(text).rows;
        if (edit.op === "delete_row") rows.splice(edit.row, 1);
        else if (edit.op === "insert_row") rows.splice(edit.row, 0, [""]);
        else for (const { row, column, value } of edit.cells) {
          while (rows.length <= row) rows.push([]);
          while (rows[row].length <= column) rows[row].push("");
          rows[row][column] = value;
        }
        return { startByte: 0, endByte: text.length, replacement: rows.map((line) => line.join(",")).join("\n") + "\n" };
      }
      const fence = (await fencesOf(text))[index];
      return plan(inside(fence.text), text.indexOf(fence.text) + fence.text.indexOf("\n") + 1, edit.row, edit.column, edit.value);
    },
    editNote: async ({ revision, patches: [patch] }: { revision: string; patches: { startByte: number; endByte: number; replacement: string }[] }) => {
      const change = file.before;
      file.before = null;
      change?.();
      if (file.refuse) { const error = file.refuse; file.refuse = null; throw error; }
      if (revision !== `r${file.version}`) throw { kind: "conflict", current_revision: `r${file.version}` };
      file.source = file.source.slice(0, patch.startByte) + patch.replacement + file.source.slice(patch.endByte);
      file.version += 1;
      file.writes += 1;
      return snapshot();
    },
  };
  const elsewhere = (from: string, to: string) => {
    assert.ok(file.source.includes(from), from);
    file.source = file.source.replace(from, () => to);
    file.version += 1;
  };
  return { file, host: host as unknown as ConstructorParameters<typeof CellWriter>[0], snapshot, elsewhere };
}
function table(source: string, blockIndex?: number) {
  const { file, host, snapshot, elsewhere } = vault(source);
  const seen = { rows: [] as string[][], unsaved: [] as Unsaved[], place: null as CellPlace | null, written: [] as boolean[] };
  const writer = new CellWriter(host, { note: snapshot(), blockIndex }, {
    show: (change) => { seen.rows = change(seen.rows); },
    saved: (place, written) => { seen.place = place; seen.written.push(written); },
    unsaved: (all) => { seen.unsaved = all; },
  });
  return { file, elsewhere, seen, writer, load: (rows: string[][]) => { seen.rows = rows; } };
}
const CSV = "part,count\nseal,2\nbolt,4\n";
const ROWS = [["part", "count"], ["seal", "2"], ["bolt", "4"]];

test("Undo takes a cell back only while the file still holds what was typed", async () => {
  const { file, elsewhere, seen, writer, load } = table(CSV);
  load(ROWS);
  await writer.write({ row: 1, column: 1 }, "2", "6");
  assert.equal(file.source, "part,count\nseal,6\nbolt,4\n");
  // The table on the page does not know this change yet.
  elsewhere("seal,6", "seal,9");
  const now = file.source;
  await writer.undo();
  assert.equal(file.source, now, "the change from elsewhere stays");
  assert.ok(seen.unsaved[0].undo && seen.unsaved[0].error instanceof CellConflict);
  assert.deepEqual(seen.rows[1], ["seal", "9"], "and shows");
  assert.equal(writer.canUndo(), false);
});

test("Undo is refused when a row put above leaves the same value in that place", async () => {
  const { file, elsewhere, writer, load } = table("part,done\nseal,no\nbolt,yes\n");
  load([["part", "done"], ["seal", "no"], ["bolt", "yes"]]);
  await writer.write({ row: 1, column: 1 }, "no", "yes");
  elsewhere("seal,yes", "hose,yes\nseal,yes");
  const now = file.source;
  await writer.undo();
  assert.equal(file.source, now);
});

test("Undo goes back over several cells, and over a change in another cell", async () => {
  const { file, elsewhere, writer, load } = table(CSV);
  load(ROWS);
  void writer.write({ row: 1, column: 0 }, "seal", "ring");
  await writer.write({ row: 1, column: 1 }, "2", "6");
  elsewhere("bolt,4", "bolt,5");
  await writer.undo();
  await writer.undo();
  assert.equal(file.source, "part,count\nseal,2\nbolt,5\n");
});

const NOTE = "# A\n\n```csv\npart,count\nseal,2\n```\n\nEnd.\n";
test("after a conflict the CSV block is found by its content, not by its number", async () => {
  const { file, host, snapshot } = vault(NOTE);
  const note = snapshot();
  file.before = () => { file.source = `\`\`\`csv\npart,count\nhose,2\n\`\`\`\n\n${file.source}`; file.version += 1; };
  const saved = await writeCell(host, { note, blockIndex: 0 }, { row: 1, column: 1 }, "2", "6");
  assert.equal(saved.blockIndex, 1);
  assert.equal(file.source, `\`\`\`csv\npart,count\nhose,2\n\`\`\`\n\n${NOTE.replace("seal,2", "seal,6")}`);
});

test("when the block or the cell is not surely the same, nothing is written", async () => {
  const two = NOTE + "\n```csv\npart,count\nseal,2\n```\n";
  const cases: [string, number, (source: string) => string][] = [
    ["the cell changed", 0, (source) => source.replace("seal,2", "seal,3")],
    ["the block is gone and another stands there", 0, (source) => source.replace("part,count\nseal,2", "name,count\nVera,2")],
    ["the block is gone", 0, (source) => source.replace(/```csv[\s\S]*```\n/, "")],
    ["a row was put above", 0, (source) => source.replace("seal,2", "hose,2\nseal,2")],
    ["one of two alike is gone", 1, (source) => source.replace(/```csv[\s\S]*?```\n/, "")],
  ];
  for (const [what, index, change] of cases) {
    const { file, host, snapshot } = vault(what.includes("alike") ? two : NOTE);
    const note = snapshot();
    file.before = () => { file.source = change(file.source); file.version += 1; };
    await assert.rejects(writeCell(host, { note, blockIndex: index }, { row: 1, column: 1 }, "2", "6"), CellConflict, what);
    assert.equal(file.writes, 0, what);
  }
  const { host, snapshot } = vault(CSV);
  await assert.rejects(writeCell(host, { note: snapshot() }, { row: 1, column: 1 }, "7", "6"), CellConflict, "the user saw another value");
});

test("a change in another row or block does not stop a write, and stays", async () => {
  const { file, host, snapshot } = vault(CSV);
  file.before = () => { file.source = file.source.replace("bolt,4", "bolt,5\nhose,1"); file.version += 1; };
  const saved = await writeCell(host, { note: snapshot() }, { row: 1, column: 1 }, "2", "6");
  assert.equal(file.source, "part,count\nseal,6\nbolt,5\nhose,1\n");
  assert.equal(saved.previous, "part,count\nseal,2\nbolt,5\nhose,1\n", "a whole-text undo keeps the other change");
});

test("a failed write shows the stored value again, and is not hidden by a later one", async () => {
  const { file, seen, writer, load } = table(CSV);
  load(ROWS);
  file.refuse = { kind: "failed", code: "storage_full", message: "full" };
  void writer.write({ row: 1, column: 1 }, "2", "6");
  await writer.write({ row: 2, column: 1 }, "4", "8");
  assert.equal(file.source, "part,count\nseal,2\nbolt,8\n");
  assert.deepEqual(seen.rows, [["part", "count"], ["seal", "2"], ["bolt", "8"]]);
  assert.deepEqual(seen.unsaved.map(({ at, value }) => [at, value]), [[{ row: 1, column: 1 }, "6"]], "still said");
  await writer.write({ row: 1, column: 1 }, "2", "6");
  assert.deepEqual(seen.unsaved, [], "until that cell is saved");
});

test("two writes of one cell that both fail go back to the file, not to the first of them", async () => {
  const { file, seen, writer, load } = table(CSV);
  load(ROWS);
  const at = { row: 1, column: 1 };
  file.refuse = { kind: "failed", code: "storage_full", message: "full" };
  const first = writer.write(at, "2", "6");
  file.before = null;
  const second = writer.write(at, "6", "7");
  void first.then(() => { file.refuse = { kind: "failed", code: "storage_full", message: "full" }; });
  await second;
  assert.deepEqual(seen.rows[1], ["seal", "2"]);
  assert.equal(file.source, CSV);
  await writer.write(at, "2", "7");
  assert.equal(file.source, "part,count\nseal,7\nbolt,4\n");
});

test("a second write of a cell still goes through when the first one failed", async () => {
  const { file, writer, seen, load } = table(CSV);
  load(ROWS);
  file.refuse = { kind: "failed", code: "storage_full", message: "full" };
  void writer.write({ row: 1, column: 1 }, "2", "6");
  await writer.write({ row: 1, column: 1 }, "6", "7");
  assert.equal(file.source, "part,count\nseal,7\nbolt,4\n");
  assert.deepEqual(seen.unsaved, []);
});

test("of two blocks alike, one gone and another put below, neither is written", async () => {
  const block = "```csv\npart,count\nseal,2\n```\n";
  const { file, host, snapshot } = vault(`${block}\nText.\n\n${block}`);
  const note = snapshot();
  file.before = () => { file.source = `Text.\n\n${block}\nMore.\n\n${block}`; file.version += 1; };
  await assert.rejects(writeCell(host, { note, blockIndex: 1 }, { row: 1, column: 1 }, "2", "6"), CellConflict);
  assert.equal(file.writes, 0);
});

test("an older version of the note that comes late does not take the table back", async () => {
  const { file, elsewhere, seen, writer, load } = table(CSV);
  load(ROWS);
  const first = { path: "Sheets.md", source: CSV, revision: "r1" };
  elsewhere("bolt,4", "bolt,5");
  writer.adopt({ note: { path: "Sheets.md", source: file.source, revision: "r2" } });
  writer.adopt({ note: first });
  await writer.write({ row: 1, column: 1 }, "2", "6");
  writer.adopt({ note: first });
  await writer.undo();
  assert.equal(file.source, "part,count\nseal,2\nbolt,5\n");
  assert.deepEqual(seen.unsaved, []);
});

test("only a write that went through counts as saved", async () => {
  const { elsewhere, seen, writer, load } = table(CSV);
  load(ROWS);
  elsewhere("seal,2", "seal,9");
  await writer.cells([{ at: { row: 1, column: 1 }, value: "6" }], ROWS);
  assert.equal(seen.unsaved.length, 1);
  assert.deepEqual(seen.written, [false], "the latest version is shown, but nothing was saved");
  await writer.cells([{ at: { row: 2, column: 1 }, value: "5" }], seen.rows);
  assert.deepEqual(seen.written, [false, true]);
});

test("a cell still being saved is checked against the version it was typed over", async () => {
  const { file, elsewhere, seen, writer, load } = table(CSV);
  load(ROWS);
  // A row put above: the same place now holds another cell with the same words.
  elsewhere("seal,2", "gasket,2\nseal,2");
  const saving = writer.write({ row: 1, column: 1 }, "2", "6");
  writer.adopt({ note: { path: "Sheets.md", source: file.source, revision: "r2" } });
  await saving;
  await writer.settled();
  assert.ok(file.source.includes("gasket,2"), file.source);
  assert.ok(file.source.includes("seal,6") || seen.unsaved.length === 1, file.source);
});

test("the next cell, opened before the first write met a change, does not land in a row put between", async () => {
  const { file, elsewhere, seen, writer, load } = table("part,count\nseal,2\nbolt,2\n");
  load([["part", "count"], ["seal", "2"], ["bolt", "2"]]);
  const [first, second] = [writer.mark(), writer.mark()];
  file.before = () => elsewhere("seal,2\n", "seal,2\nhose,2\n");
  void writer.write({ row: 1, column: 1 }, "2", "6", first);
  await writer.write({ row: 2, column: 1 }, "2", "7", second);
  assert.equal(file.source, "part,count\nseal,6\nhose,2\nbolt,2\n");
  assert.deepEqual(seen.unsaved.map(({ value }) => value), ["7"]);
});

test("cells typed one after another are all saved, also in rows alike", async () => {
  const { file, seen, writer, load } = table("part,count\nseal,2\nseal,2\nseal,2\n");
  load([["part", "count"], ["seal", "2"], ["seal", "2"], ["seal", "2"]]);
  const marks = [writer.mark(), writer.mark(), writer.mark()];
  await Promise.all(marks.map((mark, i) => writer.write({ row: i + 1, column: 1 }, "2", `${i + 5}`, mark)));
  assert.equal(file.source, "part,count\nseal,5\nseal,6\nseal,7\n");
  assert.deepEqual(seen.unsaved, []);
});

test("which block and which cell are the same", async () => {
  const block = (row: string) => `\`\`\`csv\na,b\n${row}\n\`\`\`\n`;
  const blocks = async (text: string) => (await fencesOf(text)).map((fence) => fence.text);
  assert.equal(sameBlock(await blocks(block("1,2") + block("3,4")), 1, await blocks(block("3,4"))), 0);
  assert.equal(sameBlock(await blocks(block("1,2") + block("1,2")), 1, await blocks(block("1,2"))), undefined);
  assert.equal(sameBlock(await blocks(block("1,2") + block("1,2")), 1, await blocks(block("9,2") + block("1,2"))), undefined, "one of two alike may have gone");
  assert.equal(sameBlock(await blocks(block("1,2")), 0, await blocks(block("5,2"))), 0, "only the block itself changed");
  assert.equal(sameBlock(await blocks(block("1,2") + block("3,4")), 0, await blocks(block("5,2") + block("3,5"))), undefined);
  const at = { row: 1, column: 1 };
  assert.equal(sameCell([["a", "b"], ["1", "2"]], [["a", "b"], ["9", "2"]], at), true, "only its own row changed");
  assert.equal(sameCell([["a", "b"], ["1", "2"]], [["b", "a"], ["1", "2"]], at), false, "the columns changed places");
  assert.equal(sameCell([["a", "b"], ["1", "2"], ["1", "2"]], [["a", "b"], ["1", "2"]], at), false, "two alike rows, one gone");
  const alike = [["a", "b"], ["1", "2"], ["1", "2"], ["3", "4"]];
  assert.equal(sameCell(alike, [["a", "b"], ["1", "2"], ["1", "2"], ["3", "5"]], at), false, "one of two alike may have gone and another come");
  assert.equal(sameCell(alike, alike, at), true, "nothing changed");
});

test("a block of cells is one write, and Undo and Redo take all of it", async () => {
  const { file, seen, writer, load } = table(CSV);
  load(ROWS);
  await writer.cells([{ at: { row: 1, column: 1 }, value: "7" }, { at: { row: 2, column: 1 }, value: "8" }], ROWS);
  assert.equal(file.source, "part,count\nseal,7\nbolt,8\n");
  assert.equal(file.writes, 1);
  await writer.undo();
  assert.equal(file.source, CSV);
  assert.deepEqual(seen.rows, ROWS);
  await writer.redo();
  assert.equal(file.source, "part,count\nseal,7\nbolt,8\n");
  assert.equal(writer.canRedo(), false);
});

test("a block of cells is not written when one of them changed elsewhere", async () => {
  const { file, elsewhere, seen, writer, load } = table(CSV);
  load(ROWS);
  elsewhere("bolt,4", "bolt,5");
  const now = file.source;
  await writer.cells([{ at: { row: 1, column: 1 }, value: "7" }, { at: { row: 2, column: 1 }, value: "8" }], ROWS);
  assert.equal(file.source, now);
  assert.equal(seen.unsaved[0].count, 2);
});

test("cells chosen before the rows moved are not written into other rows", async () => {
  const { file, elsewhere, writer, load } = table(CSV);
  load(ROWS);
  const mark = writer.mark();
  elsewhere("seal,2\n", "new,1\nseal,2\n");
  await writer.write({ row: 0, column: 0 }, "part", "Part", mark);
  const now = file.source;
  await writer.cells([{ at: { row: 1, column: 1 }, value: "7" }, { at: { row: 2, column: 1 }, value: "8" }], ROWS, mark);
  assert.equal(file.source, now);
});

test("Undo of a cell below the table takes the rows it added away again", async () => {
  const { file, writer, load } = table(CSV);
  load(ROWS);
  await writer.write({ row: 5, column: 0 }, "", "sum");
  assert.notEqual(file.source, CSV);
  await writer.undo();
  assert.equal(file.source, CSV, "every byte as before");
});

test("a deleted row comes back, and is not deleted when the table on screen is an older one", async () => {
  const { file, elsewhere, seen, writer, load } = table(CSV);
  load(ROWS);
  await writer.structure({ op: "delete_row", row: 1 }, ROWS);
  assert.equal(file.source, "part,count\nbolt,4\n");
  await writer.undo();
  assert.equal(file.source, CSV);
  elsewhere("seal,2\n", "new,1\nseal,2\n");
  const now = file.source;
  await writer.structure({ op: "delete_row", row: 1 }, ROWS);
  assert.equal(file.source, now, "row 2 is another one now");
  assert.equal(seen.unsaved[0].structure, true);
});
