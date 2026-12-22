import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runCard, type GuestNode } from "./fixtures/guest-dom.ts";
import { lookBack, pinnedNotes, selectedNote, thisWeek } from "../src/hearth-card-sources.ts";
import { habitSource } from "../src/hearth-habit-template.ts";

const seed = (name: string) => readFileSync(new URL(`../../../crates/pkm-core/src/hearth_templates/${name}.html`, import.meta.url), "utf8");
const task = (text: string, due?: string, status = "open") => ({ token: text, text, due, status, note: { token: `n:${text}`, title: "Plan" } });
const button = (node: GuestNode, label: string) => node.all((child) => child.attrs["aria-label"] === label || child.textContent === label)[0];

test("Tasks loads by itself, and its views keep overdue work under Today", async () => {
  const queries: string[] = [];
  const card = await runCard(seed("tasks"), { query: { tasks: async ({ query }: { query: string }) => { queries.push(query); return []; } } });
  assert.equal(card.get("card").attrs["aria-busy"], "false");
  for (const view of ["today", "upcoming", "done"]) await card.get(view).fire();
  assert.deepEqual(queries, ["not done\nsort by due asc", "not done\ndue on or before today\nsort by due asc",
    "not done\ndue after today\nsort by due asc", "done\nsort by done desc"]);
  assert.equal(card.get("done").attrs["aria-pressed"], "true");
  assert.equal(card.get("all").attrs["aria-pressed"], "false");
});

test("Tasks shows eight rows, names late dates and completes only on a press", async () => {
  const toggled: string[] = [];
  const tasks = [task("Late", "2026-12-20"), task("Now", "2026-12-22"), task("Next", "2026-12-23"), ...Array.from({ length: 7 }, (_, at) => task(`More ${at}`))];
  const card = await runCard(seed("tasks"), { query: { tasks: async () => tasks },
    action: { toggleTask: async ({ token }: { token: string }) => { toggled.push(token); }, openTasks: async () => ({}) } });
  const rows = card.get("rows");
  assert.equal(rows.childNodes.length, 8);
  assert.equal(card.get("more").textContent, "Open all 10 in Tasks");
  assert.deepEqual(rows.part("meta").slice(0, 3).map((meta) => meta.childNodes[0].textContent), ["Dec 20", "Today", "Tomorrow"]);
  assert.equal(rows.part("meta")[0].childNodes[0].attrs["data-tone"], "late");
  await card.refresh();
  assert.deepEqual(toggled, [], "loading and refreshing never write");
  await button(rows, "Complete Late").fire();
  assert.deepEqual(toggled, ["Late"]);
});

test("a slow answer for an old view never replaces the new one", async () => {
  let release: (value: unknown[]) => void = () => {};
  const card = await runCard(seed("notes"), { query: {
    recentNotes: () => new Promise((resolve) => { release = resolve; }),
    frequentNotes: async () => [{ token: "f", title: "Often" }],
  } });
  await card.get("frequent").fire();
  release([{ token: "r", title: "Recent" }]);
  await card.refresh();
  assert.equal(card.get("rows").textContent, "Often");
});

test("Daily note shows the day, never creates by itself, and clears the line only after it is saved", async () => {
  const calls: string[] = [];
  let day = "2026-12-22", fail = true;
  const card = await runCard(seed("daily-note"), {
    query: { dailyNote: async () => ({ exists: day === "2026-12-22", day, token: "d" }), notePreview: async () => ({ title: day, text: "Coffee" }) },
    action: { createDaily: async () => { calls.push("create"); }, openDaily: async () => { calls.push("open"); },
      appendDaily: async ({ line }: { line: string }) => { if (fail) throw new Error("The note changed."); calls.push(line); } },
  });
  assert.equal(card.get("number").textContent, "22");
  assert.equal(card.get("preview").textContent, "Coffee");
  day = "2026-12-23";
  await card.refresh();
  assert.equal(card.get("number").textContent, "23", "a new day replaces the old one");
  assert.equal(card.get("open").textContent, "Create");
  assert.deepEqual(calls, [], "refreshing creates nothing");
  card.get("line").value = "Buy bread";
  await card.get("line").fire("submit");
  assert.equal(card.get("line").value, "Buy bread");
  assert.equal(card.get("status").textContent, "The note changed.");
  fail = false;
  await card.get("add").fire();
  assert.equal(card.get("line").value, "");
  await card.get("open").fire();
  assert.deepEqual(calls, ["Buy bread", "create"]);
});

