import assert from "node:assert/strict";
import { test } from "node:test";
import type { NoteHost, Patch, VaultTask } from "../src/host";
import { NOTICE_EVENT, TaskActions, hostWriter, removeLine, sameTask, type TaskNotice } from "../src/task-actions.ts";

// The notices go to the window; here they are only collected.
const notices: TaskNotice[] = [];
(globalThis as { window?: unknown }).window = { dispatchEvent: (event: CustomEvent<TaskNotice>) => { if (event.type === NOTICE_EVENT) notices.push(event.detail); } };

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (raw: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(raw);
function applied(source: string, patches: Patch[]): string {
  let raw = bytes(source);
  for (const { startByte, endByte, replacement } of [...patches].sort((a, b) => b.startByte - a.startByte)) {
    raw = new Uint8Array([...raw.subarray(0, startByte), ...bytes(replacement), ...raw.subarray(endByte)]);
  }
  return text(raw);
}

/** Tasks as the core would list them: every `- [ ]` line with the tag. */
function listed(source: string, path: string, revision: string): VaultTask[] {
  const found: VaultTask[] = [];
  let at = 0;
  source.split("\n").forEach((raw, index) => {
    const line = raw.replace(/\r$/, "");
    const match = /^- \[(.)\] (.*) #task$/.exec(line);
    if (match) found.push({ path, revision, line: index + 1, start_byte: at, end_byte: at + bytes(line).length, status: match[1] === "x" ? "done" : "open", text: match[2], tags: [] } as VaultTask);
    at += bytes(raw).length + 1;
  });
  for (const task of found) task.twin = found.some((other) => other !== task && other.text === task.text && other.status === task.status);
  return found;
}

function vault(source: string) {
  const notes = new Map([["Å.md", { source, revision: "r1" }]]);
  let next = 1;
  const host = {
    readNote: async (path: string) => ({ path, ...notes.get(path)! }),
    noteTasks: async (raw: string, path: string) => listed(raw, path, ""),
    editNote: async ({ path, revision, patches }: { path: string; revision: string; patches: Patch[] }) => {
      const note = notes.get(path)!;
      if (note.revision !== revision) throw { kind: "conflict" };
      const saved = { source: applied(note.source, patches), revision: `r${++next}` };
      notes.set(path, saved);
      return { path, ...saved };
    },
    planTaskEdit: async (_raw: string, task: VaultTask) => ({ startByte: task.start_byte + 3, endByte: task.start_byte + 4, replacement: "x" }),
    newTaskLine: async (words: string) => `- [ ] ${words} #task`,
  } as unknown as NoteHost;
  const changed: string[] = [];
  const outside = (raw: string) => { notes.set("Å.md", { source: raw, revision: `r${++next}` }); };
  return { host, actions: new TaskActions(host, hostWriter(host, "#task", (path) => changed.push(path)), "#task"), changed, outside, now: () => notes.get("Å.md")!.source };
}

const NOTE = "\ufeff# Den\r\n- [ ] Žluťoučký #task\r\n- [ ] Druhý #task\r\nkonec";

test("a status change writes one byte range and Undo puts the note back byte for byte", async () => {
  const { host, actions, changed, now } = vault(NOTE);
  const [first] = listed(NOTE, "Å.md", "r1");
  notices.length = 0;
  assert.equal(await actions.setStatus(first, "done"), "saved");
  assert.equal(now(), NOTE.replace("- [ ] Ž", "- [x] Ž"));
  assert.deepEqual(changed, ["Å.md"]);
  assert.equal(await notices[0].undo!(), true);
  assert.equal(now(), NOTE);
  assert.ok(host);
});

test("a task that only moved is still found; one that says something else is a conflict and nothing is written", async () => {
  const { actions, outside, now } = vault(NOTE);
  const [, second] = listed(NOTE, "Å.md", "r1");
  outside(`Nový řádek\r\n${NOTE}`);
  assert.equal(await actions.setStatus(second, "done"), "saved");
  assert.ok(now().includes("- [x] Druhý #task"));
  assert.ok(now().includes("- [ ] Žluťoučký #task"));
  const other = "- [ ] Jiný #task\n";
  outside(other);
  notices.length = 0;
  assert.equal(await actions.setStatus(second, "done"), "conflict");
  assert.equal(now(), other);
  assert.equal(notices[0].problem, true);
});

test("two tasks that say the same after an outside change are not guessed between", async () => {
  const { actions, outside, now } = vault("- [ ] A #task\n");
  const [task] = listed("- [ ] A #task\n", "Å.md", "r1");
  const twins = "- [ ] A #task\n- [ ] A #task\n";
  outside(twins);
  assert.equal(await actions.setStatus(task, "done"), "conflict");
  assert.equal(now(), twins);
  // In the version it was read from, its place says which one it is.
  const [a, b] = listed(twins, "Å.md", "r1");
  assert.equal(sameTask([a, b], b), b);
});

test("one of two equal tasks is not taken for the other after an outside change", async () => {
  const twins = "- [ ] A #task\n- [ ] A #task\n";
  const { actions, outside, now } = vault(twins);
  const [first, second] = listed(twins, "Å.md", "r1");
  // In the version on screen the place is enough.
  assert.equal(await actions.setStatus(second, "done"), "saved");
  assert.equal(now(), "- [ ] A #task\n- [x] A #task\n");
  // The second one was ticked elsewhere; the one left is not it.
  outside("- [ ] A #task\n- [x] A #task\n");
  assert.equal(await actions.setStatus(second, "cancelled"), "conflict");
  assert.equal(await actions.remove(first), "conflict");
  assert.equal(now(), "- [ ] A #task\n- [x] A #task\n");
});

test("reopening says so when the next occurrence stays", async () => {
  const { host, actions } = vault("- [x] A #task\n");
  const [task] = listed("- [x] A #task\n", "Å.md", "r1");
  host.planTaskEdit = async () => ({ startByte: 3, endByte: 4, replacement: " ", nextKept: true });
  notices.length = 0;
  assert.equal(await actions.setStatus(task, "open"), "saved");
  assert.match(notices[0].text, /next one was changed or moved/);
  assert.equal(typeof notices[0].undo, "function");
});

test("a conversion without an answer is asked about again by its id", async () => {
  const source = "- [ ] A #task\n";
  const { host, actions, outside } = vault(source);
  const [task] = listed(source, "Å.md", "r1");
  const asked: string[] = [];
  let answers = false;
  host.convertTask = async (_task, id) => {
    asked.push(id);
    // Written, but the answer got lost.
    if (!answers) { outside("- [[Tasks/A]]\n"); throw new Error("lost"); }
    return { path: "Tasks/A.md", revision: "o1", note: "Å.md", note_revision: "r2", start_byte: 0, end_byte: 13 };
  };
  assert.equal(await actions.convert(task), null);
  answers = true;
  assert.equal(await actions.convert(task), "Tasks/A.md");
  assert.equal(asked.length, 2);
  assert.equal(asked[0], asked[1]);
});

test("a task becomes an object although its note is saved in between", async () => {
  const source = "- [ ] A #task\n";
  const { host, actions, outside } = vault(source);
  const [task] = listed(source, "Å.md", "r1");
  const asked: [string, number][] = [];
  let typed = source;
  host.convertTask = async (found, id) => {
    asked.push([id, found.start_byte]);
    if (asked.length < 4) { typed = `Word\n${typed}`; outside(typed); throw { kind: "conflict" }; }
    return { path: "Tasks/A.md", revision: "o1", note: "Å.md", note_revision: "r9", start_byte: 15, end_byte: 28 };
  };
  notices.length = 0;
  assert.equal(await actions.convert(task), "Tasks/A.md");
  assert.deepEqual(asked.map(([, start]) => start), [0, 5, 10, 15], "each time where the task is now");
  assert.equal(new Set(asked.map(([id]) => id)).size, 4);
  assert.equal(notices.length, 1, "and it does not say that it failed");
  // Somebody writes without end: it gives up and says so.
  host.convertTask = async () => { typed = `Word\n${typed}`; outside(typed); throw { kind: "conflict" }; };
  assert.equal(await actions.convert(task), null);
});

test("Undo after another edit refuses instead of writing over it", async () => {
  const { actions, outside, now } = vault(NOTE);
  notices.length = 0;
  await actions.setStatus(listed(NOTE, "Å.md", "r1")[0], "done");
  outside("someone else\n");
  assert.equal(await notices[0].undo!(), false);
  assert.equal(now(), "someone else\n");
});

test("deleting takes the line and one line ending; the last line gives up the one before it", async () => {
  const { actions, now } = vault(NOTE);
  await actions.remove(listed(NOTE, "Å.md", "r1")[0]);
  assert.equal(now(), NOTE.replace("- [ ] Žluťoučký #task\r\n", ""));
  assert.deepEqual(applied("a\r\nb", [removeLine("a\r\nb", 3, 4)]), "a");
  assert.deepEqual(applied("b", [removeLine("b", 0, 1)]), "");
});

test("a copy goes under the task with the note's line ending", async () => {
  const { actions, now } = vault(NOTE);
  await actions.duplicate(listed(NOTE, "Å.md", "r1")[0]);
  assert.equal(now(), NOTE.replace("- [ ] Žluťoučký #task", "- [ ] Žluťoučký #task\r\n- [ ] Žluťoučký #task"));
});

test("the text under a task goes with it: deleted, copied, and never written over another one", async () => {
  const source = "- [ ] A #task\r\n  one\r\n  two\r\n- [ ] B #task\r\n";
  const { host, actions, outside, now } = vault(source);
  const own = (raw: string) => ({ ...listed(raw, "Å.md", "r1")[0], detail: "one\ntwo", detail_end: bytes("- [ ] A #task\r\n  one\r\n  two").length });
  notices.length = 0;
  assert.equal(await actions.remove(own(source)), "saved");
  assert.equal(now(), "- [ ] B #task\r\n");
  assert.equal(await notices[0].undo!(), true);
  assert.equal(now(), source);
  outside(source);
  host.noteTasks = async (raw) => [own(raw), ...listed(raw, "Å.md", "").slice(1)];
  assert.equal(await actions.duplicate(own(source)), "saved");
  assert.equal(now(), source.replace("  two\r\n", "  two\r\n- [ ] A #task\r\n  one\r\n  two\r\n"));
  // It was edited elsewhere after this one was read.
  outside(source.replace("one", "new"));
  host.noteTasks = async (raw) => [{ ...own(raw), detail: "new\ntwo" }, ...listed(raw, "Å.md", "").slice(1)];
  assert.equal(await actions.update(own(source), { detail: "mine" }), "conflict");
  assert.equal(now(), source.replace("one", "new"));
});
