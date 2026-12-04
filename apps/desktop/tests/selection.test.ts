import assert from "node:assert/strict";
import { test } from "node:test";
import { byteRange, visibleSource } from "../src/selection.ts";

test("maps a browser selection to exact source bytes across mixed line endings", () => {
  const source = "\uFEFF# Today\r\n\r\nOriginal 🧪 text.\r- [ ] [[Research]]\n";
  const originalBytes = Buffer.from(source);
  const display = visibleSource(source);
  assert.equal(display, "\uFEFF# Today\n\nOriginal 🧪 text.\n- [ ] [[Research]]\n");

  const oldText = "Original 🧪";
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
  assert.throws(() => byteRange("a\r\n🧪", { start: 2, end: 3 }), /character boundary/);
});
