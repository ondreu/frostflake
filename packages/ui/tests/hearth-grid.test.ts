import assert from "node:assert/strict";
import test from "node:test";
import { addCardGeometry, editRect, EMPTY_HEARTH, movePhoneCard, phoneCards, projectCards } from "../src/hearth-grid.ts";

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

test("fixed geometry refuses overflow and an overlap but permits a free move with scrolling", () => {
  const layout = layoutWithCards(4);
  const rect = layout.cards[0].grid.wide;
  assert.equal(editRect(layout, "c0", false, rect, 6, 0, false), null);
  const last = layout.cards[3].grid.wide;
  assert.equal(editRect(layout, "c3", false, last, 0, 4, false, 8), null);
  assert.equal(editRect(layout, "c3", false, last, 0, 4, false)?.cards[3].grid.wide.y, 8);
});
