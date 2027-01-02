import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runCard, type GuestNode } from "./fixtures/guest-dom.ts";
import { focusTimer, list, lookBack, month, pinnedNotes, selectedNote, thisWeek, worldClock } from "../src/hearth-card-sources.ts";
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

test("a link in a task is a link by its name, which opens its note, on every card with tasks", async () => {
  const words = [{ text: "Ask " }, { text: "Eva", token: "l1" }, { text: " about it" }], opened: string[] = [];
  const linked = { ...task("Ask [[People/Eva|Eva]] about it", "2026-12-22"), words };
  const action = { openNote: async ({ token }: { token: string }) => { opened.push(token); } };
  const query = { tasks: async () => [linked], dailyNotes: async () => [], dueDays: async () => [],
    checkboxes: async () => ({ token: "n", title: "List", open: 1, done: 0, items: [{ token: "c", text: linked.text, words, done: false }] }) };
  for (const [name, source] of [["tasks", seed("tasks")], ["week", thisWeek], ["month", month], ["list", list]]) {
    const card = await runCard(source!, { query, action }), rows = card.get("rows");
    assert.equal(rows.part("title")[0]!.textContent, "Ask Eva about it", name);
    assert.ok(button(rows, name === "list" ? "Tick Ask Eva about it" : "Complete Ask Eva about it"), name);
    await button(rows, "Open Eva").fire();
  }
  assert.deepEqual(opened, ["l1", "l1", "l1", "l1"]);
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

/** The card's own records, as the host keeps them. */
function records() {
  let kept: { id: string; v: any }[] = [], refuse = false;
  return { refuse: (yes: boolean) => { refuse = yes; }, value: () => kept[0]?.v, state: {
    get: async () => kept,
    replace: async (values: any[]) => { if (refuse) throw new Error("state_conflict"); kept = JSON.parse(JSON.stringify(values)).map((value: any) => value.id ? value : { id: "r1", v: value }); return { records: kept }; },
  } };
}

test("Month shows whole months from Monday, marks days and lists the chosen one", async () => {
  const asked: any[] = [], queries: string[] = [];
  const card = await runCard(month, { query: {
    dailyNotes: async (range: unknown) => { asked.push(range); return [{ day: "2026-12-21", token: "d" }]; },
    dueDays: async () => [{ day: "2026-12-21", count: 1 }, { day: "2026-12-24", count: 60 }],
    tasks: async ({ query }: { query: string }) => { queries.push(query); return query.endsWith("2026-12-21") ? [task("Late", "2026-12-21")] : []; },
  } });
  const days = () => card.get("days").part("day");
  assert.equal(days().length, 31);
  assert.equal(days()[0].attrs.style, "grid-column-start: 2", "December 1, 2026 is a Tuesday");
  assert.equal(days()[21].attrs["aria-current"], "date");
  assert.equal(days()[23].attrs["aria-label"], "Thursday, December 24, 60 tasks");
  assert.equal(card.get("status").textContent, "Nothing on today.");
  await days()[20].fire();
  assert.match(card.get("rows").textContent, /^Daily noteLate/);
  await card.get("after").fire();
  assert.equal(card.get("range").textContent, "January 2027");
  await card.get("after").fire();
  assert.equal(days().length, 28);
  await card.get("before").fire(); await card.get("before").fire();
  assert.equal(queries.at(-1), "not done\ndue on 2026-12-22", "back in this month it is today again");
  assert.deepEqual({ ...asked.at(-1) }, { from: "2026-12-01", to: "2026-12-31" });
});

test("List shows what is open, ticks and adds only on a press, and keeps the words when adding fails", async () => {
  const calls: unknown[] = [];
  let items = [{ token: "m", text: "Milk", done: false }, { token: "b", text: "Bread", done: true }], fail = true, chosen = true;
  const card = await runCard(list, {
    query: { checkboxes: async () => chosen ? { token: "n", title: "Shopping", open: items.filter((item) => !item.done).length, done: items.filter((item) => item.done).length, items } : null },
    action: { toggleTask: async ({ token }: { token: string }) => { calls.push(token); items = items.map((item) => item.token === token ? { ...item, done: !item.done } : item); },
      appendNote: async (args: { token: string; line: string }) => { if (fail) throw new Error("The note changed."); calls.push({ ...args }); } },
  });
  assert.equal(card.get("rows").textContent, "Milk");
  await card.get("ticked").fire();
  assert.equal(card.get("rows").textContent, "MilkBread");
  await card.refresh();
  assert.deepEqual(calls, []);
  await button(card.get("rows"), "Tick Milk").fire();
  assert.deepEqual(calls, ["m"]);
  assert.equal(card.get("status").textContent, "All ticked.");
  card.get("line").value = " Eggs ";
  await card.get("line").fire("submit");
  assert.equal(card.get("line").value, " Eggs ");
  fail = false;
  await card.get("add").fire();
  assert.deepEqual(calls.at(-1), { token: "n", line: "- [ ] Eggs" });
  assert.equal(card.get("line").value, "");
  chosen = false;
  await card.refresh();
  assert.match(card.get("status").textContent, /Choose note/);
  assert.ok(card.get("entry").hidden && card.get("actions").hidden);
});

test("Focus timer keeps the time it ends, so nothing is lost while it is closed", async () => {
  let now = "2026-12-22T09:00:00";
  const kept = records(), open = () => runCard(focusTimer, { state: kept.state }, () => now);
  let card = await open();
  assert.equal(card.get("left").textContent, "25:00");
  assert.equal(card.waiting(), 0, "nothing ticks before Start");
  await card.get("go").fire();
  assert.equal(card.get("go").textContent, "Pause");
  now = "2026-12-22T09:00:01";
  assert.equal(await card.tick(), 1000);
  assert.equal(card.get("left").textContent, "24:59");
  now = "2026-12-22T09:10:00";
  await card.get("go").fire();
  assert.equal(card.get("left").textContent, "15:00");
  assert.equal(card.waiting(), 0, "nothing ticks while paused");
  now = "2026-12-22T10:00:00";
  await card.get("go").fire();
  now = "2026-12-22T10:20:00";
  card = await open();
  assert.equal(card.get("phase").textContent, "Well done. Time for a break.");
  assert.equal(card.get("left").textContent, "05:00");
  assert.equal(card.get("count").textContent, "1 session finished today");
  await card.get("go").fire();
  assert.equal(card.get("phase").textContent, "Break");
  assert.equal(card.get("count").textContent, "1 session finished today");
  now = "2026-12-22T10:26:00";
  await card.tick();
  assert.equal(card.get("phase").textContent, "The break is over.");
  now = "2026-12-23T08:00:00";
  await card.refresh();
  assert.equal(card.get("phase").textContent, "Focus");
  assert.equal(card.get("count").textContent, "");
  assert.ok(card.get("stop").hidden);
  kept.refuse(true);
  await card.get("go").fire();
  assert.match(card.get("status").textContent, /another window/);
  assert.equal(card.get("go").textContent, "Start", "what was not saved does not run");
});

test("Clock tells the time, the week and other cities, and asks nobody but the device", async () => {
  const kept = records();
  const here = -new Date("2026-12-22T09:00:00").getTimezoneOffset();
  const card = await runCard(worldClock, { state: kept.state, host: { canWrite: async () => true,
    clock: async ({ zones }: { zones: string[] }) => ({ hour12: false, offsets: Object.fromEntries(zones.map((zone) => [zone, zone === "Gone/Zone" ? null : here + 930])) }),
    cities: async ({ text }: { text: string }) => text === "tok" ? [{ name: "Tokyo", zone: "Asia/Tokyo" }] : [],
  } });
  assert.equal(card.get("time").textContent, "09:00");
  assert.equal(card.get("day").textContent, "Tuesday, December 22");
  assert.equal(card.get("week").textContent, "Week 52");
  await card.get("edit").fire();
  card.get("city").value = "tok";
  await card.get("city").fire("input");
  await button(card.get("found"), "Tokyo").fire();
  assert.deepEqual(kept.value(), { cities: [{ name: "Tokyo", zone: "Asia/Tokyo" }] });
  assert.match(card.get("rows").textContent, /^Tokyo15 h 30 min ahead, tomorrow00:30/);
  assert.ok((await card.tick()) <= 60_020, "it looks again at the next minute");
  await button(card.get("rows"), "Remove Tokyo").fire();
  assert.deepEqual(kept.value(), { cities: [] });
  for (const [now, week] of [["2027-01-01T12:00:00", 53], ["2027-01-04T12:00:00", 1], ["2024-12-30T12:00:00", 1], ["2026-06-15T12:00:00", 25]] as const) {
    assert.equal((await runCard(worldClock, { state: kept.state, host: { clock: async () => ({ hour12: true, offsets: {} }) } }, now)).get("week").textContent, `Week ${week}`, now);
  }
});
