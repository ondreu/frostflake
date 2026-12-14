import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addDays, applyChip, boardColumns, completeTask, compareTasks, composeTaskText, dateLabel, daysFrom, findTask, foldCompletion,
  groupOf, isUrgent, listGroups, localDate, matrixQuadrants, openCount, parseNaturalDate, queryGroups, setTaskStatus,
  sortTasks, toggledStatus,
} from "../src/tasks-model.ts";

// Synthetic tasks; today is Wednesday 2026-12-09.
const TODAY = "2026-12-09";
let line = 0;
function task(text: string, extra: Record<string, unknown> = {}) {
  line += 1;
  return {
    path: "Notes/Alpha.md", revision: "r1", line, start_byte: line * 40, end_byte: line * 40 + 30,
    status: "open", text, tags: [], ...extra,
  } as import("../src/host").VaultTask;
}

test("date helpers work on local calendar days", () => {
  assert.equal(localDate(new Date(2026, 11, 9, 23, 59)), "2026-12-09");
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(daysFrom(TODAY, "2026-12-12"), 3);
  assert.equal(daysFrom(TODAY, "2026-12-08"), -1);
  assert.equal(daysFrom(TODAY, "2026-02-30"), null);
  assert.equal(daysFrom(TODAY, "soon"), null);
});

test("date labels are relative near today and short far away", () => {
  assert.equal(dateLabel("2026-12-08", TODAY), "Yesterday");
  assert.equal(dateLabel("2026-12-09", TODAY), "Today");
  assert.equal(dateLabel("2026-12-10", TODAY), "Tomorrow");
  assert.equal(dateLabel("2026-12-12", TODAY), "Sat 12");
  assert.equal(dateLabel("2026-12-15", TODAY), "Tue 15");
  assert.equal(dateLabel("2026-12-16", TODAY), "Dec 16");
  assert.equal(dateLabel("2026-12-05", TODAY), "Dec 5");
  assert.equal(dateLabel("2027-01-04", TODAY), "Jan 4, 2027");
  assert.equal(dateLabel("garbage", TODAY), "garbage");
});

test("sorting is by due date, then priority, then path and line", () => {
  const late = task("late", { due: "2026-12-01" });
  const soonLow = task("soon low", { due: "2026-12-10", priority: "low" });
  const soonHigh = task("soon high", { due: "2026-12-10", priority: "high" });
  const soonNone = task("soon none", { due: "2026-12-10" });
  const undated = task("undated");
  const undatedHighest = task("undated highest", { priority: "highest" });
  const otherNote = task("other note", { due: "2026-12-10", priority: "high", path: "Archive/Zed.md" });
  const sorted = sortTasks([undated, soonLow, otherNote, soonNone, undatedHighest, soonHigh, late]);
  assert.deepEqual(sorted.map((item) => item.text), [
    "late", "other note", "soon high", "soon none", "soon low", "undated highest", "undated",
  ]);
  // Same note and priority: the line decides.
  const first = task("first", { due: "2026-12-11" });
  const second = task("second", { due: "2026-12-11" });
  assert.ok(compareTasks(first, second) < 0 && compareTasks(second, first) > 0);
});

test("list groups: overdue, today, next 7 days, later, no date", () => {
  const tasks = [
    task("overdue", { due: "2026-12-08" }),
    task("today", { due: "2026-12-09" }),
    task("tomorrow", { due: "2026-12-10" }),
    task("edge", { due: "2026-12-16" }),
    task("later", { due: "2026-12-17" }),
    task("no date"),
    task("done", { status: "done", due: "2026-12-08", completion: "2026-12-08" }),
    task("cancelled", { status: "cancelled", due: "2026-12-08" }),
  ];
  const groups = listGroups(tasks, "open", TODAY);
  assert.deepEqual(groups.map((group) => [group.key, group.tasks.map((item) => item.text)]), [
    ["overdue", ["overdue"]], ["today", ["today"]], ["week", ["tomorrow", "edge"]],
    ["later", ["later"]], ["none", ["no date"]],
  ]);
  assert.equal(groupOf(tasks[3], TODAY), "week");
  assert.equal(groupOf(tasks[4], TODAY), "later");
  assert.deepEqual(listGroups([], "open", TODAY), []);
});

