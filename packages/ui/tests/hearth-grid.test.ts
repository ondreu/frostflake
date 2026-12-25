import assert from "node:assert/strict";
import test from "node:test";
import { addCardGeometry, EMPTY_HEARTH, layoutWithPlaces, mayPutDown, movePhoneCard, phoneCards, placeCard, projectCards, stepCard, type Places } from "../src/hearth-grid.ts";
import type { HearthLayout } from "../src/hearth-types.ts";

function layoutWithCards(count: number) {
  let layout = EMPTY_HEARTH;
  for (let index = 0; index < count; index++) {
    const card = addCardGeometry(layout, { id: `c${index}`, title: `Card ${index}` });
    layout = { ...layout, cards: [...layout.cards, card] };
  }
  return layout;
}

test("four starters occupy a two-by-two grid at both desktop widths and order independently on phone", () => {
  const layout = layoutWithCards(4);
  assert.deepEqual([...projectCards(layout.cards, false).values()].map(({x,y}) => [x,y]), [[0,0],[6,0],[0,4],[6,4]]);
  assert.deepEqual([...projectCards(layout.cards, true).values()].map(({x,y}) => [x,y]), [[0,0],[4,0],[0,4],[4,4]]);
  const moved = movePhoneCard(layout, "c3", -1);
  assert.deepEqual(phoneCards(moved.cards).map(({id}) => id), ["c0", "c1", "c3", "c2"]);
  assert.deepEqual(moved.cards.map(({grid}) => grid), layout.cards.map(({grid}) => grid));
});

test("workspace projection keeps all concurrent cards without mutating saved rectangles", () => {
  const { cards } = layoutWithCards(2);
  const both = [{ ...cards[0] }, { ...cards[1], grid: cards[0].grid }];
  const saved = structuredClone(both);
  const projected = projectCards(both, true);
  assert.equal(projected.size, 2);
  assert.equal(projected.get("c1")?.y, 4);
  assert.deepEqual(both, saved);
});

const boxOf = (places: Places, id: string) => { const { x, y, w, h } = places.get(id)!; return [x, y, w, h]; };
const at = (places: Places, id: string, x: number, y: number) => ({ ...places.get(id)!, x, y });
function board(...rects: [number, number, number, number][]): HearthLayout {
  return { version: 1, cards: rects.map(([x, y, w, h], index) => ({ id: `c${index}`, title: `Card ${index}`, phoneOrder: index, grid: { wide: { x, y, w, h } } })) };
}

test("a card goes past its neighbour also on a full fixed dashboard: the two change places", () => {
  const layout = layoutWithCards(4), base = projectCards(layout.cards, false);
  for (const limit of [undefined, 8]) {
    const places = placeCard(base, "c0", false, at(base, "c0", 6, 0), false, limit);
    assert.deepEqual([boxOf(places, "c0"), boxOf(places, "c1")], [[6, 0, 6, 4], [0, 0, 6, 4]]);
    assert.deepEqual([boxOf(places, "c2"), boxOf(places, "c3")], [[0, 4, 6, 4], [6, 4, 6, 4]], "the others stay");
  }
  assert.deepEqual(boxOf(placeCard(base, "c3", false, at(base, "c3", 6, 8), false), "c3"), [6, 8, 6, 4], "free space below stays usable");
  assert.equal(placeCard(base, "c3", false, at(base, "c3", 6, 8), false, 8), base, "a fixed dashboard does not grow");
});

test("in a stack the cards between close up, and a wide card slides in between two rows", () => {
  const stack = projectCards(board([0, 0, 12, 4], [0, 4, 12, 4], [0, 8, 12, 4], [0, 12, 12, 4]).cards, false);
  const down = placeCard(stack, "c0", false, at(stack, "c0", 0, 8), false);
  assert.deepEqual(["c1", "c2", "c0", "c3"].map((id) => down.get(id)!.y), [0, 4, 8, 12]);
  const up = placeCard(stack, "c3", false, at(stack, "c3", 0, 0), false);
  assert.deepEqual(["c3", "c0", "c1", "c2"].map((id) => up.get(id)!.y), [0, 4, 8, 12]);
  const rows = projectCards(board([0, 0, 6, 4], [6, 0, 6, 4], [0, 4, 6, 4], [6, 4, 6, 4], [0, 8, 12, 3]).cards, false);
  const between = placeCard(rows, "c4", false, at(rows, "c4", 0, 3), false, 11);
  assert.deepEqual(["c0", "c1", "c4", "c2", "c3"].map((id) => between.get(id)!.y), [0, 0, 4, 7, 7]);
});

test("resizing moves the others aside, and keeps to the nearest size that fits", () => {
  const base = projectCards(layoutWithCards(4).cards, false);
  const taller = placeCard(base, "c0", false, { ...base.get("c0")!, h: 6 }, true);
  assert.deepEqual(["c0", "c1", "c2", "c3"].map((id) => boxOf(taller, id)), [[0, 0, 6, 6], [6, 0, 6, 4], [0, 6, 6, 4], [6, 4, 6, 4]]);
  assert.deepEqual(boxOf(placeCard(base, "c0", false, { ...base.get("c0")!, h: 9 }, true, 9), "c0"), [0, 0, 6, 5]);
  assert.deepEqual(boxOf(placeCard(base, "c0", false, { ...base.get("c0")!, w: 1, h: 1 }, true), "c0"), [0, 0, 3, 3]);
});

