import assert from "node:assert/strict";
import test from "node:test";
import { addCardGeometry, EMPTY_HEARTH } from "../src/hearth-grid.ts";
import { HEARTH_MAX_ROWS, placeAddedCard, removeCardFromLayout } from "../src/hearth-layout-flow.ts";
import type { HearthCard, HearthLayout } from "../src/hearth-types.ts";

function starters(): HearthLayout {
  let layout = EMPTY_HEARTH;
  for (const [index, title] of ["Tasks", "Notes", "Quick capture", "Daily note"].entries()) {
    layout = { ...layout, cards: [...layout.cards, addCardGeometry(layout, { id: `starter-${index}`, title }) ] };
  }
  return layout;
}

const habit: Pick<HearthCard, "id" | "title"> = { id: "1fe09b7f-230d-4ed0-8916-0444bf8c0e9", title: "Habit tracker · Daily notes" };
// The measured desktop box in the Dana repro was 636px high: (636 + 8) / 60 = 10 rows.
const VIEWPORT_ROWS = 10;

test("finding 5: a card removed from a five-card Hearth can be added back and survives reload", () => {
  const four = starters();
  assert.equal(four.cards.length, 4);

  const first = placeAddedCard(four, habit, false, VIEWPORT_ROWS);
  if (!first) assert.fail("adding the fifth card to a four-card Hearth must not report a full dashboard");
  const five = first.layout;
  assert.equal(first!.scrollableEnabled, true, "a fifth card beyond the fixed rows must remain reachable by scrolling");
  assert.equal(five.cards.length, 5);

  const fourAgain = removeCardFromLayout(five, habit.id);
  assert.deepEqual(fourAgain.cards.map((card) => card.id), four.cards.map((card) => card.id),
    "removing a card must prune its layout entry, leaving no invisible fifth entry");

  const again = placeAddedCard(fourAgain, habit, false, VIEWPORT_ROWS);
  if (!again) assert.fail("re-adding the removed card must succeed with four cards rendered");
  assert.equal(again.layout.cards.length, 5);

  // A reload reads the saved layout document; the rendered set is that entry list.
  const reloaded = JSON.parse(JSON.stringify(again.layout)) as HearthLayout;
  assert.deepEqual(reloaded.cards.map((card) => card.id), again.layout.cards.map((card) => card.id),
    "the saved layout must match the rendered cards after reload");
  assert.ok(reloaded.cards.some((card) => card.id === habit.id && card.title === habit.title),
    "the re-added card must still be in the saved layout after reload");
  assert.equal(again!.layout.scrollable, true, "a fifth card beyond the fixed rows must remain reachable by scrolling");
});

test("finding 5: the full warning is reserved for a layout beyond the grid cap", () => {
  const layout = starters();
  // Two full-height columns leave the first free row at 9998; a card there
  // would end at 10002 rows, past the absolute grid cap.
  layout.cards = layout.cards.slice(0, 2).map((card, index) => ({
    ...card, grid: { wide: { x: index * 6, y: 0, w: 6, h: HEARTH_MAX_ROWS - 2 } },
  }));
  assert.equal(placeAddedCard(layout, habit, false, VIEWPORT_ROWS), null,
    "a card cannot be appended beyond the absolute grid cap");
});
