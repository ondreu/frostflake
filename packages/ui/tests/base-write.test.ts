import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as baseWrite from "../src/base-write.ts";
import type { NoteHost, Patch } from "../src/host.ts";
import { applyPatch, createRow, inversePatch, undoWrite, writeProperty, writeView } from "../src/base-write.ts";

/** Notes in memory with the hosts' revision check; `meanwhile` runs before each write, `stamp` adds what a save writes by itself. */
function memory(files: Record<string, string>, meanwhile?: () => void, stamp = (source: string) => source) {
  const writes: string[] = [];
  const revision = (path: string) => `${path}@${files[path]}`;
  const line = (source: string, key: string, value: string): Patch | null => {
    const at = source.indexOf(`${key}: `);
    if (at < 0) return { startByte: 4, endByte: 4, replacement: `${key}: ${value}\n` };
    const start = Buffer.byteLength(source.slice(0, at + key.length + 2));
    const old = source.slice(at + key.length + 2).split(/\r?\n/, 1)[0];
    return old === value ? null : { startByte: start, endByte: start + Buffer.byteLength(old), replacement: value };
  };
  const host = {
    readNote: async (path: string) => ({ path, source: files[path], revision: revision(path) }),
    editNote: async ({ path, revision: seen, patches }: { path: string; revision: string; patches: Patch[] }) => {
      meanwhile?.();
      if (seen !== revision(path)) throw { kind: "conflict" };
      files[path] = stamp(patches.reduce(applyPatch, files[path]));
      writes.push(path);
      return { path, revision: revision(path), source: files[path] };
    },
    planPropertyEdit: async (source: string, edit: { set?: Record<string, unknown> }) => {
      const [[key, value]] = Object.entries(edit.set!);
      return line(source, key, String(value));
    },
    planBaseViewEdit: async (source: string, edit: { name?: string }) => { const patch = line(source, "name", edit.name!); return patch ? [patch] : []; },
    createNote: async ({ title, folder }: { title: string; folder?: string }) => {
      const path = `${folder ? `${folder}/` : ""}${title}.md`;
      files[path] = "---\n---\n"; writes.push(path);
      return { path, revision: revision(path) };
    },
  } as unknown as NoteHost;
  return { host, writes, files };
}

const NOTE = "\uFEFF---\r\nštítek: ř # proč\r\nstatus: Čeká\r\n---\r\nTělo 🧊\r\n";

test("a patch and its opposite give back the exact text, byte order mark and all", () => {
  const start = Buffer.byteLength(NOTE.slice(0, NOTE.indexOf("Čeká")));
  const patch = { startByte: start, endByte: start + Buffer.byteLength("Čeká"), replacement: "Hotovo ✓" };
  const after = applyPatch(NOTE, patch);
  assert.equal(after, NOTE.replace("Čeká", "Hotovo ✓"));
  assert.equal(applyPatch(after, inversePatch(NOTE, patch, after)), NOTE);
});

test("a property write is undone to the exact text; the same value writes nothing", async () => {
  const { host, writes, files } = memory({ "a.md": NOTE });
  const step = await writeProperty(host, "a.md", { set: { status: "Hotovo" } });
  assert.equal(files["a.md"], NOTE.replace("Čeká", "Hotovo"));
  assert.equal(await undoWrite(host, step!), true);
  assert.equal(files["a.md"], NOTE);
  writes.length = 0;
  assert.equal(await writeProperty(host, "a.md", { set: { status: "Čeká" } }), null);
  assert.deepEqual(writes, []);
});

test("undoing a property hits its own bytes when the save also wrote a date above it", async () => {
  const dated = "---\nupdated:\nstatus: Čeká\n---\n";
  let first = true;
  const { host, files } = memory({ "a.md": dated }, undefined, (source) => {
    if (!first) return source;
    first = false;
    return source.replace("updated:", "updated: 2026-12-22T10:00:00+01:00");
  });
  const step = await writeProperty(host, "a.md", { set: { status: "Hotovo" } });
  assert.equal(await undoWrite(host, step!), true);
  assert.equal(files["a.md"], dated.replace("updated:", "updated: 2026-12-22T10:00:00+01:00"));
});

