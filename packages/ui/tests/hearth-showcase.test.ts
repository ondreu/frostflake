import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runCard, type GuestNode } from "./fixtures/guest-dom.ts";
import { runGuest } from "./fixtures/artifact-guest.ts";
import { addCardGeometry, EMPTY_HEARTH } from "../src/hearth-grid.ts";
import { breathe, constellation, SHOWCASE_SOURCES, snowflake, snowGlobe, valley } from "../src/hearth-showcase-sources.ts";

const read = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
const button = (node: GuestNode, label: string | RegExp) => node.all((child) => child.tag === "button" && (typeof label === "string" ? [child.attrs["aria-label"], child.textContent].includes(label) : label.test(child.attrs["aria-label"] ?? "")))[0]!;
const moving = (node: GuestNode) => node.all((child) => "data-motion" in child.attrs).length;
const drawing = (node: GuestNode) => node.all((child) => child.tag === "path").map((path) => path.attrs.d).join();

test("Snowflake: the day gives the crystal, tasks and the daily note make it grow", async () => {
  let counts: { day: string; count: number }[] = [], notes: { day: string; token: string }[] = [];
  const opened: string[] = [], ranges: unknown[] = [];
  const query = { doneDays: async (range: unknown) => { ranges.push(range); return counts; }, dailyNotes: async () => notes };
  const run = (now: string) => runCard(snowflake, { query, action: { openNote: async ({ token }: { token: string }) => { opened.push(token); } } }, now);
  const plain = await run("2026-12-22T09:00:00"), same = await run("2026-12-22T21:00:00"), other = await run("2026-12-23T09:00:00");
  assert.equal(plain.get("words").textContent, "TodayFinish a task and it grows");
  assert.equal(drawing(plain.get("scene")), drawing(same.get("scene")));
  assert.notEqual(drawing(plain.get("scene")), drawing(other.get("scene")));
  assert.deepEqual({ ...ranges[0] as object }, { from: "2026-12-16", to: "2026-12-22" });
  const before = drawing(plain.get("scene")).length;
  counts = [{ day: "2026-12-22", count: 2 }, { day: "2026-12-20", count: 1 }]; notes = [{ day: "2026-12-20", token: "n20" }];
  await plain.refresh();
  assert.equal(plain.get("words").textContent, "Today2 tasks finished");
  assert.ok(drawing(plain.get("scene")).length > before, "it has grown");
  await button(plain.get("scene"), "Sunday, Dec 20, 1 task finished, daily note").fire();
  assert.equal(plain.get("words").textContent, "Sunday, Dec 201 task finished · daily noteOpen");
  assert.deepEqual(opened, []);
  await button(plain.get("words"), "Open daily note").fire();
  assert.deepEqual(opened, ["n20"]);
});

test("Snowflake goes on to the new day by itself, unless an older one was chosen", async () => {
  let now = "2026-12-22T23:59:00";
  const card = await runCard(snowflake, { query: { doneDays: async () => [], dailyNotes: async () => [] } }, () => now);
  now = "2026-12-23T00:00:30";
  await card.refresh();
  assert.match(card.get("words").textContent, /^Today/);
  await button(card.get("scene"), /^Monday, Dec 21/).fire();
  now = "2026-12-24T00:00:30";
  await card.refresh();
  assert.match(card.get("words").textContent, /^Monday, Dec 21/);
});

const task = (text: string, due = "2026-12-22") => ({ token: `t:${text}`, text, due, status: "open", note: { token: `n:${text}`, title: "Plan" } });
test("Valley: a window for each task, finished only by a press, and never more than it has houses", async () => {
  let tasks = [task("Late", "2026-12-21"), task("Now")];
  const toggled: string[] = [];
  const card = await runCard(valley, { query: { tasks: async () => tasks }, action: { toggleTask: async ({ token }: { token: string }) => { toggled.push(token); tasks = tasks.filter((entry) => entry.token !== token); } } });
  const lit = () => card.get("scene").part("spot").map((spot) => spot.attrs["aria-label"]);
  assert.deepEqual(lit().sort(), ["Late", "Now"]);
  assert.equal(card.get("words").textContent, "2 tasks for todayPress a lit window");
  await button(card.get("scene"), "Late").fire();
  assert.equal(card.get("words").textContent, "LateYesterday · PlanDoneOpen");
  await card.refresh();
  assert.match(card.get("words").textContent, /^Late/, "it stays chosen when the vault changes");
  assert.deepEqual(toggled, []);
  await button(card.get("words"), "Complete Late").fire();
  assert.deepEqual(toggled, ["t:Late"]);
  assert.deepEqual(lit(), ["Now"]);
  tasks = Array.from({ length: 30 }, (_, at) => task(`Task ${at}`));
  await card.refresh();
  assert.equal(lit().length, 7);
  assert.match(card.get("words").textContent, /^30 tasks for today/);
  tasks = [];
  await card.refresh();
  assert.equal(card.get("words").textContent, "All quietNothing is due today");
});

