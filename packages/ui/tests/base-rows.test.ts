import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, BLOCK, BaseRows, Gone, pathsNow, sameQuestion, stillThere, type Question } from "../src/base-rows.ts";
import type { BasePage, BasePageAsk, BaseResult, BaseRow } from "../src/host.ts";

const row = (at: number): BaseRow => ({ path: `Note ${at}.md`, cells: [], formulas: {} }) as unknown as BaseRow;
const some = (from: number, count: number, all: number) => Array.from({ length: Math.max(0, Math.min(count, all - from)) }, (_, at) => row(from + at));
const settled = async () => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve(); };

/** A core with one group of `all` rows, which writes down what it is asked. */
function core(all: number, given = 100) {
  const asks: BasePageAsk[] = [];
  const host = {
    gone: false,
    async basePage(_id: string, ask: BasePageAsk): Promise<BasePage | null> {
      asks.push(ask);
      if (host.gone) return null;
      return {
        windows: ask.windows?.map(({ group, from, count }) => ({ group, from, rows: some(from, count, all) })),
        rows: ask.rows && [{ key: null, rows: some(ask.rows.from, ask.rows.count, all) }],
        paths: ask.paths && some(ask.paths.from, ask.paths.count, all).map(({ path }) => path),
      } as BasePage;
    },
  };
  const result = { id: "1", shown: all, groups: [{ key: null, count: all, rows: some(0, given, all) }], windows: [] } as unknown as BaseResult;
  return { host, asks, result };
}

test("the window asks only for the rows on the screen, and once", async () => {
  const { host, asks, result } = core(1_000_000);
  let changes = 0;
  const rows = new BaseRows(host, result, () => { changes += 1; });
  assert.equal(rows.count(0), 1_000_000);
  assert.equal(rows.row(0, 99)?.path, "Note 99.md");
  rows.need(0, 0, 80);
  await settled();
  assert.equal(asks.length, 0, "these came with the answer");
  rows.need(0, 500_020, 500_060);
  await settled();
  assert.deepEqual(asks, [{ windows: [{ group: 0, from: 500_000, count: BLOCK }] }]);
  assert.equal(rows.row(0, 500_042)?.path, "Note 500042.md");
  assert.equal(changes, 1);
  rows.need(0, 500_010, 500_090);
  await settled();
  assert.equal(asks.length, 1);
});

test("rows far from the screen are let go", async () => {
  const { host, result } = core(1_000_000);
  const rows = new BaseRows(host, result);
  for (let at = 1; at < 200; at += 1) { rows.need(0, at * BLOCK, at * BLOCK + 40); await settled(); }
  const held = [...rows.here()].length;
  assert.ok(held < 80 * BLOCK, `${held} rows are held`);
  assert.equal(rows.row(0, 120), undefined);
  assert.equal(rows.row(0, 30)?.path, "Note 30.md", "the first ones stay");
});

test("a bulk change gets the path of every row, not only of those here", async () => {
  const { host, result } = core(120_345);
  const paths = await new BaseRows(host, result).paths();
  assert.equal(paths.length, 120_345);
  assert.equal(paths.at(-1), "Note 120344.md");
  assert.equal(new Set(paths).size, paths.length);
});

test("all rows can be gone through a page at a time, or up to a number", async () => {
  const { host, result } = core(4_321);
  let count = 0;
  for await (const parts of new BaseRows(host, result).pages()) for (const { rows } of parts) count += rows.length;
  assert.equal(count, 4_321);
  count = 0;
  for await (const parts of new BaseRows(host, result).pages(2_500)) for (const { rows } of parts) count += rows.length;
  assert.equal(count, 2_500);
});

test("cells of rows that are not here are loaded for a copy", async () => {
  const { host, result } = core(9_000);
  const rows = new BaseRows(host, result);
  await rows.load([{ list: 0, from: 90, to: 5_000 }]);
  assert.equal(rows.row(0, 4_999)?.path, "Note 4999.md");
});

test("an answer that is not kept any more is never taken for an empty one", async () => {
  const { host, result } = core(9_000);
  let lost: unknown = null;
  const rows = new BaseRows(host, result, () => {}, (problem) => { lost = problem; });
  host.gone = true;
  await assert.rejects(rows.paths(), Gone);
  rows.need(0, 4_000, 4_040);
  await settled();
  assert.ok(lost instanceof Gone);
});

test("a view that was left says nothing any more", async () => {
  const { host, result } = core(9_000);
  let said = 0;
  const rows = new BaseRows(host, result, () => { said += 1; }, () => { said += 1; });
  rows.need(0, 4_000, 4_040);
  rows.end();
  await settled();
  assert.equal(said, 0);
});