test("an arrow key goes to the next place that works and reports when there is none", () => {
  const base = projectCards(layoutWithCards(4).cards, false);
  const right = stepCard(base, "c0", false, base.get("c0")!, 1, 0, false, 8)!;
  assert.deepEqual([boxOf(right, "c0"), boxOf(right, "c1")], [[6, 0, 6, 4], [0, 0, 6, 4]]);
  assert.equal(stepCard(base, "c0", false, right.get("c0")!, -1, 0, false, 8), base, "and back again nothing has moved");
  assert.equal(stepCard(base, "c0", false, base.get("c0")!, 0, -1, false), null);
  assert.equal(stepCard(base, "c3", false, base.get("c3")!, 0, 1, true, 8), null, "no room to grow");
  assert.deepEqual(boxOf(stepCard(base, "c3", false, base.get("c3")!, 0, 1, true)!, "c3"), [6, 4, 6, 5]);
});

test("what was shown is what is saved, for any dashboard, and nothing overlaps, shrinks or gets lost", () => {
  let seed = 7;
  const next = (below: number) => { seed = (seed * 48271) % 2147483647; return seed % below; };
  for (let round = 0; round < 300; round++) {
    const layout = board(...Array.from({ length: 2 + next(7) }, (): [number, number, number, number] => { const w = 3 + next(10); return [next(13 - w), next(14), w, 2 + next(5)]; }));
    const saved = structuredClone(layout), medium = round % 3 === 0;
    const base = projectCards(layout.cards, medium), id = `c${next(layout.cards.length)}`, resize = round % 2 === 0;
    const needed = Math.max(...[...base.values()].map((rect) => rect.y + rect.h)), limit = round % 5 < 2 ? needed + next(3) : undefined;
    const from = base.get(id)!, wanted = resize ? { ...from, w: next(15), h: next(24) } : at(base, id, next(16) - 2, next(30) - 2);
    const places = placeCard(base, id, medium, wanted, resize, limit);
    const rects = [...places];
    assert.equal(rects.length, layout.cards.length);
    for (const [one, a] of rects) {
      assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= (medium ? 8 : 12) && (limit === undefined || a.y + a.h <= limit), `round ${round}: ${one} is on the dashboard`);
      if (one !== id || !resize) assert.deepEqual([a.w, a.h], [base.get(one)!.w, base.get(one)!.h]);
      for (const [two, b] of rects) assert.ok(one === two || a.x >= b.x + b.w || b.x >= a.x + a.w || a.y >= b.y + b.h || b.y >= a.y + a.h, `round ${round}: ${one} over ${two}`);
    }
    const result = layoutWithPlaces(layout, base, places, medium);
    assert.deepEqual(new Map([...projectCards(result.cards, medium)].sort()), new Map([...places].sort()), `round ${round}`);
    assert.deepEqual(layout, saved, "the layout it started from is untouched");
    if (places === base) assert.equal(result, layout, "nothing moved, nothing to save");
  }
});

test("saving a move keeps every other field and the places at the other width", () => {
  const layout = layoutWithCards(2);
  layout.cards[0].grid.wide = { ...layout.cards[0].grid.wide, note: "kept" } as never;
  const base = projectCards(layout.cards, false);
  const moved = layoutWithPlaces(layout, base, placeCard(base, "c0", false, at(base, "c0", 6, 0), false), false);
  assert.deepEqual(moved.cards[0].grid, { wide: { x: 6, y: 0, w: 6, h: 4, note: "kept" }, medium: layout.cards[0].grid.medium });
  assert.equal((moved.cards[0].gridUpdatedAt as { medium: number }).medium, (layout.cards[0].gridUpdatedAt as { medium: number }).medium);
});

test("a crowded dashboard answers while the card moves", () => {
  const layout = layoutWithCards(40), base = projectCards(layout.cards, false);
  const start = performance.now();
  for (let y = 0; y < 60; y += 6) placeCard(base, "c39", false, at(base, "c39", 3, y), false);
  const each = (performance.now() - start) / 10;
  assert.ok(each < 100, `${each.toFixed(1)} ms for one place`);
});

test("Month starts tall enough for six weeks; other cards keep their size", () => {
  const month = addCardGeometry(EMPTY_HEARTH, { id: "m", title: "Month", template: "month" });
  assert.deepEqual([month.grid.wide.h, month.grid.medium!.h], [6, 6]);
  assert.equal(addCardGeometry(EMPTY_HEARTH, { id: "t", title: "Tasks", template: "tasks" }).grid.wide.h, 4);
});

test("a card held while the dashboard changed elsewhere is not put down over that change", () => {
  const start = layoutWithCards(2), next = movePhoneCard(start, "c1", -1);
  assert.equal(mayPutDown(start, start, next), true);
  assert.equal(mayPutDown(start, layoutWithCards(3), next), false, "a card that arrived meanwhile would be lost");
  assert.equal(mayPutDown(start, start, start), false, "nothing moved, nothing is saved");
});
