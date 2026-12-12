import assert from "node:assert/strict";
import { test } from "node:test";
import { byteRange, visibleSource } from "../src/selection.ts";

test("maps a browser selection to exact source bytes across mixed line endings", () => {
  const source = "\uFEFF# Today\r\n\r\nRésumé 🧪 text.\r- [ ] [[Research]]\n";
  const originalBytes = Buffer.from(source);
  const display = visibleSource(source);
  assert.equal(display, "\uFEFF# Today\n\nRésumé 🧪 text.\n- [ ] [[Research]]\n");

  const oldText = "Résumé 🧪";
  const start = display.indexOf(oldText);
  const { startByte, endByte } = byteRange(source, { start, end: start + oldText.length });
  assert.equal(originalBytes.subarray(startByte, endByte).toString(), oldText);
  assert.equal(originalBytes.subarray(0, startByte).toString(), "\uFEFF# Today\r\n\r\n");
  assert.equal(originalBytes.subarray(endByte).toString(), " text.\r- [ ] [[Research]]\n");
  assert.deepEqual(byteRange(source, { start: display.length, end: display.length }), {
    startByte: originalBytes.length,
    endByte: originalBytes.length,
  });
});

test("maps a selected newline to the entire CRLF and rejects split surrogate pairs", () => {
  assert.deepEqual(byteRange("a\r\n🧪", { start: 1, end: 2 }), {
    startByte: 1,
    endByte: 3,
  });
  assert.throws(() => byteRange("a\r\n🧪", { start: 2, end: 3 }), /character boundaries/);
});

test("V9R-01: a selection past the visible end throws instead of writing outside the note", () => {
  // Source view: the textarea shows visibleSource(). After an external
  // change or a reload the stored selection can point past the new text.
  // byteRange must refuse (throws) rather than return an in-bounds range
  // that replaces different bytes than the user selected.
  const source = "a\r\nbé\r\nX";
  assert.throws(() => byteRange(source, { start: 2, end: 99 }), /character boundaries/);
  assert.throws(() => byteRange(source, { start: 99, end: 99 }), /character boundaries/);
});

test("V9R-02: a selection ending mid-CRLF maps to the whole line ending, never inside it", () => {
  const source = "a\r\nbé\r\nX";
  const bytes = Buffer.from(source);
  // Visible "a\nbé\nX": offsets a=0 \n=1 b=2 é=3 \n=4 X=5.
  // Selecting "bé\n" (2..5) must yield exactly the bytes "bé\r\n".
  const { startByte, endByte } = byteRange(source, { start: 2, end: 5 });
  assert.equal(bytes.subarray(startByte, endByte).toString(), "bé\r\n");
});
