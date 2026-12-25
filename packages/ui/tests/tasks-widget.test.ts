import assert from "node:assert/strict";
import { test } from "node:test";
import type { VaultTask } from "../src/host.ts";
import { widgetTask, type WidgetOpening } from "../src/tasks-widget.ts";

const task = (path: string, text: string, start_byte: number, revision = "r1"): VaultTask =>
  ({ path, revision, line: 1, start_byte, end_byte: start_byte + 5, status: "open", text, tags: [], due: "2026-12-25" });
const tapped = (seen: VaultTask): WidgetOpening => {
  const { revision, ...rest } = seen;
  return { kind: "task", vault: "v", task: { revision, task: rest } };
};

test("a tapped task opens as it is now, also when it moved", () => {
  const seen = task("Day.md", "Milk", 10);
  const now = task("Day.md", "Milk", 40, "r2");
  assert.equal(widgetTask([task("Other.md", "Milk", 10), task("Day.md", "Bread", 10, "r2"), now], tapped(seen)), now);
});

test("no task opens when it is gone, changed, or one of two alike", () => {
  const seen = task("Day.md", "Milk", 10);
  assert.equal(widgetTask([], tapped(seen)), null);
  assert.equal(widgetTask([task("Day.md", "Milk and bread", 10, "r2")], tapped(seen)), null);
  assert.equal(widgetTask([task("Day.md", "Milk", 10, "r2"), task("Day.md", "Milk", 40, "r2")], tapped(seen)), null);
  assert.equal(widgetTask([seen], { kind: "add", vault: "v", task: null }), null);
});