test("custom and in-progress statuses stay open; done and cancelled do not", () => {
  const tasks = [task("a"), task("b", { status: "in_progress" }), task("c", { status: "?" }),
    task("d", { status: "done" }), task("e", { status: "cancelled" })];
  assert.equal(openCount(tasks), 3);
  assert.equal(toggledStatus(tasks[0]), "done");
  assert.equal(toggledStatus(tasks[3]), "open");
  assert.equal(toggledStatus(tasks[4]), "open");
});

test("filter chips", () => {
  const tasks = [
    task("overdue", { due: "2026-12-08" }), task("today", { due: "2026-12-09" }),
    task("in 7", { due: "2026-12-16" }), task("in 8", { due: "2026-12-17" }), task("undated"),
    task("done today", { status: "done", due: "2026-12-09", completion: "2026-12-09" }),
    task("done old", { status: "done", completion: "2026-12-01" }),
  ];
  const names = (chip: Parameters<typeof applyChip>[1]) => applyChip(tasks, chip, TODAY).map((item) => item.text);
  assert.deepEqual(names("open"), ["overdue", "today", "in 7", "in 8", "undated"]);
  assert.deepEqual(names("today"), ["overdue", "today"]);
  assert.deepEqual(names("week"), ["overdue", "today", "in 7"]); // Upcoming includes overdue
  assert.deepEqual(names("done"), ["done today", "done old"]);
  // The Done chip is one group, newest completion first.
  const done = listGroups(tasks, "done", TODAY);
  assert.equal(done.length, 1);
  assert.deepEqual(done[0].tasks.map((item) => item.text), ["done today", "done old"]);
});

test("board columns by status; cancelled only on request", () => {
  const tasks = [
    task("todo b", { due: "2026-12-11" }), task("todo a", { due: "2026-12-10" }), task("custom", { status: "!" }),
    task("working", { status: "in_progress" }),
    task("done old", { status: "done", completion: "2026-12-01" }),
    task("done new", { status: "done", completion: "2026-12-08" }),
    task("dropped", { status: "cancelled" }),
  ];
  const plain = boardColumns(tasks, false);
  assert.deepEqual(plain.map((column) => column.title), ["Todo", "In progress", "Done"]);
  assert.deepEqual(plain[0].tasks.map((item) => item.text), ["todo a", "todo b", "custom"]);
  assert.deepEqual(plain[1].tasks.map((item) => item.text), ["working"]);
  assert.deepEqual(plain[2].tasks.map((item) => item.text), ["done new", "done old"]);
  const all = boardColumns(tasks, true);
  assert.deepEqual(all.map((column) => column.key), ["todo", "in_progress", "done", "cancelled"]);
  assert.deepEqual(all[3].tasks.map((item) => item.text), ["dropped"]);
  assert.equal(boardColumns([], false).every((column) => column.tasks.length === 0), true);
});

test("matrix: important is high or highest, urgent is due within 2 days or overdue", () => {
  assert.equal(isUrgent(task("x", { due: "2026-12-11" }), TODAY), true);
  assert.equal(isUrgent(task("x", { due: "2026-12-12" }), TODAY), false);
  assert.equal(isUrgent(task("x", { due: "2026-11-01" }), TODAY), true);
  assert.equal(isUrgent(task("x"), TODAY), false);
  const tasks = [
    task("do 1", { priority: "highest", due: "2026-12-08" }),
    task("do 2", { priority: "high", due: "2026-12-11" }),
    task("schedule 1", { priority: "high", due: "2026-12-20" }),
    task("schedule 2", { priority: "highest" }),
    task("delegate", { priority: "medium", due: "2026-12-10" }),
    task("eliminate 1"), task("eliminate 2", { priority: "low", due: "2026-12-30" }),
    task("hidden", { priority: "high", due: "2026-12-10", status: "done" }),
  ];
  const quadrants = matrixQuadrants(tasks, TODAY);
  assert.deepEqual(quadrants.map((quadrant) => quadrant.title), ["Do first", "Schedule", "Delegate", "Eliminate"]);
  assert.deepEqual(quadrants.map((quadrant) => quadrant.tasks.map((item) => item.text)), [
    ["do 1", "do 2"], ["schedule 1", "schedule 2"], ["delegate"], ["eliminate 2", "eliminate 1"],
  ]);
  const narrow = matrixQuadrants(tasks, TODAY, 0);
  assert.deepEqual(narrow[0].tasks.map((item) => item.text), ["do 1"]);
  assert.deepEqual(narrow[2].tasks.map((item) => item.text), []);
});