test("a change made meanwhile is kept: the edit is planned again on the newer text", async () => {
  let once = true;
  const vault = memory({ "a.md": NOTE }, () => { if (once) { once = false; vault.files["a.md"] = `${vault.files["a.md"]}From elsewhere\r\n`; } });
  await writeProperty(vault.host, "a.md", { set: { status: "Hotovo" } });
  assert.equal(vault.files["a.md"], `${NOTE.replace("Čeká", "Hotovo")}From elsewhere\r\n`);
});

test("a file that never stops changing is reported, not overwritten", async () => {
  const vault = memory({ "a.md": NOTE }, () => { vault.files["a.md"] += "x"; });
  await assert.rejects(writeProperty(vault.host, "a.md", { set: { status: "Hotovo" } }), { code: "conflict" });
  assert.ok(vault.files["a.md"].startsWith(NOTE));
  assert.deepEqual(vault.writes, []);
});

test("Undo leaves a file alone that changed since, also between its check and its write", async () => {
  let race = false;
  const vault = memory({ "a.base": "name: A\n" }, () => { if (race) vault.files["a.base"] += "# other\n"; });
  const step = (await writeView(vault.host, "a.base", { view: 0, name: "B" }))!;
  race = true;
  assert.equal(await undoWrite(vault.host, step), false);
  race = false;
  assert.equal(await undoWrite(vault.host, step), false);
  assert.equal(vault.files["a.base"], "name: B\n# other\n");
});

test("a card's host writes no other note", async () => {
  const { host, writes } = memory({ "a.md": NOTE });
  assert.equal(await writeProperty({ ...host, cardOnly: true } as NoteHost, "a.md", { set: { status: "x" } }), null);
  assert.deepEqual(writes, []);
});

test("a new note whose properties could not be saved is still named, so it is not made twice", async () => {
  const { host, files } = memory({});
  const plan = { folder: "Projects", properties: { status: "Idea" } };
  assert.deepEqual(await createRow(host, plan), { path: "Projects/Untitled.md", title: "Untitled", named: false });
  assert.match(files["Projects/Untitled.md"], /status: Idea/);
  const broken = { ...host, planPropertyEdit: async () => { throw { kind: "failed", code: "x", message: "No room" }; } } as unknown as NoteHost;
  const made = await createRow({ ...broken, createNote: async ({ title }: { title: string }) => {
    if (title === "Untitled") throw { code: "exists" };
    return { path: `Projects/${title}.md` };
  } } as unknown as NoteHost, plan);
  assert.equal(made.path, "Projects/Untitled 2.md");
  assert.equal((made.problem as { message: string }).message, "No room");
});

const TWO_VIEWS = "views:\n  - type: table\n    name: A\n  - type: table\n    name: B\n";

/** A saved base whose views are simple blocks; `meanwhile` edits the file before a write is checked. */
function viewMemory(source: string, meanwhile?: (files: Record<string, string>) => void) {
  const files: Record<string, string> = { "a.base": source };
  const writes: string[] = [];
  const revision = (path: string) => `${path}@${files[path]}`;
  const plan = (current: string, edit: { view: number; op?: string; name?: string }): Patch[] => {
    if (edit.op === "add") {
      const at = Buffer.byteLength(current);
      return [{ startByte: at, endByte: at, replacement: `  - type: table\n    name: ${edit.name}\n` }];
    }
    const starts = [...current.matchAll(/^  - type:/gm)].map((match) => match.index!);
    const start = starts[edit.view];
    if (start === undefined) throw { message: "this base has no such view" };
    const end = starts[edit.view + 1] ?? current.length;
    const block = current.slice(start, end);
    const label = block.indexOf("    name: ");
    if (label < 0) throw { message: "this view has no name" };
    const valueStart = start + label + "    name: ".length;
    const newline = current.indexOf("\n", valueStart);
    const valueEnd = newline < 0 ? current.length : newline;
    return [{
      startByte: Buffer.byteLength(current.slice(0, valueStart)),
      endByte: Buffer.byteLength(current.slice(0, valueEnd)),
      replacement: edit.name ?? "",
    }];
  };
  const host = {
    readNote: async (path: string) => ({ path, source: files[path], revision: revision(path) }),
    editNote: async ({ path, revision: seen, patches }: { path: string; revision: string; patches: Patch[] }) => {
      meanwhile?.(files);
      if (seen !== revision(path)) throw { kind: "conflict" };
      files[path] = patches.reduce(applyPatch, files[path]);
      writes.push(path);
      return { path, revision: revision(path), source: files[path] };
    },
    planBaseViewEdit: async (current: string, edit: { view: number; op?: string; name?: string }) => plan(current, edit),
  } as unknown as NoteHost;
  return { host, files, writes };
}

