// What a base got wrong in everyday use: empty cells lost on their way through
// the clipboard, an Undo of one step, a base written in a note taken for a
// file name, and a rename that has to say what it could not write.
import assert from "node:assert/strict";
import { test } from "node:test";
import { baseBlocks, namedBase } from "../src/base-block.ts";
import { applyRename, listedNotes } from "../src/base-rename.ts";
import { actsOf, addAct, dropDrafts, MOST_ACTS } from "../src/base-undo.ts";
import { noticeSentences } from "../src/bulk-model.ts";
import { parseTsv, pasteCells, toTsv } from "../src/grid-parity.ts";
import type { BulkPlan, NoteHost } from "../src/host.ts";
import { t } from "../src/i18n.ts";

test("a copied column keeps every empty row, also through a spreadsheet", () => {
  for (const column of [["a", "", "b"], ["", "a", ""], ["a", "", ""], ["", "", ""], ["", "a"], [""]]) {
    const rows = column.map((value) => [value]);
    assert.deepEqual(parseTsv(toTsv(rows)), rows, JSON.stringify(column));
  }
  // Excel and LibreOffice end every row, the last one too, and an empty cell is an empty line.
  assert.deepEqual(parseTsv("a\r\n\r\nb\r\n"), [["a"], [""], ["b"]]);
  assert.deepEqual(parseTsv("a\n\nb\n\n"), [["a"], [""], ["b"], [""]]);
  assert.deepEqual(parseTsv("a\r\nb\r\n"), [["a"], ["b"]], "the end of the last row is no row");
  assert.deepEqual(parseTsv(""), []);
});

test("in a base an empty cell takes the place of what was there; a note's table keeps it", () => {
  const block = [["a"], [""], ["b"]];
  assert.deepEqual(pasteCells({ rows: 5, columns: 2 }, { row: 1, column: 1 }, block, true).map((at) => at.row), [1, 2, 3]);
  assert.deepEqual(pasteCells({ rows: 5, columns: 2 }, { row: 1, column: 1 }, block).map((at) => at.row), [1, 3]);
});

test("a base keeps at least a hundred steps, each vault and base its own", async () => {
  const [host, other] = [{}, {}];
  const acts = actsOf(host, "A.base");
  const done: number[] = [];
  for (let step = 0; step < MOST_ACTS + 20; step += 1) addAct(acts, { revert: async () => { done.push(step); } });
  assert.ok(MOST_ACTS >= 100);
  assert.equal(actsOf(host, "A.base").length, MOST_ACTS);
  assert.equal(actsOf(host, "B.base").length, 0);
  assert.equal(actsOf(other, "A.base").length, 0);
  while (acts.length) await acts.pop()!.revert!();
  assert.equal(done[0], MOST_ACTS + 19, "the last one first");
  assert.equal(done.at(-1), 20, "the oldest are dropped");
  addAct(acts, { undo: [] });
  assert.equal(acts.length, 0, "nothing to take back is no step");
  addAct(acts, { undo: Array.from({ length: 40 }, (_, at) => ({ path: `${at}.md`, revision: "r", patch: { startByte: 0, endByte: 0, replacement: "" } })) });
  assert.equal(acts.length, 1, "many cells are one step");
  addAct(acts, { draft: true, revert: async () => {} });
  dropDrafts(acts);
  assert.equal(acts.length, 1);
});

test("a block with a base in it is not the name of a file", () => {
  for (const code of ["filters:\n  and:\n    - file.inFolder(\"X\")", "views:\n  - type: table", "formulas: {a: '1'}", "filters: file.name != \"\"", "# all\nviews: []"]) {
    assert.equal(namedBase(code), null, code);
  }
  assert.equal(namedBase("Projects/Projects.base\n"), "Projects/Projects.base");
  assert.equal(namedBase("Notes: all.base"), "Notes: all.base");
  assert.equal(namedBase("  "), "");
  const note = "# A\n\n```base\nviews: []\n```\n\n````md\n```base\nnot this\n```\n````\n\n~~~base\nX.base\n~~~\n";
  assert.deepEqual(baseBlocks(note), ["views: []", "X.base"]);
});

const plan = (id: string, files: [string, string][], notices: BulkPlan["notices"] = []): BulkPlan => ({
  id, files: files.map(([path, expected_revision]) => ({ path, expected_revision })), objects: files.map(([path]) => path), links: 0, notices, differences: [],
} as unknown as BulkPlan);

test("a note changed after the rename was agreed to is skipped and named, never written over", async () => {
  const agreed = plan("1", [["A.md", "a1"], ["B.md", "b1"]]);
  const asked: unknown[] = [];
  const host = {
    previewBulkChange: async (change: { only: { skip?: string[] } }) => {
      asked.push(change.only.skip);
      return change.only.skip ? plan("3", [["A.md", "a1"]], [{ code: "changed_meanwhile", path: "B.md" }] as BulkPlan["notices"]) : plan("2", [["A.md", "a1"], ["B.md", "b2"]]);
    },
    applyBulkChange: async (_: unknown, id: string) => { if (id !== "3") throw { code: "conflict" }; return { id: "done" }; },
  } as unknown as NoteHost;
  const done = await applyRename(host, { action: "rename_property", key: "a", to: "b", only: { base: "X.base", notes: ["A.md", "B.md"] } }, agreed);
  assert.equal(done.id, "done");
  assert.deepEqual(done.plan.objects, ["A.md"]);
  assert.deepEqual(asked, [undefined, ["B.md"]]);
  assert.match(noticeSentences(done.plan, "a", t).join(" "), /Skipped.*B/);
});

test("the notes a rename reaches are those of every view, past its limit", async () => {
  const seen: unknown[] = [];
  const host = {
    readText: async () => "limit",
    planBaseViewEdit: async (source: string) => source === "limit" ? [{ startByte: 0, endByte: 5, replacement: "all" }] : [],
    askBase: async (_: unknown, ask: { view: number }, options: { source: string }) => {
      seen.push(options.source);
      return { id: `${ask.view}`, views: [{}, {}], total: 2, notes: 2, shown: 2, rows: [], groups: [] };
    },
    basePage: async (id: string) => ({ paths: id === "0" ? ["A.md", "B.md"] : ["B.md", "C.md"] }),
  } as unknown as NoteHost;
  const found = await listedNotes(host, "X.base");
  assert.deepEqual(found.notes, ["A.md", "B.md", "C.md"]);
  assert.equal(found.cut, false);
  assert.ok(seen.every((source) => source !== "limit"));
});