test("findTask follows a task across a reload by text, nearest line", () => {
  const old = task("same text");
  const moved = { ...old, line: old.line + 3 };
  const twin = { ...old, line: old.line + 30 };
  assert.equal(findTask([twin, moved], old), moved);
  assert.equal(findTask([task("other")], old), null);
});

// A fake host over one note: setTaskStatus reads, plans, and writes against the task's revision.
function fakeHost(options: { revision?: string; patch?: object | null; editError?: unknown } = {}) {
  const calls: { edit?: unknown; plan?: unknown } = {};
  return {
    calls,
    host: {
      readNote: async (path: string) => ({ path, source: "- [ ] x #task", revision: options.revision ?? "r1" }),
      planTaskEdit: async (_source: string, _task: unknown, edit: unknown) => {
        calls.plan = edit;
        return options.patch === undefined ? { startByte: 3, endByte: 4, replacement: "x" } : options.patch;
      },
      editNote: async (request: unknown) => {
        if (options.editError) throw options.editError;
        calls.edit = request;
        return { path: "Notes/Alpha.md", source: "", revision: "r2" };
      },
    } as unknown as Parameters<typeof setTaskStatus>[0],
  };
}

test("setTaskStatus writes the core's patch against the note's revision", async () => {
  const item = task("write me");
  const { host, calls } = fakeHost();
  assert.equal(await setTaskStatus(host, item, "done", TODAY), "saved");
  assert.deepEqual(calls.plan, { kind: "status", status: "done", today: TODAY });
  assert.deepEqual(calls.edit, {
    path: item.path, revision: "r1", patches: [{ startByte: 3, endByte: 4, replacement: "x" }],
  });
});

test("setTaskStatus writes nothing when the note changed since the list, or the core plans nothing", async () => {
  const item = task("stale");
  const stale = fakeHost({ revision: "r9" });
  assert.equal(await setTaskStatus(stale.host, item, "done", TODAY), "conflict");
  assert.equal(stale.calls.plan, undefined);
  assert.equal(stale.calls.edit, undefined);
  const same = fakeHost({ patch: null });
  assert.equal(await setTaskStatus(same.host, item, "open", TODAY), "unchanged");
  assert.equal(same.calls.edit, undefined);
  const raced = fakeHost({ editError: { kind: "conflict", current_revision: "r5" } });
  assert.equal(await setTaskStatus(raced.host, item, "done", TODAY), "conflict");
  const failing = fakeHost({ editError: { kind: "failed", code: "read_only", message: "no" } });
  await assert.rejects(setTaskStatus(failing.host, item, "done", TODAY));
});

test("queryGroups shows an ungrouped list when the core returns no groups", () => {
  const first = task("first");
  const second = task("second");
  assert.deepEqual(queryGroups(null), []);
  assert.deepEqual(queryGroups({ tasks: [first, second], groups: [] }), [{ key: "", tasks: [first, second] }]);
  assert.deepEqual(queryGroups({ tasks: [first, second] }), [{ key: "", tasks: [first, second] }]);
  assert.deepEqual(queryGroups({ tasks: [first, second], groups: [{ key: "Ops", tasks: [second] }] }),
    [{ key: "Ops", tasks: [second] }]);
});