test("a view changed elsewhere is not overwritten after a conflict", async () => {
  let once = true;
  const changed = TWO_VIEWS.replace("name: B", "name: X");
  const vault = viewMemory(TWO_VIEWS, (files) => {
    if (!once) return;
    once = false;
    files["a.base"] = changed;
  });
  await assert.rejects(writeView(vault.host, "a.base", { view: 1, name: "B2" }), { code: "conflict" });
  assert.equal(vault.files["a.base"], changed);
  assert.deepEqual(vault.writes, []);
});

test("a view inserted before the target is not edited after a conflict", async () => {
  let once = true;
  const inserted = `views:\n  - type: table\n    name: First\n${TWO_VIEWS.slice("views:\n".length)}`;
  const vault = viewMemory(TWO_VIEWS, (files) => {
    if (!once) return;
    once = false;
    files["a.base"] = inserted;
  });
  await assert.rejects(writeView(vault.host, "a.base", { view: 1, name: "B2" }), { code: "conflict" });
  assert.equal(vault.files["a.base"], inserted);
  assert.deepEqual(vault.writes, []);
});

test("a duplicate view block is not edited after a conflict", async () => {
  let once = true;
  const duplicated = `${TWO_VIEWS}  - type: table\n    name: B\n`;
  const vault = viewMemory(TWO_VIEWS, (files) => {
    if (!once) return;
    once = false;
    files["a.base"] = duplicated;
  });
  await assert.rejects(writeView(vault.host, "a.base", { view: 1, name: "B2" }), { code: "conflict" });
  assert.equal(vault.files["a.base"], duplicated);
  assert.deepEqual(vault.writes, []);
});

test("a view that is still unique at its index is planned again after a conflict", async () => {
  let once = true;
  const longer = `${TWO_VIEWS}  - type: table\n    name: C\n`;
  const vault = viewMemory(TWO_VIEWS, (files) => {
    if (!once) return;
    once = false;
    files["a.base"] = longer;
  });
  const step = await writeView(vault.host, "a.base", { view: 1, name: "B2" });
  assert.ok(step);
  assert.equal(vault.files["a.base"], longer.replace("name: B", "name: B2"));
  assert.deepEqual(vault.writes, ["a.base"]);
});

test("adding a view at the end is planned again after a conflict", async () => {
  let once = true;
  const longer = `${TWO_VIEWS}  - type: table\n    name: D\n`;
  const vault = viewMemory(TWO_VIEWS, (files) => {
    if (!once) return;
    once = false;
    files["a.base"] = longer;
  });
  const step = await writeView(vault.host, "a.base", { view: 0, op: "add", name: "C" });
  assert.ok(step);
  assert.equal(vault.files["a.base"], `${longer}  - type: table\n    name: C\n`);
  assert.deepEqual(vault.writes, ["a.base"]);
});

