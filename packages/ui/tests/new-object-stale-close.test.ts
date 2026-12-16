import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// The native `close` event from the first New object dialog is queued while
// React unmounts it. It can arrive after the replacement dialog has opened;
// forwarding it to the parent closes the replacement before its refusal is
// rendered. This test executes the dialog's real unmount cleanup and close
// handler from the component source against two dialog stand-ins.
//
// Before the fix neither marker exists, and the fallback is the old behaviour
// (unconditional `onClose` and a bare native close). The RED failure is then
// the stale event actually calling the parent, not a missing source string.
const source = readFileSync(new URL("../src/new-object.tsx", import.meta.url), "utf8");

type Ref = { current: boolean };
type CloseHandler = () => void;

const cleanupMatch = source.match(/return \(\) => \{([^}]*closing\.current = true;[^}]*)\};/);
const cleanup = cleanupMatch
  ? vm.runInNewContext(`(function (closing, element) {${cleanupMatch[1]}})`, {}) as
      (closing: Ref, element: { close: () => void }) => void
  : (_closing: Ref, element: { close: () => void }) => element.close();

const handlerMatch = source.match(
  /<dialog[^>]*aria-label="New object"[\s\S]{0,300}?onClose=\{(\(\) => \{[^}]*\})\}/,
);
const closeHandler = handlerMatch
  ? vm.runInNewContext(`(function (closing, onClose) { return ${handlerMatch[1]}; })`, {}) as
      (closing: Ref, onClose: () => void) => CloseHandler
  : (_closing: Ref, onClose: () => void) => onClose;

function dialog() {
  const queued: CloseHandler[] = [];
  const closing: Ref = { current: false };
  const calls: string[] = [];
  const onClose = () => { calls.push("parent onClose"); };
  const element = { close: () => { queued.push(closeHandler(closing, onClose)); } };
  return { closing, queued, calls, onClose, element };
}

test("a stale close event from an unmounted New object dialog is ignored", () => {
  const first = dialog();
  const replacement = dialog();

  // The first dialog is unmounted after a successful create. Its native close
  // event is queued; the replacement opens before that event is dispatched.
  cleanup(first.closing, first.element);
  assert.equal(first.queued.length, 1, "unmount queues the native close event");

  first.queued.shift()!(); // the queued event lands while the replacement is open
  assert.deepEqual(first.calls, [],
    "a stale close event must not call the parent's onClose, which would unmount the replacement");
  assert.equal(first.closing.current, true, "the unmounted dialog marks its close event stale");
  assert.deepEqual(replacement.calls, [], "the replacement is still open");

  // The guard must not disable ordinary closes of the live dialog.
  closeHandler(replacement.closing, replacement.onClose)();
  assert.deepEqual(replacement.calls, ["parent onClose"], "a live close event is still forwarded");
});