test("Valley follows the clock by itself, and does nothing in a hidden window", async () => {
  let now = "2026-12-22T12:00:00";
  const card = await runCard(valley, { query: { tasks: async () => [] } }, () => now), sky = () => card.get("scene").attrs["aria-label"];
  assert.equal(sky(), "A winter valley, by day");
  now = "2026-12-22T23:00:00";
  assert.ok(await card.tick() >= 600_000);
  assert.equal(sky(), "A winter valley, at night");
  for (let hour = 0; hour < 24; hour++) { now = `2026-06-${String(hour + 1).padStart(2, "0")}T${String(hour).padStart(2, "0")}:10:00`; await card.tick(); assert.doesNotMatch(JSON.stringify(card.get("scene").all(() => true).map((node) => node.attrs)), /NaN|undefined|Infinity/); }
  await card.hide(true);
  assert.equal(card.waiting(), 0);
  await card.refresh();
  assert.equal(card.waiting(), 0, "a change meanwhile starts no timer");
  await card.hide(false);
  assert.equal(card.waiting(), 1);
});

test("Constellation: the same notes give the same sky, a press shows the links of one", async () => {
  const notes = Array.from({ length: 50 }, (_, at) => ({ token: `t${at}`, title: `Note ${at}` })), opened: string[] = [];
  let asked: string[] = [];
  const query = { pinnedNotes: async () => [notes[3]], recentNotes: async () => notes.slice(0, 30), frequentNotes: async () => notes,
    noteLinks: async ({ tokens }: { tokens: string[] }) => { asked = tokens; return [{ from: "t3", to: "t0" }, { from: "t1", to: "t3" }]; } };
  const run = () => runCard(constellation, { query, action: { openNote: async ({ token }: { token: string }) => { opened.push(token); } } });
  const card = await run(), again = await run();
  assert.equal(asked.length, 40);
  assert.equal(new Set(asked).size, 40);
  assert.equal(card.get("scene").part("spot").length, 40);
  const places = (one: typeof card) => one.get("scene").part("spot").map((spot) => spot.attrs.style);
  assert.deepEqual(places(card), places(again));
  for (const style of places(card)) { const [, left, top] = /left: ([\d.]+)%; top: ([\d.]+)%/.exec(style!)!; assert.ok(+left! >= 5 && +left! <= 95 && +top! >= 5 && +top! <= 95, style); }
  await button(card.get("scene"), "Note 3, 2 links").fire();
  assert.equal(card.get("words").textContent, "Note 3Linked to 2 starsOpen");
  await button(card.get("words"), "Open Note 3").fire();
  assert.deepEqual(opened, ["t3"]);
  const empty = await runCard(constellation, { query: { pinnedNotes: async () => [], recentNotes: async () => [], frequentNotes: async () => [] } });
  assert.match(empty.get("words").textContent, /^Your own night sky/);
  assert.equal(empty.get("scene").part("spot").length, 0);
});

test("Snow globe: each shake finds the next old note, and an empty vault still snows", async () => {
  const skips: number[] = [];
  const card = await runCard(snowGlobe, { query: { resurfaceNote: async ({ skip }: { skip: number }) => { skips.push(skip); return skip < 2 ? { token: `t${skip}`, title: `Old ${skip}`, reason: "year" } : null; } } });
  assert.deepEqual(skips, [], "nothing is read before a press");
  const shake = async () => { await button(card.get("scene"), "Shake the snow globe").fire(); return card.tick(); };
  await shake();
  assert.equal(card.get("words").textContent, "Old 0A year ago todayOpen");
  await shake();
  assert.match(card.get("words").textContent, /^Old 1/);
  await shake();
  assert.match(card.get("words").textContent, /^Only snow this time/);
  assert.deepEqual(skips, [0, 1, 2]);
});

