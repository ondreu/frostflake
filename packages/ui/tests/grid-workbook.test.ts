import assert from "node:assert/strict";
import test from "node:test";
import { appendWorkbookSheets, findWorkbookSheet, followWorkbookSheet, nameImportedSheets, workbookSheetIdentity, workbookSheets } from "../src/grid-workbook.ts";
import { applyPatch, utf8Length, type Unit, type UnitKind } from "../src/units.ts";

test("workbook sheets follow note order, with duplicate nearest headings numbered", () => {
  const fixtures: [UnitKind, string][] = [
    ["heading", "# Costs\n"],
    ["table", "| Item | Amount |\n"],
    ["fence", "```csv\n1,2\n```\n"],
    ["heading", "# Report\n"],
    ["fence", "```tsv\n1\t2\n```\n"],
    ["fence", "```csv\n3,4\n```\n"],
  ];
  let source = "";
  const units: Unit[] = fixtures.map(([kind, text]) => {
    const start = utf8Length(source);
    source += text;
    const end = utf8Length(source);
    return {
      kind, start, end, content_start: start, content_end: end, hash: text, level: 0, ordered: false, task: null,
      cells: [], aligns: [], inline: kind === "heading" ? [{ t: "text", start, end, text: text.slice(2).trim() }] : [],
    };
  });
  const sheets = workbookSheets(source, units, (index) => `Table ${index}`);
  assert.deepEqual(sheets.map(({ name, csvIndex }) => [name, csvIndex]), [
    ["Table 1", undefined], ["Table 2", 0], ["Table 3", 1], ["Table 4", 2],
  ]);
});

test("appending imported sheets preserves every original byte and uses a safe fence", () => {
  const source = "\uFEFF# Café\r\n\r\nKeep this.";
  const patch = appendWorkbookSheets(source, [{ name: "Open #1", rows: [["```"], ["a,b"], [""]] }]);
  assert.equal(patch.startByte, utf8Length(source));
  assert.equal(patch.startByte, patch.endByte);
  assert.equal(applyPatch(source, 0, patch), source + "\r\n\r\n## Open \\#1\r\n\r\n````csv\r\n```\r\n\"a,b\"\r\n\"\"\r\n````\r\n");
});

test("workbook sheet identity follows a move and rejects replacements and indistinguishable duplicates", () => {
  const sheet = (start: number, hash: string): ReturnType<typeof workbookSheets>[number] => ({
    name: "Table", unit: {
      kind: "table", start, end: start + 10, hash, content_start: start, content_end: start + 10,
      level: 0, ordered: false, task: null, cells: [], aligns: [], inline: [],
    },
  });
  const target = sheet(10, "target");
  const identity = workbookSheetIdentity("original", [target], 0);
  assert.equal(findWorkbookSheet("inserted", [sheet(10, "new"), sheet(30, "target")], identity), 1);
  assert.equal(findWorkbookSheet("replaced", [sheet(10, "replacement")], identity), -1);
  assert.equal(findWorkbookSheet("duplicated", [target, sheet(30, "target")], identity), -1);
  const duplicates = [target, sheet(30, "target")];
  const duplicate = workbookSheetIdentity("duplicated", duplicates, 1);
  assert.equal(findWorkbookSheet("duplicated", duplicates, duplicate), 1);
  assert.equal(findWorkbookSheet("one duplicate removed", [target], duplicate), -1);
});

test("XLSX imports give colliding sheets new names and keep internal references", () => {
  const imported = nameImportedSheets([
    { name: "Costs", rows: [["Item", "Amount"], ["Apple", "4"]] },
    { name: "Totals", rows: [["Amount"], [`=SUM('Costs'!B2:B2)&"Costs!B2"`]] },
  ], ["Costs", "Totals"], true);
  assert.deepEqual(imported.map((sheet) => sheet.name), ["Costs (2)", "Totals (2)"]);
  assert.equal(imported[1].rows[1][0], `=SUM('Costs (2)'!B2:B2)&"Costs!B2"`);
});

test("a sheet changed elsewhere is followed only while every other sheet stands where it stood", () => {
  const sheet = (start: number, hash: string, kind = "table") => ({ name: "", unit: { kind, start, end: start + 5, hash } }) as unknown as Parameters<typeof followWorkbookSheet>[0][number];
  const before = [sheet(0, "a"), sheet(10, "b"), sheet(20, "c")];
  assert.equal(followWorkbookSheet(before, [sheet(0, "a"), sheet(10, "changed"), sheet(25, "c")], 1), 1);
  assert.equal(followWorkbookSheet(before, [sheet(0, "a"), sheet(10, "changed"), sheet(25, "other")], 1), -1);
  assert.equal(followWorkbookSheet(before, [sheet(0, "a"), sheet(10, "c")], 1), -1);
  assert.equal(followWorkbookSheet(before, [sheet(0, "a"), sheet(10, "changed", "fence"), sheet(25, "c")], 1), -1);
});