test("Quick capture and the daily line disappear in a read-only vault", async () => {
  const host = { canWrite: async () => false };
  const capture = await runCard(seed("quick-capture"), { host });
  assert.ok(capture.get("capture-text").hidden && capture.get("capture").hidden);
  assert.equal(capture.get("status").textContent, "This vault is read-only.");
  const daily = await runCard(seed("daily-note"), { host, query: { dailyNote: async () => ({ exists: false, day: "2026-12-22" }) } });
  assert.ok(daily.get("entry").hidden && daily.get("open").hidden);
});

test("This week starts on Monday, marks days and lists the chosen day", async () => {
  const asked: unknown[] = [];
  const card = await runCard(thisWeek, { query: {
    dailyNotes: async (range: unknown) => { asked.push(range); return [{ day: "2026-12-21", token: "d", title: "x" }]; },
    tasks: async () => [task("Late", "2026-12-21"), task("Now", "2026-12-22")],
  } });
  assert.deepEqual(JSON.parse(JSON.stringify(asked)), [{ from: "2026-12-21", to: "2026-12-27" }]);
  const days = card.get("days").childNodes;
  assert.equal(days[1].attrs["aria-current"], "date");
  assert.equal(days[0].attrs["aria-label"], "Monday, December 21, 1 task, daily note");
  assert.match(card.get("rows").textContent, /^Now/);
  await days[0].fire();
  assert.match(card.get("rows").textContent, /^Daily noteLate/);
  await card.get("after").fire();
  assert.equal(card.get("range").textContent, "Dec 28 – Jan 3");
});

test("Habits count a streak through yesterday and tick one day at a time", async () => {
  const rows: Record<string, Record<string, unknown>> = { "2026-12-21": { read: true }, "2026-12-20": { read: "true" }, "2026-12-18": { read: true } };
  const writes: unknown[] = [];
  const card = await runCard(habitSource({ target: "daily", habits: [{ key: "read", label: "Read" }] }), {
    query: { dailyProperties: async () => rows },
    action: { setDailyProperty: async (args: { day: string; key: string; value: boolean }) => { writes.push({ ...args }); rows[args.day] = { [args.key]: args.value }; } },
  });
  assert.equal(card.get("rows").part("streak")[0].textContent, "Streak: 2 days");
  assert.equal(card.get("rows").part("tick").length, 7);
  await button(card.get("rows"), "Tick Read, 2026-12-22").fire();
  assert.deepEqual(writes, [{ day: "2026-12-22", key: "read", value: true }]);
  assert.equal(card.get("rows").part("streak")[0].textContent, "Streak: 3 days");
});

test("Note, Pinned notes and Look back say what to do when there is nothing to show", async () => {
  const none = { query: { selectedNote: async () => null, pinnedNotes: async () => [], resurfaceNote: async () => null } };
  for (const [source, text] of [[selectedNote, /Pick a note/], [pinnedNotes, /Pin a note/], [lookBack, /Older notes/]] as const) {
    assert.match((await runCard(source, none)).get("status").textContent, text);
  }
});

test("Look back walks to the next note", async () => {
  const card = await runCard(lookBack, { query: {
    resurfaceNote: async ({ skip }: { skip: number }) => ({ token: String(skip), title: `Note ${skip}`, reason: skip ? null : "year", total: 3 }),
    notePreview: async () => ({ title: "", text: "First lines" }),
  } });
  assert.equal(card.get("reason").textContent, "A year ago today");
  await card.get("another").fire();
  assert.equal(card.get("title").textContent, "Note 1");
  assert.equal(card.get("reason").textContent, "From your notes");
});