test("only notes are written and dragged in Boards and Calendars", () => {
  assert.deepEqual(baseWrite.notePaths(["a.md", "b.csv", "C.MD", "d.base", "noext"]), ["a.md", "C.MD"]);
  assert.equal(baseWrite.canDragRow({ path: "a.md" }, true), true);
  assert.equal(baseWrite.canDragRow({ path: "a.csv" }, true), false);
  assert.equal(baseWrite.canDragRow({ path: "a.md" }, false), false);
  assert.equal(baseWrite.canDragRow({ path: "a.md" }, true, true), false);
  const bases = readFileSync(new URL("../src/bases.tsx", import.meta.url), "utf8");
  const layouts = readFileSync(new URL("../src/base-layouts.tsx", import.meta.url), "utf8");
  assert.match(bases, /notePaths\(paths\)/);
  assert.equal((layouts.match(/canDragRow\(row, writable/g) ?? []).length, 3);
});

test("undoing several notes goes on after one fails and names the ones not undone", async () => {
  const { host, files } = memory({ "a.md": "v: 1\n", "b.md": "v: 1\n", "c.md": "v: 1\n" });
  const steps = [];
  for (const path of ["a.md", "b.md", "c.md"]) steps.push((await writeProperty(host, path, { set: { v: "2" } }))!);
  files["a.md"] = "v: 2\nother: changed\n";
  const flaky = {
    ...host,
    editNote: async (args: { path: string; revision: string; patches: Patch[] }) => {
      if (args.path === "b.md") throw { kind: "failed", code: "x", message: "No room" };
      return host.editNote(args);
    },
  } as unknown as NoteHost;
  const outcome = await baseWrite.undoSteps(flaky, steps);
  assert.deepEqual(outcome.refused, ["a.md"]);
  assert.deepEqual(outcome.failed.map((item) => item.path), ["b.md"]);
  assert.equal((outcome.failed[0].problem as { message: string }).message, "No room");
  assert.equal(files["c.md"], "v: 1\n");
  assert.equal(files["b.md"], "v: 2\n");
  assert.equal(files["a.md"], "v: 2\nother: changed\n");
  const bases = readFileSync(new URL("../src/bases.tsx", import.meta.url), "utf8");
  assert.match(bases, /undoSteps\(host, steps, going\)/);
});

test("the open note takes its own part of a change back, and says when it cannot", async () => {
  const host = { readNote: async () => { throw new Error("not through the file"); } } as never;
  const step = (undone: boolean) => ({ path: "Home.md", revision: "r1", patch: { startByte: 0, endByte: 0, replacement: "" }, own: async () => undone });
  assert.deepEqual(await baseWrite.undoSteps(host, [step(true)]), { refused: [], failed: [], left: [], again: [] });
  assert.deepEqual((await baseWrite.undoSteps(host, [step(false)])).refused, ["Home.md"]);
});

test("undoing many notes can be stopped, and what is left can be undone later", async () => {
  const { host, files } = memory({ "a.md": "v: 1\n", "b.md": "v: 1\n", "c.md": "v: 1\n" });
  const steps = [];
  for (const path of ["a.md", "b.md", "c.md"]) steps.push((await writeProperty(host, path, { set: { v: "2" } }))!);
  const { left } = await baseWrite.undoSteps(host, steps, async (done) => done === 1);
  assert.deepEqual(left.map((step) => step.path), ["a.md", "b.md"]);
  assert.deepEqual(files, { "a.md": "v: 2\n", "b.md": "v: 2\n", "c.md": "v: 1\n" });
  await baseWrite.undoSteps(host, left);
  assert.deepEqual(files, { "a.md": "v: 1\n", "b.md": "v: 1\n", "c.md": "v: 1\n" });
});

test("a stopped undo that some notes refused names them and can go on with the rest", async () => {
  const { host, files } = memory({ "a.md": "v: 1\n", "b.md": "v: 1\n", "c.md": "v: 1\n", "d.md": "v: 1\n" });
  const notice = (outcome: Parameters<typeof baseWrite.undoNotice>[0]) => baseWrite.undoNotice(outcome, (problem) => (problem as Error).message);
  const steps = [];
  for (const path of Object.keys(files)) steps.push((await writeProperty(host, path, { set: { v: "2" } }))!);
  files["d.md"] = "v: 2\nother: changed\n";
  const flaky = { ...host, async editNote(args: { path: string }) {
    if (args.path === "c.md") throw { kind: "failed", code: "io", message: "No room" };
    return host.editNote(args as never);
  } } as unknown as NoteHost;
  const refused = notice(await baseWrite.undoSteps(host, steps, async (done) => done === 1));
  assert.match(refused.text, /d\.md changed in the meantime.*3 notes are still changed/);
  assert.deepEqual([refused.undo?.map((step) => step.path), refused.problem, refused.stays], [["a.md", "b.md", "c.md"], true, true]);
  const failed = notice(await baseWrite.undoSteps(flaky, refused.undo!, async (done) => done === 1));
  assert.match(failed.text, /c\.md: No room.*2 notes are still changed/);
  // What failed may go another time, so it stays with what was not reached.
  assert.deepEqual([failed.undo?.map((step) => step.path), failed.stays], [["a.md", "b.md", "c.md"], true]);
  assert.deepEqual(notice(await baseWrite.undoSteps(host, failed.undo!)), { text: "Undone." });
  assert.deepEqual(files, { "a.md": "v: 1\n", "b.md": "v: 1\n", "c.md": "v: 1\n", "d.md": "v: 2\nother: changed\n" });
});

test("a change that went only partly says how much was done, what was left and what failed", () => {
  assert.equal(baseWrite.partlyDone("Changed 998 notes.", ["A: not found"], "Stopped: 3 notes were not changed."),
    "Changed 998 notes. Stopped: 3 notes were not changed. Not saved – A: not found");
  assert.equal(baseWrite.partlyDone("", ["A: not found"], ""), "Not saved – A: not found");
  assert.equal(baseWrite.partlyDone("Changed 2 notes.", [], ""), "Changed 2 notes.");
});

test("a change the disk did not confirm is saved and can be undone, and that is said by itself", async () => {
  const files = many(300);
  const { host } = together(files);
  const shaky = { ...host,
    changeProperties: async (changes: never[]) => (await host.changeProperties(changes)).map((answer) => ({ ...answer, unconfirmed: true })),
    undoChanges: async (steps: never[]) => (await host.undoChanges(steps)).map((answer, at) => at ? answer : { ...answer, unconfirmed: true }),
  } as unknown as NoteHost;
  const answers = await baseWrite.writeProperties(shaky, Object.keys(files).map((path) => ({ path, edit: { set: { v: "2" } } })));
  const steps = answers.flatMap((answer) => "done" in answer && answer.done ? [answer.done] : []);
  assert.equal(steps.length, 300);
  const all = "The disk did not confirm it, so a crash or a power cut may still take it back.";
  assert.equal(baseWrite.notConfirmed(answers, steps.length), all);
  assert.equal(baseWrite.partlyDone("Changed 300 notes.", ["A: not found"], "", all), `Changed 300 notes. ${all} Not saved – A: not found`);
  assert.equal(baseWrite.notConfirmed([{ done: 1 }, { problem: 2 }], 1), "");

  const outcome = await baseWrite.undoSteps(shaky, steps);
  assert.deepEqual(files, many(300));
  assert.deepEqual([outcome.refused, outcome.failed, outcome.again], [[], [], []]);
  assert.deepEqual(baseWrite.undoNotice(outcome, String), { problem: true, stays: true,
    text: "Undone. The disk did not confirm 2 of them, so a crash or a power cut may still take those back." });
});

test("the databases say what the disk did not confirm after a change, the Trash and what comes back from it", () => {
  const bases = readFileSync(new URL("../src/bases.tsx", import.meta.url), "utf8");
  assert.match(bases, /doubt = notConfirmed\(answers, steps\.length\)/);
  assert.match(bases, /doubt = notConfirmed\(answers, gone\.length\)/);
  assert.match(bases, /doubt: notConfirmed\(answers, answers\.length\)/);
  assert.equal(bases.match(/partlyDone\([^\n]*failed, stopped, doubt\)/g)?.length, 2);
});

/** The same notes, for a host that writes many in one call as the core does. */
function together(files: Record<string, string>, refuses: Record<string, unknown> = {}) {
  const { host } = memory(files);
  const calls: number[] = [];
  const each = async <T extends { path: string }>(items: T[], work: (item: T) => Promise<unknown>) => {
    calls.push(items.length);
    const answers = [];
    for (const item of items) {
      try { if (refuses[item.path]) throw refuses[item.path]; answers.push({ done: await work(item) }); }
      catch (problem) { answers.push({ problem }); }
    }
    return answers;
  };
  const save = async (path: string, revision: string, patch: Patch) => {
    const { source } = await host.readNote(path);
    const saved = await host.editNote({ path, revision, patches: [patch] });
    return { path, revision: saved.revision, patch: inversePatch(source, patch, saved.source) };
  };
  return { calls, host: { ...host,
    readNote: () => { throw new Error("one by one"); },
    changeProperties: (changes: { path: string; edit: never }[]) => each(changes, async ({ path, edit }) => {
      const now = await host.readNote(path);
      const patch = await host.planPropertyEdit(now.source, edit);
      return patch && save(path, now.revision, patch);
    }),
    undoChanges: (steps: { path: string; revision: string; patch: Patch }[]) => each(steps, ({ path, revision, patch }) => save(path, revision, patch)),
  } as unknown as NoteHost };
}
const many = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, at) => [`${at}.md`, "v: 1\n"]));

