// %%...%% comments are hidden in reading/preview mode: neither the comment
// text nor the %%>%% range marker may be drawn, while the range text the
// marker points at stays visible. The note bytes themselves never change.
import assert from "node:assert/strict";
import test from "node:test";
import { isRangeMarkerComment, visibleInlineText } from "../src/units.ts";
import { buildUnit } from "../src/edit-map.ts";

const SOURCE =
  "Second and %%>%%third word%%this is comment%% of this sentence. Plain %%hidden comment%% here.";
const encoder = new TextEncoder();

/** The inline tree the core sends for SOURCE (byte ranges into it). */
function inlineTree() {
  return [
    { t: "text", text: "Second and ", start: 0, end: 11 },
    { t: "comment", text: ">", start: 11, end: 16 },
    { t: "text", text: "third word", start: 16, end: 26 },
    { t: "comment", text: "this is comment", start: 26, end: 45 },
    { t: "text", text: " of this sentence. Plain ", start: 45, end: 70 },
    { t: "comment", text: "hidden comment", start: 70, end: 88 },
    { t: "text", text: " here.", start: 88, end: 94 },
  ];
}

test("a %%>%% marker is recognised as a range marker, not a comment to hide-show", () => {
  assert.equal(isRangeMarkerComment({ t: "comment", text: ">", start: 0, end: 5 }), true);
  assert.equal(isRangeMarkerComment({ t: "comment", text: "> ", start: 0, end: 6 }), true);
  assert.equal(isRangeMarkerComment({ t: "comment", text: " >", start: 0, end: 6 }), true);
  assert.equal(isRangeMarkerComment({ t: "comment", text: "this is comment", start: 0, end: 19 }), false);
  assert.equal(isRangeMarkerComment({ t: "comment", text: "hidden comment", start: 0, end: 18 }), false);
  assert.equal(isRangeMarkerComment({ t: "comment", text: "", start: 0, end: 4 }), false);
  assert.equal(isRangeMarkerComment({ t: "text", text: ">", start: 0, end: 1 }), false);
});

test("the visible text hides both comments but keeps the range text", () => {
  assert.equal(
    visibleInlineText(inlineTree()),
    "Second and third word of this sentence. Plain  here.",
  );
});

test("nested markup keeps its text while a comment child is hidden", () => {
  const tree = [
    {
      t: "strong",
      children: [
        { t: "text", text: "bold ", start: 0, end: 5 },
        { t: "comment", text: "secret", start: 5, end: 13 },
        { t: "text", text: "text", start: 13, end: 17 },
      ],
      start: 0,
      end: 17,
    },
  ];
  assert.equal(visibleInlineText(tree), "bold text");
});

test("the editor map carries no atom for a comment: it is not a character", () => {
  const bytes = encoder.encode(SOURCE);
  const unit = {
    kind: "paragraph",
    start: 0,
    end: bytes.length,
    content_start: 0,
    content_end: bytes.length,
    hash: "p",
    inline: inlineTree(),
    ordered: false,
    task: null,
  };
  const { pieces, map } = buildUnit(bytes, unit);
  assert.equal(map.text, "Second and third word of this sentence. Plain  here.");
  assert.equal(pieces.some((piece) => piece.kind === "atom"), false);
  assert.equal(map.text.includes("%%"), false);
  assert.equal(map.text.includes("this is comment"), false);
  assert.equal(map.text.includes("hidden comment"), false);
  assert.equal(map.text.includes("third word"), true);
});