test("Breathe: six breaths of four and six seconds, then it stands still; a hidden window ends it", async () => {
  const card = await runCard(breathe, {});
  const voice = () => card.get("scene").part("title")[0]!.textContent, still = moving(card.get("scene"));
  await button(card.get("words"), "Start").fire();
  const heard: string[] = [], waited: number[] = [];
  for (let step = 0; step < 12; step++) { heard.push(voice()); assert.equal(moving(card.get("scene")), still + 2); waited.push(await card.tick()); }
  assert.deepEqual(heard, Array.from({ length: 12 }, (_, at) => at % 2 ? "Breathe out" : "Breathe in"));
  assert.equal(waited.reduce((sum, each) => sum + each, 0), 60_000);
  assert.equal(card.waiting(), 0);
  assert.equal(moving(card.get("scene")), still);
  assert.match(card.get("words").textContent, /That was a minute.*Again$/);
  await button(card.get("words"), "Again").fire();
  await card.hide(true);
  assert.equal(card.waiting(), 0);
  assert.match(card.get("words").textContent, /^One calm minute/);
});

test("a picture names few movements, all of them known, and no more than the app runs", async () => {
  const known = /const MOTIONS = new Set\(\(\s*"([^"]+)" \+\s*"([^"]+)"/.exec(read("artifact-dom.tsx"))!.slice(1).join("").split(" ");
  const css = read("artifact-motion.css");
  for (const name of known) assert.match(css, new RegExp(`\\[data-moves="${name}"\\] \\{ --moves: motion-${name}; \\}`), name);
  for (const body of css.matchAll(/@keyframes motion-\w+ \{([\s\S]*?)\n?\}\n/g)) for (const [, property] of body[1]!.matchAll(/([\w-]+): (?!var)/g)) assert.ok(["translate", "rotate", "scale", "opacity", "animation-timing-function"].includes(property!), property);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \[data-moves\] \{ animation: none !important/);
  const query = { doneDays: async () => [], dailyNotes: async () => [], tasks: async () => Array.from({ length: 7 }, (_, at) => task(`T${at}`)), resurfaceNote: async () => null,
    pinnedNotes: async () => [], recentNotes: async () => Array.from({ length: 40 }, (_, at) => ({ token: `t${at}`, title: `N${at}` })), frequentNotes: async () => [], noteLinks: async () => [] };
  for (const [id, source] of Object.entries(SHOWCASE_SOURCES)) {
    const card = await runCard(source, { query }, "2026-12-22T23:00:00"), scene = card.get("scene");
    for (const label of ["Shake the snow globe", "Start one calm minute"]) await button(scene, label)?.fire();
    for (const node of scene.all((child) => "data-motion" in child.attrs)) assert.ok(known.includes(node.attrs["data-motion"]!), `${id}: ${node.attrs["data-motion"]}`);
    assert.ok(moving(scene) > 0 && moving(scene) <= 80, `${id}: ${moving(scene)}`);
  }
});

test("a page sets the time of a movement, never the movement itself", () => {
  const own = new RegExp(/A name of this artifact's own[^\n]*\n\s*if \(\/(.+?)\/\.test\(name\)/.exec(read("artifact-dom.tsx"))![1]!);
  assert.ok(own.test("--motion-time") && own.test("--moves-of-mine"));
  assert.equal(own.test("--moves"), false);
});

test("a page is told when its window is hidden, and a listener is no reason to stop it", async () => {
  const guest = await runGuest(`const box = document.getElementById("app");
    document.addEventListener("visibilitychange", () => { box.textContent = document.hidden + " " + document.visibilityState; });`);
  await guest.send("root", "visibilitychange", { value: "hidden", gesture: false });
  assert.equal(guest.error, null);
  assert.equal(guest.text(), "true hidden");
  await guest.send("root", "visibilitychange", { value: "visible", gesture: false });
  assert.equal(guest.text(), "false visible");
});

test("a picture card starts a little higher than the others", () => {
  const height = (template: string) => JSON.stringify(addCardGeometry(EMPTY_HEARTH, { id: "x", title: "X", template } as never));
  assert.match(height("valley"), /"h":5/);
  assert.match(height("tasks"), /"h":4/);
});
