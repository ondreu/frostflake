import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_TASK_DIALOG, TASK_DIALOG_STATUSES, composeDialogTask, taskLineRange, taskStatusMarker } from "../src/task-dialog-model.ts";

const TODAY = "2026-12-14";

test("the dialog offers the four Tasks plugin statuses with their checkbox marks", () => {
  assert.deepEqual(TASK_DIALOG_STATUSES.map((s) => s.id), ["open", "in_progress", "done", "cancelled"]);
  assert.equal(taskStatusMarker("open"), " ");
  assert.equal(taskStatusMarker("in_progress"), "/");
  assert.equal(taskStatusMarker("done"), "x");
  assert.equal(taskStatusMarker("cancelled"), "-");
});

test("the dialog composes every field in Tasks emoji syntax and keeps the chosen status", () => {
  const composed = composeDialogTask({
    ...EMPTY_TASK_DIALOG,
    text: "Call Ada", due: "tomorrow", scheduled: "fri", start: "next week",
    repeat: "every week", priority: "high", tags: "work, #team", status: "in_progress", target: "",
  }, TODAY);
  assert.equal(typeof composed, "object");
  if ("error" in composed) assert.fail(composed.error);
  assert.equal(composed.status, "in_progress");
  assert.ok(composed.text.startsWith("Call Ada"), composed.text);
  for (const emoji of ["📅 2026-12-15", "⏳ 2026-12-18", "🛫 2026-12-21", "⏫", "🔁 every week", "#work", "#team"]) {
    assert.ok(composed.text.includes(emoji), `missing ${emoji} in ${composed.text}`);
  }
});

test("a field already in the description is not written twice", () => {
  const composed = composeDialogTask({ ...EMPTY_TASK_DIALOG, text: "Pay 📅 2026-12-20 bill", due: "tomorrow" }, TODAY);
  if ("error" in composed) assert.fail(composed.error);
  assert.equal(composed.text.split("📅").length - 1, 1);
});

test("the dialog reports an unparseable date instead of writing it", () => {
  const composed = composeDialogTask({ ...EMPTY_TASK_DIALOG, text: "Call Ada", due: "someday" }, TODAY);
  assert.ok("error" in composed);
});

test("the appended task's checkbox range is found at its UTF-8 bytes, not the append receipt", () => {
  const source = "\uFEFF# Day\r\n- [ ] First 📅 2026-12-15 #task\r\n- [ ] Åtask ⏫ #task\r\n";
  const range = taskLineRange(source, "Åtask ⏫");
  assert.deepEqual(range, { start: 45, end: 67 });
  assert.equal(taskLineRange(source, "not there"), null);
});
