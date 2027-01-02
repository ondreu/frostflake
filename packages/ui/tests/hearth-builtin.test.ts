import { simpleReader } from "./fixtures/simple-reader.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import test from "node:test";
import type { NoteHost, VaultTask } from "../src/host.ts";
import { createArtifactBridge } from "../src/artifact-bridge.ts";
import { parseVaultManifest } from "../src/artifact-vault-api.ts";
import { builtInAccess, builtInMay } from "../src/hearth-builtin-access.ts";
import { FIRST_HABITS, habitKeys, habitSource, readHabitSetup, type HabitSetup } from "../src/hearth-habit-template.ts";

register(new URL("./fixtures/raw-loader.mjs", import.meta.url), import.meta.url);
const { HEARTH_TEMPLATES, SHOWCASE_TEMPLATES, getHearthTemplate, isLateTemplate, isTrustedHearthTemplate, loadHearthTemplate, normalizeHearthTemplateSource } = await import("../src/hearth-templates.ts");
// Before anything loads them.
const early = SHOWCASE_TEMPLATES.map(({ id }) => [id, isLateTemplate(id), getHearthTemplate(id), isTrustedHearthTemplate(id, "")]);
await loadHearthTemplate("valley");
const SHIPPED = [...HEARTH_TEMPLATES, ...SHOWCASE_TEMPLATES.map(({ id }) => getHearthTemplate(id)!)];
const read = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");

test("the built-in cards are few, named once and each trusted only as shipped", () => {
  assert.ok(HEARTH_TEMPLATES.length <= 13 && SHOWCASE_TEMPLATES.length <= 6);
  assert.equal(new Set(SHIPPED.map(({ id }) => id)).size, SHIPPED.length);
  for (const { id, source } of [...SHIPPED, getHearthTemplate("habit-csv")!]) {
    assert.ok(isTrustedHearthTemplate(id, source), id);
    assert.equal(isTrustedHearthTemplate(id, source.replace("let turn = 0;", "let turn = 1;")), false, `${id}: one changed byte ends the trust`);
    assert.equal(isTrustedHearthTemplate(id === "tasks" ? "notes" : "tasks", source), false, `${id} is not another card`);
  }
});

test("the source of a picture card is a file of its own, and no such card is trusted before it is there", () => {
  for (const [id, late, template, trusted] of early) assert.deepEqual([late, template, trusted], [true, undefined, false], String(id));
  for (const { id } of SHOWCASE_TEMPLATES) assert.equal(isLateTemplate(id), false, id);
  assert.equal(isLateTemplate("tasks"), false);
  assert.equal(isLateTemplate(undefined), false);
  assert.doesNotMatch(read("hearth-templates.ts"), /^import .*hearth-showcase-sources/m);
  for (const file of ["artifact-grants.ts", "ai-artifact-check.tsx"]) assert.match(read(file), /await loadHearthTemplate\(card\.template\)/, `${file} waits for it before it asks whether a card is trusted`);
});

