import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The New object dialog closes itself imperatively on unmount. A native
// `close` event is queued, so it can arrive after a second dialog has mounted;
// that stale event must not close the new dialog before its refusal renders.
const source = readFileSync(new URL("../src/new-object.tsx", import.meta.url), "utf8");

test("a stale close event from an unmounted New object dialog is ignored", () => {
  assert.match(source, /const closing = useRef\(false\)/, "the dialog tracks its own unmount");
  assert.match(source, /closing\.current = true;[\s\S]{0,120}element\?\.close\?\.\(\)/,
    "unmount marks the close event stale before calling the native close");
  assert.match(source, /onClose=\{\(\) => \{ if \(!closing\.current\) onClose\(\); \}\}/,
    "the parent's close handler only runs for a live dialog");
});
