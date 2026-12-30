import assert from "node:assert/strict";
import { plainDetail, taskDescription, withTaskDescription } from "../src/tasks-model.ts";
import { test } from "node:test";
import {
  NO_FILTERS, addDays, applyChip, applyFilters, attachTasks, boardColumns, boxMark, compareTasks, continuation, dateLabel, daysFrom, findTask, foldCompletion,
  groupOf, groupTasks, groupTitle, isUrgent, linkedObject, listGroups, localDate, matrixQuadrants, monthDays, nextSaturday, badgeText, openCount, plainTitle,
  quadrantDrop, setVaultStatuses, soleLink, sortTasks, statusChoices, statusInfo, taskWords, toggledStatus, urgency, withoutTaskTag, withoutTaskWords,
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
  // Within a day, what has a time comes first, in its order.
  const [nine, three] = [task("nine", { due: "2026-12-10", time: "09:00" }), task("three", { due: "2026-12-10", time: "15:00", priority: "high" })];
  assert.deepEqual(sortTasks([soonHigh, three, nine, late]).map((item) => item.text), ["late", "nine", "three", "soon high"]);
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

test("an object's unknown status leaves its box empty, and the value alone", () => {
  setVaultStatuses([{ symbol: "?", name: "Question", type: "TODO" }]);
  try {
    // A word nobody recognises, and a letter that is not one of the vault's.
    for (const status of ["waiting for parts", "w"]) {
      assert.equal(boxMark(status, true), "");
      assert.equal(statusInfo(status).id, status);
      assert.ok(statusChoices(status).some(({ id }) => id === status));
    }
    // The vault's own, by its mark or its name, and the four everyone has.
    assert.equal(boxMark("?", true), "?");
    assert.equal(boxMark("Question", true), "?");
    assert.equal(boxMark("done", true), "");
    // An ordinary checkbox shows the mark its line really has.
    assert.equal(boxMark("!"), "!");
  } finally { setVaultStatuses([]); }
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
  assert.deepEqual(plain.map((column) => column.title), ["To do", "In progress", "Done"]);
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
  assert.deepEqual(quadrants.map((quadrant) => quadrant.title), ["Do now", "Schedule", "Get it done", "When there is time"]);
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

test("foldCompletion puts the next occurrence under the finished line, with the note's line ending", () => {
  const patch = { startByte: 1, endByte: 2, replacement: "x" };
  assert.deepEqual(foldCompletion(patch, null, "a\r\nb"), [patch]);
  // The core's answer also carries `nextLine`; a write with it is refused.
  assert.deepEqual(foldCompletion({ ...patch, nextLine: null } as typeof patch, null, ""), [patch]);
  assert.deepEqual(foldCompletion(patch, "next", "a\r\nb"), [{ ...patch, replacement: "x\r\nnext" }]);
  assert.deepEqual(foldCompletion(patch, "next", "a\nb"), [{ ...patch, replacement: "x\nnext" }]);
});

test("a task's words stand apart from its closing tags and block id", () => {
  assert.deepEqual(taskWords(task("Call #work Ada #family/home #x ^call1")), { title: "Call #work Ada", tags: ["family/home", "x"] });
  assert.deepEqual(taskWords(task("Whole #page", { object: true, tags: ["#web"] })), { title: "Whole #page", tags: ["web"] });
  assert.equal(plainTitle(task("Read **[[Notes/Plan|the plan]]** and [[Ideas/Blog]] #x")), "Read the plan and Blog");
});

test("statuses: the four, a pause, and only the marks a vault uses", () => {
  assert.deepEqual(statusChoices().map(({ id }) => id), ["open", "in_progress", "done", "cancelled"]);
  assert.deepEqual(statusChoices("!").map(({ id }) => id), ["open", "in_progress", "done", "cancelled", "!"]);
  setVaultStatuses([{ symbol: "f", name: "Shipped", nextSymbol: " ", type: "DONE" }, { symbol: "h", name: "Paused", nextSymbol: " ", type: "ON_HOLD" }] as never);
  assert.deepEqual([statusInfo("f").kind, statusInfo("f").label, statusInfo("h").kind], ["done", "Shipped", "hold"]);
  assert.equal(openCount([task("a", { status: "f" }), task("b", { status: "h" })]), 1);
  setVaultStatuses([]);
});

test("urgency adds up as in the Tasks plugin", () => {
  assert.equal(urgency(task("x"), TODAY), 1.95);
  assert.equal(urgency(task("x", { due: "2026-12-01", priority: "highest" }), TODAY), 21);
  assert.ok(Math.abs(urgency(task("x", { due: TODAY }), TODAY) - (8.8 + 1.95)) < 1e-9);
  assert.equal(urgency(task("x", { start: "2027-01-01", scheduled: "2026-12-01" }), TODAY), 3.95);
});

test("filters narrow by words, tag, priority and folder; a task with two tags is in both groups", () => {
  const web = task("Pick photos", { tags: ["#web", "#home/art"], path: "Projects/Web.md", priority: "high" });
  const bill = task("Pay the bill", { path: "Home.md" });
  const names = (part: Partial<typeof NO_FILTERS>) => applyFilters([web, bill], { ...NO_FILTERS, ...part }).map((item) => item.text);
  assert.deepEqual(names({ words: "PHOTO" }), ["Pick photos"]);
  assert.deepEqual(names({ words: "home" }), ["Pay the bill"]);
  assert.deepEqual(names({ tag: "home" }), ["Pick photos"]);
  assert.deepEqual(names({ priority: "none" }), ["Pay the bill"]);
  assert.deepEqual(names({ folder: "Projects" }), ["Pick photos"]);
  assert.deepEqual(groupTasks([web, bill], "tag", "due", TODAY).map(({ key }) => key), ["home/art", "web", "none"]);
  assert.equal(groupTitle("%%1%%High"), "High");
});

test("a card dropped on a quadrant sets the priority; a date is only asked for", () => {
  assert.deepEqual(quadrantDrop(task("x"), "do", TODAY), { priority: "high", date: true });
  assert.deepEqual(quadrantDrop(task("x", { priority: "highest", due: TODAY }), "delegate", TODAY), { priority: null, date: false });
  assert.deepEqual(quadrantDrop(task("x", { priority: "high" }), "schedule", TODAY), { date: false });
});

test("the month starts on Monday, and Saturday is the next one", () => {
  const days = monthDays(2026, 12);
  assert.deepEqual([days[0], days[1], days.length], ["2026-11-30", "2026-12-01", 42]);
  assert.equal(nextSaturday(TODAY), "2026-12-12");
  assert.equal(nextSaturday("2026-12-12"), "2026-12-19");
});

test("a link names an object by path, or by a name only one of them has", () => {
  const web = task("Web", { object: true, path: "Tasks/Web.md" });
  const twin = task("Twin", { object: true, path: "Tasks/Twin.md" });
  const other = task("Twin", { object: true, path: "Old/Twin.md" });
  const line = task("Line", { path: "Tasks/Line.md" });
  const find = (target: string) => linkedObject(target, [web, twin, other, line])?.path ?? null;
  assert.equal(find("tasks/web"), "Tasks/Web.md");
  assert.equal(find("Web"), "Tasks/Web.md");
  assert.equal(find("Twin"), null);
  assert.equal(find("Old/Twin.md"), "Old/Twin.md");
  assert.equal(find("Web#Part"), null);
  assert.equal(find("Line"), null);
});

test("the tag that marks tasks and the fields are left out of tag lists and note excerpts", () => {
  const tree = { tagged_notes: 3, tags: [
    { name: "task", notes: 2, total_notes: 2, children: [] }, { name: "web", notes: 1, total_notes: 1, children: [] }] } as never;
  assert.deepEqual(withoutTaskTag(tree, "#task").tags.map(({ name }) => name), ["web"]);
  assert.equal(withoutTaskTag(tree, "").tags.length, 2);
  assert.equal(withoutTaskWords("- [ ] Call Ada #task [due:: 2026-12-10] (priority:: high) today", "#task"), "- [ ] Call Ada today");
  assert.equal(withoutTaskWords("cut off #tasks #task/sub #task [due:: 2026-", "#task"), "cut off #tasks #task/sub");
  assert.equal(withoutTaskWords("Call [time:: 15:00] [due:: 2026-12-10], [time:: 2 hours]", "#task"), "Call, [time:: 2 hours]");
  assert.equal(withoutTaskWords("a [note:: kept] [[link]]", "#task"), "a [note:: kept] [[link]]");
});

test("a line that is one link stands as the task itself", () => {
  const link = { t: "wikilink", target: "Web", label: "Web", start: 2, end: 9 };
  const text = (value: string) => ({ t: "text", text: value, start: 0, end: 0 });
  assert.equal(soleLink([link] as never), true);
  assert.equal(soleLink([text(" "), link, text(" ^web1")] as never), true);
  assert.equal(soleLink([text("see "), link] as never), false);
  assert.equal(soleLink([link, link] as never), false);
});

test("units learn which of them are tasks, and only names with markup are parsed again", async () => {
  const source = "- [ ] One #task\n- [ ] Milk\n- [x] Read [[Plan]] #task\n  and more\n";
  const asked: string[] = [];
  const unit = (start: number, end: number) => ({ kind: "list_item", start, end, content_start: start + 6, content_end: end, inline: [] });
  const units = [unit(0, 15), unit(16, 26), unit(27, 62)] as never;
  const host = {
    noteTasks: async () => [
      { path: "A.md", start_byte: 0, end_byte: 15, line: 1, status: "open", text: "One", tags: [] },
      { path: "A.md", start_byte: 27, end_byte: 52, line: 3, status: "done", text: "Read [[Plan]]", tags: [] },
    ],
    blocks: async (text: string) => { asked.push(text); return [{ kind: "paragraph", inline: [{ t: "text", text: "drawn", start: 0, end: 5 }] }]; },
  } as never;
  const marked = await attachTasks(host, units, source, "A.md", "r1", "#task");
  assert.deepEqual(marked.map((item) => item.vaultTask?.text), ["One", undefined, "Read [[Plan]]"]);
  assert.equal(marked[2].vaultTask?.revision, "r1");
  assert.deepEqual(asked, ["Read [[Plan]]"]);
  assert.equal(marked[2].titleInline?.length, 1);
  assert.equal(await attachTasks(host, units, source, "A.md", "r1", null), units);
  const more = { ...marked[2], inline: [{ t: "text", text: "x", start: 33, end: 40 }, { t: "br", start: 52, end: 53 }, { t: "text", text: "and more", start: 54, end: 62 }] } as never;
  assert.deepEqual(continuation(more).map((node) => (node as { text?: string }).text), ["and more"]);
});

test("the lines under a task are read without their indentation and written back with it", () => {
  const line = "  - [ ] Call Ada [due:: 2026-12-24]";
  const raw = `${line}\n    Her number is new.\n    Ask about **tea**.\n\n`;
  assert.equal(taskDescription(raw, line.length), "Her number is new.\nAsk about **tea**.");
  assert.equal(withTaskDescription(raw, line.length, "Her number is new.\nAsk about **tea**."), raw);
  assert.equal(withTaskDescription(raw, line.length, "One\n\nTwo"), `${line}\n    One\n    Two\n\n`, "an empty line would end the task");
  assert.equal(withTaskDescription(raw, line.length, "  "), `${line}\n\n`);
  assert.equal(taskDescription(`${line}\n`, line.length), "");
  assert.equal(withTaskDescription(`${line}\n`, line.length, "New"), `${line}\n    New\n`);
  assert.equal(withTaskDescription("- [ ] Last", 10, "New"), "- [ ] Last\n  New");
  assert.equal(withTaskDescription("10. [ ] Tab\n\tOld", 11, "New"), "10. [ ] Tab\n\tNew", "the indentation it had");
});

test("a list shows the text under a task as plain words, without the tasks in it", () => {
  assert.equal(plainDetail("Use **grain 120**, see [[Notes/Plan|the plan]].\n\n- buy paper\n  - [ ] Ask Jan #task [priority:: high]\n1. sand"), "Use grain 120, see the plan. · buy paper · sand");
  assert.equal(plainDetail("- [x] Only a task"), "");
});

test("the number of open tasks is of the whole vault when only some are here", () => {
  const some = [{ status: "open" }, { status: "done" }] as unknown as Parameters<typeof openCount>[0];
  assert.equal(openCount(some), 1);
  assert.equal(openCount(some, { todo: 900_000, in_progress: 60_000, done: 5, cancelled: 1, overdue: 0, notes: 9 }), 960_000);
  assert.deepEqual([0, 7, 999, 1000, 960_000].map(badgeText), ["0", "7", "999", "1k+", "1k+"]);
});
