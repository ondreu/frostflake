import assert from "node:assert/strict";
import test from "node:test";
import { gapCosts, mergeAtoms, planPages, type Atom, type Cut } from "../src/pdf-pages.ts";
import { asksForPage, geometry, NO_BREAKS, pdfName, readBreaks, readOptions } from "../src/pdf-options.ts";

/** Blocks of these heights with 10 between them; each may give costs for cuts at every 20. */
function column(blocks: { height: number; cost?: number; lines?: number[]; head?: number }[]) {
  const cuts: Cut[] = [];
  let y = 0, end = 0;
  blocks.forEach(({ height, lines, head }, block) => {
    cuts.push({ y: end, next: y, block, inside: false, cost: block ? blocks[block - 1].cost ?? 0 : 0 });
    lines?.forEach((cost, index) => cuts.push({ y: y + 20 * (index + 1), next: y + 20 * (index + 1), block, inside: true, cost, ...(head && { head: { top: y, bottom: y + head } }) }));
    end = y + height;
    y = end + 10;
  });
  cuts.push({ y: end, next: end, block: blocks.length, inside: false, cost: 0 });
  return cuts;
}
const ends = (cuts: Cut[], height: number, breaks: Cut[] = []) => planPages(cuts, height, new Set(breaks)).map(({ end, by }) => [end.y, by]);

test("pages end between blocks, and margins at the edge of a page are dropped", () => {
  assert.deepEqual(ends(column([{ height: 40 }, { height: 40 }, { height: 40 }]), 90), [[90, "full"], [140, "end"]]);
  assert.deepEqual(ends(column([{ height: 90 }]), 90), [[90, "end"]]);
});

test("a heading does not end a page, not even two of them", () => {
  const cuts = column([{ height: 40 }, { height: 10, cost: 4 }, { height: 10, cost: 4 }, { height: 60 }]);
  assert.deepEqual(ends(cuts, 100), [[40, "full"], [150, "end"]]);
});

test("a long table is cut between rows, and room is kept for the heading row on the next page", () => {
  const cuts = column([{ height: 200, lines: [4, 0, 0, 0, 0, 0, 0, 0, 1], head: 20 }]);
  // 180 would fit, but would leave the last row alone on its page.
  assert.deepEqual(ends(cuts, 100), [[100, "full"], [160, "full"], [200, "end"]]);
  const [, second] = planPages(cuts, 100, new Set());
  assert.ok(second.end.y - second.start.next + 20 <= 100.6);
});

test("something that cannot be cut goes on where the page ends, and always ends", () => {
  assert.deepEqual(ends(column([{ height: 250 }]), 100), [[100, "full"], [200, "full"], [250, "end"]]);
});

test("a chosen break ends the page there, also later than the page would have ended by itself", () => {
  const cuts = column([{ height: 30 }, { height: 60, lines: [1.5, 1.5] }, { height: 40 }]);
  assert.deepEqual(ends(cuts, 70)[0], [30, "full"]);
  assert.deepEqual(ends(cuts, 70, [cuts[2]])[0], [60, "break"]);
  assert.deepEqual(ends(cuts, 500, [cuts[1]]), [[30, "break"], [150, "end"]]);
});

test("a break at the very top or end makes no empty page", () => {
  const cuts = column([{ height: 30 }, { height: 30 }]);
  assert.equal(ends(cuts, 100, [cuts[0], cuts.at(-1)!]).length, 1);
});

test("lines side by side are one, and single lines are not left alone", () => {
  const p = {}, line = (top: number, owner: object = p, kind: Atom["kind"] = "line"): Atom => ({ top, bottom: top + 15, owner, kind });
  const lines = mergeAtoms([line(0), line(5, {}), line(20), line(40), line(60)]);
  assert.equal(lines.length, 4);
  assert.deepEqual(gapCosts(lines, .2), [1.5, .1, 1.5]);
  assert.deepEqual(gapCosts([line(0, {}, "heading"), line(20)], .2), [4]);
  const row = (top: number) => line(top, p, "row");
  assert.deepEqual(gapCosts([row(0), row(20), row(40), row(60)], 2), [1.2, 0, 1.2]);
});

test("choices that make no sense are left out, and paper follows the place", () => {
  assert.deepEqual(readOptions('{"paper":"a3","text":"large","numbers":false}', "cs-CZ"), { paper: "a4", margins: "normal", text: "large", title: "top", numbers: false });
  assert.equal(readOptions("nonsense", "en-US").paper, "letter");
  assert.deepEqual(readBreaks("{}"), NO_BREAKS);
  assert.deepEqual(readBreaks('{"added":[{"key":"a","offset":3,"nth":0},{"key":1}]}').added, [{ key: "a", offset: 3, nth: 0 }]);
  assert.ok(geometry({ paper: "a5", margins: "wide", text: "large" }).room.width > 300);
});

test("breaks other apps write into a note are known, and names are fit for a file", () => {
  assert.ok(asksForPage('<div style="page-break-after: always;"></div>\n'));
  assert.ok(asksForPage('<div style="break-before:page"></div>'));
  assert.ok(!asksForPage('<div style="page-break-after: always">Words</div>'));
  assert.equal(pdfName('Plan: "A/B"? '), "Plan A B.pdf");
  assert.equal(pdfName("..."), "Note.pdf");
});