test("many notes go to the core in batches, and Stop ends between two of them", async () => {
  const files = many(450);
  const { host, calls } = together(files);
  const edits = Object.keys(files).map((path) => ({ path, edit: { set: { v: "2" } } }));
  const seen: number[] = [];
  const answers = await baseWrite.writeProperties(host, edits, async (done) => { seen.push(done); return done >= 400; });
  assert.deepEqual([seen, calls], [[0, 200, 400], [200, 200]]);
  assert.equal(answers.length, 400);
  assert.equal(Object.values(files).filter((text) => text === "v: 2\n").length, 400);
  // Undo of the part that was done, itself stopped, and then the rest.
  const steps = answers.flatMap((answer) => "done" in answer && answer.done ? [answer.done] : []);
  const { left } = await baseWrite.undoSteps(host, steps, async (done) => done >= 200);
  assert.equal(left.length, 200);
  assert.equal(files["399.md"], "v: 1\n");
  assert.equal(files["0.md"], "v: 2\n");
  assert.deepEqual(await baseWrite.undoSteps(host, left), { refused: [], failed: [], left: [], again: [] });
  assert.deepEqual(files, many(450));
});

test("in a batch the notes that failed or changed elsewhere are named and the others are written", async () => {
  const files = many(300);
  const full = { kind: "failed", code: "io", message: "No room" };
  const { host } = together(files, { "7.md": full, "8.md": { kind: "conflict", current_revision: "x" } });
  const answers = await baseWrite.writeProperties(host, Object.keys(files).map((path) => ({ path, edit: { set: { v: "2" } } })));
  assert.deepEqual(answers[7], { problem: full });
  assert.equal(("problem" in answers[8] && answers[8].problem as { code: string }).code, "conflict");
  assert.equal(answers.filter((answer) => "done" in answer && answer.done).length, 298);
  const steps = answers.flatMap((answer) => "done" in answer && answer.done ? [answer.done] : []);
  files["0.md"] = "v: 2\nother: changed\n";
  const outcome = await baseWrite.undoSteps(host, steps);
  assert.deepEqual([outcome.refused, outcome.failed, outcome.left], [["0.md"], [], []]);
  assert.equal(files["1.md"], "v: 1\n");
});

test("a batch that fails as a whole names each of its notes and the next one goes on", async () => {
  let call = 0;
  const answers = await baseWrite.forMany(Array.from({ length: 250 }, (_, at) => at), async () => { throw new Error("alone"); },
    async (items) => { call += 1; if (call === 1) throw new Error("gone"); return items.map((done) => ({ done })); });
  assert.equal(answers.filter((answer) => "problem" in answer).length, 200);
  assert.deepEqual(answers[249], { done: 249 });
});
