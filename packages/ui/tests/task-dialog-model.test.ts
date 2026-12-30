import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_DRAFT, draftChange, draftDetails, draftOf, draftWith } from "../src/task-dialog-model.ts";
import type { VaultTask } from "../src/host";

const task = { path: "A.md", revision: "r1", line: 1, start_byte: 0, end_byte: 30, status: "open", text: "Call Ada #work", tags: ["#work"],
  due: "2026-12-10", id: "abc123", depends_on: ["x1"] } as VaultTask;

test("opening and saving a task without a change sends nothing", () => {
  assert.equal(draftChange(task, draftOf(task)), null);
  assert.equal(draftChange(task, { ...draftOf(task), text: "  Call   Ada " }), null);
});

test("only what was touched is sent, and an emptied field is removed", () => {
  assert.deepEqual(draftChange(task, { ...draftOf(task), text: "Call Bob" }), { text: "Call Bob" });
  assert.deepEqual(draftChange(task, { ...draftOf(task), due: undefined, priority: "high" }), { fields: { due: null, priority: "high" } });
  assert.deepEqual(draftChange(task, { ...draftOf(task), tags: [], depends_on: [] }), { tags: [], fields: { dependsOn: null } });
  assert.deepEqual(draftChange(task, { ...draftOf(task), status: "cancelled" }), { status: "cancelled" });
  // An emptied name is not saved over the old one.
  assert.equal(draftChange(task, { ...draftOf(task), text: " " }), null);
});

test("a picker's answer lands in the draft", () => {
  const draft = draftWith(EMPTY_DRAFT, { status: "done", tags: ["a"], fields: { due: "2026-12-11", dependsOn: "a1,b2", onCompletion: "delete" } });
  assert.deepEqual([draft.status, draft.tags, draft.due, draft.depends_on, draft.on_completion], ["done", ["a"], "2026-12-11", ["a1", "b2"], "delete"]);
  assert.equal(draftWith(draft, { fields: { due: null } }).due, undefined);
  const timed = draftWith(draftOf(task), { fields: { time: "15:00" } });
  assert.deepEqual(draftChange(task, timed), { fields: { time: "15:00" } });
  assert.equal(draftDetails(timed).details.fields?.time, "15:00");
});

test("a new task's details carry what was chosen and nothing else", () => {
  assert.deepEqual(draftDetails({ ...EMPTY_DRAFT, text: "Two\nwords" }), { text: "Two words", details: { fields: {}, tags: [] } });
  assert.deepEqual(draftDetails({ ...EMPTY_DRAFT, text: "Pay", due: "2026-12-11", repeat: "every week", status: "in_progress", depends_on: ["a1"] }, ["b2"]),
    { text: "Pay", details: { fields: { due: "2026-12-11", repeat: "every week", dependsOn: "a1,b2" }, tags: [], status: "in_progress" } });
});

test("the text under a task is sent only when it was changed, and an emptied one is removed", () => {
  const held = { ...task, detail: "Bring the plan." } as VaultTask;
  assert.equal(draftChange(held, { ...draftOf(held), detail: "Bring the plan.\n" }), null);
  assert.deepEqual(draftChange(held, { ...draftOf(held), detail: "Bring both.\n\n- one" }), { detail: "Bring both.\n\n- one" });
  assert.deepEqual(draftChange(held, { ...draftOf(held), detail: "" }), { detail: "" });
  assert.deepEqual(draftDetails({ ...EMPTY_DRAFT, text: "Pay", detail: "By card." }).details, { fields: {}, tags: [], under: "By card." });
});