test("the rows on the screen are not the answer to a search typed after them", () => {
  const shown = { opened: "All.base", view: 0, search: "" };
  assert.equal(answers(shown, "All.base", 0, ""), true);
  assert.equal(answers(shown, "All.base", 0, "tax"), false, "a search is typed");
  assert.equal(answers({ ...shown, search: "tax" }, "All.base", 0, "taxes"), false, "another one is");
  assert.equal(answers({ ...shown, search: "tax" }, "All.base", 0, ""), false, "it is cleared");
  assert.equal(answers(shown, "All.base", 1, ""), false, "another view");
  assert.equal(answers(shown, "Other.base", 0, ""), false, "another base");
  assert.equal(answers(null, null, 0, ""), false, "nothing is here yet");
});

const asked: Question = { opened: "All.base", view: 0, at: 0, search: "", source: null, refresh: 0, version: 0 };
const newer: [string, Partial<Question>][] = [["another base", { opened: "Other.base" }], ["another view", { view: 1, at: 1 }], ["a search", { search: "tax" }], ["a filter", { source: "filters: x" }], ["another note around it", { thisPath: "A.md" }]];
const files: [string, Partial<Question>][] = [["files changed elsewhere", { refresh: 1 }], ["files changed here, or the base's own file", { version: 1 }]];

test("rows are used again only for the very question they answer", () => {
  assert.equal(sameQuestion(asked, { ...asked }), true);
  for (const [what, change] of [...newer, ...files]) assert.equal(sameQuestion(asked, { ...asked, ...change }), false, what);
});

test("paths that arrive after the user asked for something else are nobody's", async () => {
  for (const [what, change] of newer) {
    let question = asked;
    let asks = 0;
    const paths = await pathsNow(() => ({ question, withRows: async () => { asks += 1; question = { ...question, ...change }; return ["Old.md"]; } }));
    assert.deepEqual([paths, asks], [null, 1], what);
  }
});

test("when only files changed meanwhile the paths are asked for again", async () => {
  for (const [what, change] of files) {
    let question = asked;
    const given = [["Old.md"], ["New.md"]];
    const paths = await pathsNow(() => ({ question, withRows: async () => { if (given.length === 2) question = { ...question, ...change }; return given.shift()!; } }));
    assert.deepEqual([paths, given.length], [["New.md"], 0], what);
  }
});

test("the paths wait for a filter that is being changed, and are nobody's when another view was opened by then", async () => {
  for (const [change, expected, asks] of [[{ source: "filters: x" }, ["New.md"], 1], [{ opened: "Other.base" }, null, 0], [{ search: "tax" }, null, 0]] as const) {
    let question = asked;
    let count = 0;
    const changing = Promise.resolve().then(() => { question = { ...question, ...change }; });
    const paths = await pathsNow(() => ({ question, withRows: async () => { count += 1; return [question === asked ? "Old.md" : "New.md"]; } }),
      () => changing);
    assert.deepEqual([paths, count], [expected, asks]);
  }
});

test("a change or an undo of the view that begins while the paths are waited for is waited for too", async () => {
  // While the first change is being made, and while the notes are asked for.
  for (const during of ["change", "ask"]) {
    let question = asked;
    let asks = 0;
    let changing: Promise<unknown> = Promise.resolve();
    const second = () => { changing = settled().then(() => { question = { ...question, source: "filters: new", version: 1 }; }); };
    if (during === "change") changing = Promise.resolve().then(second);
    const paths = await pathsNow(() => ({ question, withRows: async () => {
      asks += 1;
      const given = question.source ? ["New.md"] : ["Old.md"];
      if (during === "ask" && asks === 1) { second(); await changing; }
      return given;
    } }), () => changing);
    assert.deepEqual([paths, asks], [["New.md"], during === "ask" ? 2 : 1], during);
  }
});

test("notes that keep changing are given up with a message", async () => {
  let question = asked;
  let asks = 0;
  await assert.rejects(pathsNow(() => ({ question, withRows: async () => {
    asks += 1;
    if (asks > 1000) return Promise.reject(new Error("for ever"));
    question = { ...question, refresh: question.refresh + 1 };
    return ["Old.md"];
  } })), /keep changing\. Try again/);
  assert.ok(asks < 20, `${asks}`);
});

test("after files changed only the notes the view still has stay selected", () => {
  assert.deepEqual([...stillThere(new Set(["A.md", "B.md", "C.md"]), ["C.md", "D.md", "A.md"])], ["A.md", "C.md"]);
});