test("parseNaturalDate mirrors the core parser", () => {
  assert.equal(parseNaturalDate("2026-12-20", TODAY), "2026-12-20");
  assert.equal(parseNaturalDate("2026-12-20 14:00", TODAY), "2026-12-20");
  assert.equal(parseNaturalDate("today", TODAY), TODAY);
  assert.equal(parseNaturalDate("tomorrow", TODAY), "2026-12-10");
  assert.equal(parseNaturalDate("yesterday", TODAY), "2026-12-08");
  assert.equal(parseNaturalDate("wed", TODAY), TODAY); // Wed 2026-12-09
  assert.equal(parseNaturalDate("fri", TODAY), "2026-12-11");
  assert.equal(parseNaturalDate("next friday", TODAY), "2026-12-11"); // Wed 9th -> Fri 11th
  assert.equal(parseNaturalDate("last friday", TODAY), "2026-12-04");
  assert.equal(parseNaturalDate("next week", TODAY), "2026-12-16");
  assert.equal(parseNaturalDate("last week", TODAY), "2026-12-02");
  assert.equal(parseNaturalDate("in 3 days", TODAY), "2026-12-12");
  assert.equal(parseNaturalDate("in 2 weeks", TODAY), "2026-12-23");
  assert.equal(parseNaturalDate("next month", TODAY), "2027-01-09");
  assert.equal(parseNaturalDate("soon", TODAY), null);
  assert.equal(parseNaturalDate("2026-02-30", TODAY), null);
  assert.equal(parseNaturalDate("", TODAY), null);
});

test("composeTaskText writes due and priority in Obsidian Tasks syntax", () => {
  assert.equal(composeTaskText("Wire the review", "2026-12-20", "high", undefined, TODAY), "Wire the review 📅 2026-12-20 ⏫");
  assert.equal(composeTaskText("  Wire   the review ", "", "", undefined, TODAY), "Wire the review");
  assert.deepEqual(composeTaskText("Wire the review", "not-a-date", "lowest", undefined, TODAY), { error: "Not a date: not-a-date" });
  assert.equal(composeTaskText("Pay 📅 2026-12-01", "2026-12-20", "", undefined, TODAY), "Pay 📅 2026-12-01");
  // Natural words and the extra fields compose in plugin syntax.
  assert.equal(
    composeTaskText("Call Ada", "tomorrow", "high", { scheduled: "fri", repeat: "every week" }, "2026-12-09"),
    "Call Ada 📅 2026-12-10 ⏳ 2026-12-11 ⏫ 🔁 every week");
});

test("completeTask folds a recurrence spawn into one write", async () => {
  const item = task("Sweep floors", { repeat: "every week", due: "2026-12-09" });
  const calls: { edit?: unknown } = {};
  const host = {
    readNote: async (path: string) => ({ path, source: "- [ ] Sweep floors 🔁 every week 📅 2026-12-09 #task\n", revision: "r1" }),
    planTaskCompletion: async () => ({
      startByte: 0, endByte: 40, replacement: "- [x] Sweep floors 🔁 every week 📅 2026-12-09 #task [completion:: 2026-12-09]",
      nextLine: "- [ ] Sweep floors 🔁 every week 📅 2026-12-16 #task",
    }),
    editNote: async (request: unknown) => { calls.edit = request; return { path: "Notes/Alpha.md", source: "", revision: "r2" }; },
  } as unknown as Parameters<typeof completeTask>[0];
  const result = await completeTask(host, item, true, TODAY);
  assert.equal(result.outcome, "saved");
  assert.equal(result.nextLine, "- [ ] Sweep floors 🔁 every week 📅 2026-12-16 #task");
  assert.deepEqual(calls.edit, {
    path: item.path, revision: "r1",
    patches: [{
      startByte: 0, endByte: 40,
      replacement: "- [x] Sweep floors 🔁 every week 📅 2026-12-09 #task [completion:: 2026-12-09]\n- [ ] Sweep floors 🔁 every week 📅 2026-12-16 #task",
    }],
  });
  // No spawn: one patch, unchanged.
  assert.deepEqual(foldCompletion({ startByte: 1, endByte: 2, replacement: "x" }, null, "a\r\nb"),
    [{ startByte: 1, endByte: 2, replacement: "x" }]);
  assert.deepEqual(foldCompletion({ startByte: 1, endByte: 2, replacement: "x" }, "next", "a\r\nb"),
    [{ startByte: 1, endByte: 2, replacement: "x\r\nnext" }]);
});