test("the picture cards and their previews are drawn with the theme and bring no colour of their own", () => {
  const css = read("hearth-library.css").split("\n").filter((line) => line.startsWith(".hearth-preview")).join("\n") + read("artifact-motion.css") + read("hearth-previews.tsx");
  for (const [name, text] of [...SHOWCASE_TEMPLATES.map(({ id }) => [id, getHearthTemplate(id)!.source]), ["previews", css]]) {
    assert.doesNotMatch(text!, /#[0-9a-f]{3,8}\b(?=[";,\s)])|\b(?:rgba?|hsla?|oklch)\(|\b(?:white|black)\b(?!-)/i, name);
    const used = new Set([...text!.matchAll(/var\(--color-([\w-]+)/g)].map((match) => match[1]!));
    for (const token of used) assert.ok(["text", "surface", "accent", "focus"].includes(token), `${name} uses --color-${token}`);
  }
});

test("a built-in card may do exactly what its own code asks for", () => {
  const names: Record<string, string> = { completeTask: "toggle-task" };
  const dash = (name: string) => names[name] ?? name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  for (const { id, source } of [...SHIPPED, getHearthTemplate("habit-csv")!]) {
    const used = new Set([...source.matchAll(/frostflake\.(query|action)\.(\w+)/g)].map(([, type, name]) => `vault:${type}:${dash(name)}`));
    // One Habits program serves both places; its setup decides which half runs.
    if (id.startsWith("habit")) for (const name of [...used]) if (/csv/.test(name) !== (id === "habit-csv")) used.delete(name);
    const allowed = new Set<string>(builtInAccess(id));
    for (const name of used) if (name !== "vault:action:open-note") assert.ok(allowed.has(name), `${id} uses ${name}`);
    for (const name of allowed) if (name !== "vault:action:open-note") assert.ok(used.has(name), `${id} never uses ${name}`);
  }
});

test("built-in access needs trusted code and the run permission, and never covers more", () => {
  assert.equal(builtInMay("tasks", true, true, "vault:query:tasks"), true);
  assert.equal(builtInMay("tasks", false, true, "vault:query:tasks"), false);
  assert.equal(builtInMay("tasks", true, false, "vault:query:tasks"), false);
  assert.equal(builtInMay("tasks", true, true, "vault:query:search"), false);
  assert.equal(builtInMay("tasks", true, true, "network:example.com"), false);
  assert.equal(builtInMay("constructor", true, true, "vault:query:tasks"), false);
  assert.equal(builtInMay(undefined, true, true, "vault:query:tasks"), false);
  assert.match(read("artifact-view.tsx"), /capability !== "run" && builtInMay\(templateId, templateTrusted, permitted\("run"\), capability, bridgeInputs\.current\.selectedNotePath\)/);
});

test("a List may add to the one note chosen for it, and to no other", () => {
  assert.equal(builtInMay("list", true, true, "vault:action:append-note:Lists/Shopping.md", "Lists/Shopping.md"), true);
  assert.equal(builtInMay("list", true, true, "vault:action:append-note:Diary.md", "Lists/Shopping.md"), false);
  assert.equal(builtInMay("list", true, true, "vault:action:append-note:Lists/Shopping.md"), false);
  assert.equal(builtInMay("list", false, true, "vault:action:append-note:Lists/Shopping.md", "Lists/Shopping.md"), false);
  assert.equal(builtInMay("tasks", true, true, "vault:action:append-note:Lists/Shopping.md", "Lists/Shopping.md"), false);
  assert.match(read("hearth.tsx"), /card\.template === "list" \? undefined : props\.selectedNotePath/, "without a chosen note it never takes the open one");
});

test("a card that was refused does not ask again by itself", () => {
  const view = read("artifact-view.tsx");
  // A new press may ask again; the calls of the same press may not.
  assert.match(view, /if \(request\.gesture && !\(request\.event && forgiven\.current\.has\(request\.event\)\)\) \{\s*refused\.current\.clear\(\);/);
  assert.match(view, /if \(refused\.current\.has\(capability\)\) return false;/);
  assert.match(view, /if \(refused\.current\.has\("vault"\)\) return false;/);
});

test("habit names become safe, unique property names", () => {
  assert.deepEqual(habitKeys(["Číst  knihu", "date", "10 000 steps", "Číst knihu!", "číst KNIHU", " ", "水"]).map(({ key }) => key),
    ["cist-knihu", "habit-date", "habit-10-000-steps", "cist-knihu-2", "habit"]);
  assert.equal(habitKeys(Array.from({ length: 20 }, (_, at) => `Habit ${at}`)).length, 7);
});

test("a Habits card is trusted only for a setup the app could have made", () => {
  const setup: HabitSetup = { target: "daily", habits: habitKeys(["Read </script><script>alert(1)", "Run"]) };
  const source = habitSource(setup);
  assert.equal(source.match(/<\/script>/g)!.length, 2, "a name cannot close the script");
  assert.deepEqual(readHabitSetup(source), setup);
  assert.ok(isTrustedHearthTemplate("habit", source));
  assert.equal(isTrustedHearthTemplate("habit-csv", source), false);
  assert.equal(readHabitSetup(source.replace("await load();\n  } catch", "await load(); frostflake.action.openTasks({});\n  } catch")), null);
  assert.equal(readHabitSetup(source.replace('"keys":["read', '"keys":["title","read')), null, "a wider scope is not the built-in card");
  const csv = habitSource({ target: "csv", path: "Attachments/habits 1.csv", habits: setup.habits });
  assert.ok(isTrustedHearthTemplate("habit-csv", csv));
  assert.equal(parseVaultManifest(csv)?.capabilities[0].scope.type, "csv-file");
});

test("a Habits setup is accepted only when the setup form or the shipped default could make it", () => {
  const made = habitKeys(["Read", "Drink water", "date", "Read"]);
  for (const setup of [
    { target: "daily", habits: made },
    { target: "csv", path: "Attachments/habits.csv", habits: made },
    { target: "csv", path: "Attachments/habits 1.csv", habits: made },
    { target: "csv", path: "Attachments/habits 12.csv", habits: made },
    { target: "daily", habits: FIRST_HABITS },
    { target: "csv", path: "Attachments/habits.csv", habits: FIRST_HABITS },
  ] as HabitSetup[]) {
    const source = habitSource(setup);
    assert.deepEqual(readHabitSetup(source), setup, JSON.stringify(setup));
    assert.equal(isTrustedHearthTemplate(setup.target === "daily" ? "habit" : "habit-csv", source), true, JSON.stringify(setup));
  }
  for (const setup of [
    { target: "daily", habits: [{ key: "tags", label: "Tags" }] },
    { target: "daily", habits: [{ key: "secret", label: "Read" }] },
    { target: "daily", habits: [{ key: "read", label: "Read" }, { key: "read", label: "Run" }] },
    { target: "csv", path: "Attachments/budget.csv", habits: habitKeys(["Read"]) },
    { target: "csv", path: "Attachments/habits-2.csv", habits: habitKeys(["Read"]) },
  ] as HabitSetup[]) {
    const source = habitSource(setup);
    assert.equal(readHabitSetup(source), null, JSON.stringify(setup));
    assert.equal(isTrustedHearthTemplate(setup.target === "daily" ? "habit" : "habit-csv", source), false, JSON.stringify(setup));
  }
});

test("Habits asks for at most 90 days, so a long-kept vault still fits the query", () => {
  assert.match(habitSource({ target: "daily", habits: habitKeys(["Read"]) }), /const SPAN = 90;/);
});

test("untouched earlier built-in cards show the current one; an edited card is never replaced", () => {
  const edited = getHearthTemplate("tasks")!.source.replace("Enjoy it.", "Well done.");
  assert.equal(normalizeHearthTemplateSource("tasks", edited), edited);
  const earlier = readFileSync(new URL("./fixtures/hearth-notes-20261215.html", import.meta.url), "utf8");
  assert.equal(normalizeHearthTemplateSource("notes", earlier), getHearthTemplate("notes")!.source);
  assert.equal(normalizeHearthTemplateSource("notes", earlier.replace("Load notes", "Load my notes")).includes("Load my notes"), true);
  // Saved before tasks showed their links (January 2, 2027).
  const tasks = readFileSync(new URL("./fixtures/hearth-tasks-20261225.html", import.meta.url), "utf8");
  assert.ok(isTrustedHearthTemplate("tasks", tasks));
  assert.equal(normalizeHearthTemplateSource("tasks", tasks), getHearthTemplate("tasks")!.source);
});

const base = { artifactId: "card", contentHash: "hash", vaultKey: "vault", canWrite: () => true, hasPermission: () => true, approveAction: async () => true };
const ask = (bridge: ReturnType<typeof createArtifactBridge>, name: string, args: unknown = {}, type: "query" | "action" = "query", trustedGesture = false) =>
  bridge.dispatch({ type, name, args } as never, { trustedGesture });

test("completing a repeating task from a card keeps its next occurrence, and Undo restores the note", async () => {
  const before = "- [ ] Water plants 🔁 every week\n", after = "- [x] Water plants 🔁 every week ✅ 2026-12-22\n- [ ] Water plants 🔁 every week 📅 2026-12-29\n";
  const task: VaultTask = { path: "Home.md", revision: "r1", line: 0, start_byte: 0, end_byte: new TextEncoder().encode(before).length, status: "open", text: "Water plants", tags: [] } as never;
  let source = before, revision = 1;
  const undos: { run: () => Promise<unknown>; action: string }[] = [];
  const host: Partial<NoteHost> = {
    queryTasks: async () => ({ tasks: [task] }), capabilities: async () => ({ write: true, batch: true, recover: true, search: true }),
    readNote: async (path) => ({ path, source, revision: `r${revision}` }),
    planTaskEdit: async () => { throw new Error("must use the shared completion"); },
    planTaskCompletion: async () => ({ startByte: 0, endByte: new TextEncoder().encode(before).length - 1,
      replacement: "- [x] Water plants 🔁 every week ✅ 2026-12-22", nextLine: "- [ ] Water plants 🔁 every week 📅 2026-12-29" }) as never,
    editNote: async ({ path, revision: expected, patches }) => {
      assert.equal(expected, `r${revision}`);
      const bytes = Buffer.from(source), [patch] = patches;
      source = Buffer.concat([bytes.subarray(0, patch.startByte), Buffer.from(patch.replacement), bytes.subarray(patch.endByte)]).toString();
      return { path, source, revision: `r${++revision}` };
    },
  };
  const bridge = createArtifactBridge({ ...base, host: host as NoteHost, today: () => "2026-12-22", onUndoAvailable: (run, action) => undos.push({ run, action }) });
  const rows = await ask(bridge, "tasks", { query: "not done" });
  assert.ok(rows.ok);
  const [{ token }] = rows.data as { token: string }[];
  assert.equal((await ask(bridge, "toggle-task", { token }, "action")).ok, false, "no write without a press");
  assert.equal(source, before);
  const saved = await ask(bridge, "toggle-task", { token }, "action", true);
  assert.ok(saved.ok, JSON.stringify(saved));
  assert.equal(source, after);
  assert.equal(undos[0].action, "toggle-task");
  await undos[0].run();
  assert.equal(source, before);
});

test("daily notes, previews and older notes come from host tokens only", async () => {
  const daily = (date: string) => ({ date, path: `Daily/${date}.md` });
  const paths = ["Daily/2025-12-22.md", "Daily/2026-12-15.md", "Daily/2026-12-21.md", "Ideas/Garden.md", "Recent.md", "Templates/Week.md", ".private/Hidden.md"];
  const host: Partial<NoteHost> = {
    listPaths: async () => paths, listDailyNotes: async () => ({ notes: [daily("2026-12-21"), daily("2026-12-15"), daily("2025-12-22"), daily("2024-01-01")] }) as never,
    readNote: async (path) => ({ path, source: "---\nkey: value\n---\nHello", revision: "r" }),
  };
  const bridge = createArtifactBridge({ ...base, host: { ...simpleReader, ...host } as unknown as NoteHost, today: () => "2026-12-22", recentNotes: async () => [{ path: "Recent.md", title: "Recent" }] });
  const week = await ask(bridge, "daily-notes", { from: "2026-12-21", to: "2026-12-27" });
  assert.ok(week.ok);
  const [day, ...rest] = week.data as { day: string; token: string }[];
  assert.equal(day.day, "2026-12-21");
  assert.equal(rest.length, 0);
  assert.equal(JSON.stringify(week.data).includes("Daily/"), false, "no path leaves the host");
  assert.equal((await ask(bridge, "daily-notes", { from: "2026-12-27", to: "2026-12-21" })).ok, false);
  const preview = await ask(bridge, "note-preview", { token: day.token });
  assert.deepEqual(preview.ok && preview.data, { title: "2026-12-21", text: "Hello" });
  for (const token of ["Ideas/Garden.md", "guess", undefined]) assert.equal((await ask(bridge, "note-preview", { token })).ok, false);
  const seen = [];
  for (const skip of [0, 1, 2, 3]) { const pick = await ask(bridge, "resurface-note", { skip }); assert.ok(pick.ok); const { title, reason, total } = pick.data as any; seen.push([title, reason, total]); }
  assert.deepEqual(seen, [["2025-12-22", "year", 3], ["2026-12-15", "week", 3], ["Garden", null, 3], ["2025-12-22", "year", 3]],
    "recent notes, templates and hidden files stay out");
});

test("days are read through every page of daily notes, also a year back", async () => {
  // A host gives 100 at a time; somebody who writes daily has a year on four pages.
  const all = Array.from({ length: 500 }, (_, at) => { const date = new Date(Date.UTC(2026, 11, 22 - at)).toISOString().slice(0, 10); return { date, path: `Daily/${date}.md` }; });
  const host: Partial<NoteHost> = {
    listPaths: async () => all.map(({ path }) => path), readNote: async (path) => ({ path, source: "", revision: "r" }),
    listDailyNotes: async (cursor, limit = 100) => {
      const start = Number(cursor ?? 0), end = start + Math.min(100, limit);
      return { notes: all.slice(start, end), ...(end < all.length ? { next: String(end) } : {}) } as never;
    },
  };
  const bridge = createArtifactBridge({ ...base, host: host as NoteHost, today: () => "2026-12-22", recentNotes: async () => [] });
  const spring = await ask(bridge, "daily-notes", { from: "2026-04-01", to: "2026-04-30" });
  assert.equal(spring.ok && (spring.data as unknown[]).length, 30);
  const pick = await ask(bridge, "resurface-note", { skip: 0 });
  assert.equal(pick.ok && (pick.data as { reason: string }).reason, "year");
});

test("due days count every task, more than a card may list", async () => {
  const host: Partial<NoteHost> = { queryTasks: async (query) => {
    assert.equal(query, "not done\ndue on or after 2026-12-01\ndue on or before 2026-12-31");
    return { tasks: Array.from({ length: 80 }, (_, at) => ({ path: "A.md", due: at < 70 ? "2026-12-03" : "2026-12-30" })) } as never;
  } };
  const bridge = createArtifactBridge({ ...base, host: host as NoteHost });
  const found = await ask(bridge, "due-days", { from: "2026-12-01", to: "2026-12-31" });
  assert.deepEqual(found.ok && found.data, [{ day: "2026-12-03", count: 70 }, { day: "2026-12-30", count: 10 }]);
  assert.equal((await ask(bridge, "due-days", { from: "x", to: "2026-12-31" })).ok, false);
});

test("the chosen note's checkboxes: a plain one only gets its mark, a task its date, and only with a press", async () => {
  const source = "- [ ] Milk\n- [x] Bread\n- [ ] Call Ada #task\n";
  const box = (line: string, status: string, text: string) => { const start_byte = source.indexOf(line); return { path: "Shopping.md", start_byte, end_byte: start_byte + line.length, status, text, tags: [] }; };
  const edits: unknown[] = [];
  let selected: string | undefined = "Shopping.md";
  const host: Partial<NoteHost> = {
    listPaths: async () => ["Shopping.md"], readNote: async (path) => ({ path, source, revision: "r1" }), taskFilter: async () => "#task",
    capabilities: async () => ({ write: true, batch: true, recover: true, search: true }),
    noteTasks: async (_source, _path, filter) => (filter ? [box("- [ ] Call Ada #task", "open", "Call Ada")]
      : [box("- [ ] Milk", "open", "Milk"), box("- [x] Bread", "done", "Bread"), box("- [ ] Call Ada #task", "open", "Call Ada #task")]) as never,
    planTaskEdit: async (_source, task, edit) => { edits.push(edit); return { startByte: task.start_byte, endByte: task.end_byte, replacement: "x" }; },
    planTaskCompletion: async (_source, task, done) => { edits.push({ completion: done }); return { startByte: task.start_byte, endByte: task.end_byte, replacement: "y" }; },
    editNote: async ({ path }) => ({ path, source, revision: "r2" }),
  };
  const bridge = createArtifactBridge({ ...base, host: host as NoteHost, get selectedNotePath() { return selected; } });
  const found = await ask(bridge, "checkboxes");
  assert.ok(found.ok);
  const { items, open, done, title } = found.data as { items: { token: string; text: string; done: boolean }[]; open: number; done: number; title: string };
  assert.deepEqual([title, open, done, items.map(({ text }) => text)], ["Shopping", 2, 1, ["Milk", "Call Ada", "Bread"]]);
  assert.equal(JSON.stringify(found.data).includes("Shopping.md"), false, "no path leaves the host");
  assert.equal((await ask(bridge, "toggle-task", { token: items[0].token }, "action")).ok, false);
  assert.deepEqual(edits, []);
  for (const { token } of items) assert.ok((await ask(bridge, "toggle-task", { token }, "action", true)).ok);
  assert.deepEqual(edits, [{ kind: "check", done: true }, { completion: true }, { kind: "check", done: false }]);
  selected = undefined;
  assert.deepEqual(await ask(bridge, "checkboxes"), { id: undefined, ok: true, data: null });
});

test("a failed restore keeps its dialog and never claims success", () => {
  const hearth = read("hearth.tsx"), restore = hearth.slice(hearth.indexOf("function confirmRestore"), hearth.indexOf("function useStarters"));
  assert.doesNotMatch(restore, /\.catch\([\s\S]*?\)\.then\(/, "a swallowed failure would run the success branch");
  assert.match(restore, /\.then\(\(\) => \{[\s\S]*restored[\s\S]*\}, \(\) => \{/);
});

test("finished tasks come as a number a day, and only for the days asked for", async () => {
  const queries: string[] = [], asked: string[] = [];
  const done = (completion?: string) => ({ path: "Secret/Plan.md", text: "Private words", status: "done", completion, tags: [], line: 1, start_byte: 0, end_byte: 1, revision: "1" }) as unknown as VaultTask;
  const host = { ...simpleReader, queryTasks: async (query: string) => { queries.push(query); return { tasks: [done("2026-12-21"), done("2026-12-20"), done("2026-12-21"), done()], groups: [], errors: [] }; } } as unknown as NoteHost;
  const make = (granted: boolean, answer = true) => createArtifactBridge({ host, artifactId: "a", contentHash: "h", vaultKey: "v", canWrite: () => false, hasPermission: () => granted, approveAction: async (capability) => { asked.push(capability); return answer; } });
  const call = (bridge: ReturnType<typeof make>, args: Record<string, unknown>) => bridge.dispatch({ type: "query", name: "done-days", args }, { trustedGesture: false });
  const range = { from: "2026-12-16", to: "2026-12-22" };
  const answer = await call(make(true), range);
  assert.deepEqual(answer.ok && answer.data, [{ day: "2026-12-20", count: 1 }, { day: "2026-12-21", count: 2 }]);
  assert.match(queries[0]!, /done on or after 2026-12-16\ndone on or before 2026-12-22/);
  assert.equal((await call(make(false, false), range)).ok, false);
  assert.deepEqual(asked, ["vault:query:done-days"]);
  assert.equal(queries.length, 1, "nothing is read after a refusal");
  for (const wrong of [{}, { from: "x", to: "2026-12-22" }, { ...range, path: "Secret/Plan.md" }]) assert.equal((await call(make(true), wrong)).ok, false, JSON.stringify(wrong));
});

test("links are told only between notes the page was given, as tokens, while it may still see them", async () => {
  const notes: Record<string, string> = { "A/One.md": "[[Two]] [[Hidden]] [[Two|again]]", "Two.md": "[back](A/One.md) and [[Three#Part]]", "Three.md": "[[Three]] [[Nowhere]]", "Hidden.md": "[[One]]" };
  const reads: string[] = [], looked: string[] = [];
  const blocks = async (source: string) => (await simpleReader.blocks(source)).map((unit) => ({ ...unit, inline: [...source.matchAll(/\[\[([^\]]+)\]\]|\[([^\]]+)\]\(([^)]+)\)/g)]
    .map(([, target, , href]) => target ? { t: "wikilink", target: target.split("|")[0] } : { t: "link", href, children: [] }) }));
  const host = { ...simpleReader, blocks, listPaths: async () => Object.keys(notes), readNote: async (path: string) => { reads.push(path); return { path, source: notes[path] ?? "", revision: "1" }; },
    resolveLink: async (_from: string, target: string) => { looked.push(target); const path = Object.keys(notes).find((name) => name.endsWith(`${target.replace(/#.*/, "").replace(/\.md$/, "")}.md`)); return path ? { path } : null; } } as unknown as NoteHost;
  let may = new Set(["vault:query:recent-notes", "vault:query:note-links"]);
  const asked: string[] = [];
  const bridge = createArtifactBridge({ host, artifactId: "a", contentHash: "h", vaultKey: "v", canWrite: () => false, hasPermission: (capability) => may.has(capability),
    approveAction: async (capability) => { asked.push(capability); return false; }, recentNotes: async () => ["A/One.md", "Two.md", "Three.md"].map((path) => ({ path, title: path })) } as never);
  const call = (name: string, args: Record<string, unknown>) => bridge.dispatch({ type: "query", name, args } as never, { trustedGesture: false });
  const recent = await call("recent-notes", {});
  assert.ok(recent.ok);
  const [one, two, three] = (recent.data as { token: string }[]).map(({ token }) => token);
  const result = await call("note-links", { tokens: [one, two, three] });
  assert.ok(result.ok);
  const pairs = (result.data as { from: string; to: string }[]).map(({ from, to }) => [from, to].sort().join());
  assert.deepEqual(pairs.sort(), [[one, two].sort().join(), [two, three].sort().join()].sort(), "each pair once, and no word of the note it was not given");
  assert.ok(!reads.includes("Hidden.md") && !looked.some((target) => /Hidden|Nowhere/.test(target)), "only the chosen notes are read, and only their names looked up");
  for (const tokens of [["A/One.md"], [one, "0".repeat(32)], "all", Array.from({ length: 51 }, () => one)]) assert.equal((await call("note-links", { tokens })).ok, false);
  may = new Set(["vault:query:recent-notes"]);
  assert.equal((await call("note-links", { tokens: [one, two] })).ok, false);
  assert.deepEqual(asked, ["vault:query:note-links"]);
  may = new Set(["vault:query:note-links"]);
  assert.equal((await call("note-links", { tokens: [one, two] })).ok, false, "a token dies with the permission it came from");
});
