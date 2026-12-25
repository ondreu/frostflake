import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { convertLine, recoverConversion, type Conversion } from "../src/convert-task.ts";
import { withSnapshots } from "../src/snapshots.ts";
import { sameValue, type FolderSession, type FolderTransaction } from "../src/folder-storage.ts";
import type { NoteStore } from "../src/storage.ts";

const saved = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (key: string) => saved.get(key) ?? null,
  setItem: (key: string, value: string) => { saved.set(key, value); },
  removeItem: (key: string) => { saved.delete(key); },
};

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { ignoreBOM: true });
const core = { revision: (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex") };
const NOTE = "\ufeff# Plán\r\n- [ ] Žluť #task\r\nkonec";
const LINE = "- [ ] Žluť #task";
const LINKED = NOTE.replace(LINE, "- [[Tasks/Žluť]]");
const OBJECT = "Tasks/Žluť.md";
const start = enc.encode("\ufeff# Plán\r\n").length;
const end = start + enc.encode(LINE).length;

/** A picked folder: no journal of its own. `fail` runs before the note is written. */
function folder(fail: { beforeEdit?: () => void } = {}, kind: "opfs" | "memory" = "opfs") {
  const files = new Map([["Plán.md", enc.encode(NOTE)]]);
  const guard = (path: string, expected: string | null) => {
    const now = files.get(path);
    if ((now ? core.revision(now) : null) !== expected) throw new Error("changed");
  };
  const store = {
    kind, name: "Picked",
    list: async () => [...files.keys()], put: async () => {}, remove: async () => {}, renameIf: async () => {},
    readBytes: async (path: string) => files.get(path) ?? null,
    writeIf: async (path: string, bytes: Uint8Array, expected: string | null) => { guard(path, expected); files.set(path, bytes); },
    removeIf: async (path: string, expected: string) => { guard(path, expected); files.delete(path); },
    edit: async ({ path, expectedRevision, patches: [patch] }: Parameters<NoteStore["edit"]>[0]) => {
      fail.beforeEdit?.();
      const now = files.get(path)!;
      if (core.revision(now) !== expectedRevision) return { ok: false, error: "conflict", current_revision: core.revision(now) };
      files.set(path, new Uint8Array([...now.subarray(0, patch.startByte), ...enc.encode(patch.replacement), ...now.subarray(patch.endByte)]));
      return { ok: true };
    },
  } as unknown as NoteStore;
  return { store, files, text: (path: string) => files.has(path) ? dec.decode(files.get(path)) : null };
}

const request = (id = "one"): Conversion => ({
  id, path: "Plán.md", revision: core.revision(enc.encode(NOTE)), start, end,
  plan: async (_source, vault) => {
    if ((await vault.list()).includes(OBJECT)) throw { kind: "failed", code: "exists" };
    return { path: OBJECT, source: "---\ntype: Task\n---\n", patches: [{ startByte: start, endByte: end, replacement: "- [[Tasks/Žluť]]" }] };
  },
});

test("both files are written, and the answer names the link's place", async () => {
  const { store, text } = folder();
  const made = await convertLine(core, store, request());
  assert.equal(text("Plán.md"), LINKED);
  assert.equal(made.note_revision, core.revision(enc.encode(LINKED)));
  assert.equal(dec.decode(enc.encode(LINKED).subarray(made.start_byte, made.end_byte)), "- [[Tasks/Žluť]]");
  assert.equal(saved.size, 0);
});

test("a taken name or a changed note is refused before anything is written", async () => {
  const { store, files, text } = folder();
  await assert.rejects(convertLine(core, store, { ...request(), revision: "old" }), { kind: "conflict" });
  assert.deepEqual([...files.keys()], ["Plán.md"]);
  files.set(OBJECT, enc.encode("mine"));
  await assert.rejects(convertLine(core, store, request()), { code: "exists" });
  assert.equal(text("Plán.md"), NOTE);
  assert.equal(text(OBJECT), "mine");
});

test("when the line cannot be written the new note goes, unless the line went too", async () => {
  for (const [now, stays] of [[`${NOTE}!`, false], [`${NOTE}\r\n[[Tasks/Žluť]]`, true], ["gone", true]] as const) {
    const at = folder({ beforeEdit: () => at.files.set("Plán.md", enc.encode(now)) });
    await assert.rejects(convertLine(core, at.store, request()), { kind: "conflict" });
    assert.equal(at.text("Plán.md"), now);
    assert.equal(at.text(OBJECT) !== null, stays, now);
  }
});

test("a picked folder is put right after a tab that died between the two writes", async () => {
  const at = folder();
  // A dead tab gives its lock back; the one played here cannot, so Node must not lend it one.
  Object.defineProperty(globalThis, "navigator", { value: undefined, configurable: true });
  // The tab dies here: nothing after the first write runs.
  at.store.edit = () => new Promise(() => {});
  void convertLine(core, at.store, request());
  while (at.text(OBJECT) === null) await new Promise((resolve) => setTimeout(resolve, 1));
  await recoverConversion(core, at.store);
  assert.equal(at.text(OBJECT), null);
  assert.equal(at.text("Plán.md"), NOTE);
  assert.equal(saved.size, 0);
});

test("a server session writes no record into the browser", async () => {
  const at = folder({ beforeEdit: () => assert.equal(saved.size, 0) }, "memory");
  await convertLine(core, at.store, request());
  assert.equal(at.text("Plán.md"), LINKED);
});

test("a store with a journal gets one transaction, and a retry its first answer", async () => {
  const at = folder();
  const receipts = new Map<string, FolderTransaction>();
  let commits = 0;
  at.store.withFolders = (run) => run({
    inventory: async () => [...at.files.keys()].map((path) => ({ path, directory: false })),
    readBytes: async (path) => at.files.get(path) ?? null,
    receipt: async (id) => receipts.get(id) ?? null,
    commit: async (transaction) => {
      commits += 1;
      for (const { path, before, after } of transaction.changes) {
        assert.ok(sameValue(at.files.get(path) ?? null, before));
        at.files.set(path, after as Uint8Array);
      }
      receipts.set(transaction.receipt.id, { ...transaction, generation: "g" });
    },
  } satisfies FolderSession);
  const history: string[] = [];
  const store = withSnapshots(at.store, { record: async (path: string, bytes: Uint8Array) => { history.push(path, dec.decode(bytes)); } } as never);
  const first = await convertLine(core, store, request());
  assert.deepEqual(await convertLine(core, store, request()), first);
  assert.equal(commits, 1);
  assert.equal(at.text("Plán.md"), LINKED);
  // The note as it was is in its history, as before any edit.
  assert.deepEqual(history, ["Plán.md", NOTE]);
  await assert.rejects(convertLine(core, store, { ...request("two") }), { kind: "conflict" });
});

test("the plan reads the files as they are once the store is locked", async () => {
  const at = folder();
  const template = "Templates/Task.md";
  at.files.set(template, enc.encode("old"));
  at.store.withFolders = (run) => {
    // Another tab held the lock and changed the type meanwhile.
    at.files.set(template, enc.encode("new"));
    return run({
      inventory: async () => [...at.files.keys()].map((path) => ({ path, directory: false })),
      // Only the session may read here: the store itself would wait for its own lock.
      readBytes: async (path) => at.files.get(path) ?? null,
      receipt: async () => null,
      commit: async () => {},
    } satisfies FolderSession);
  };
  let seen = "";
  await convertLine(core, at.store, { ...request(), plan: async (source, vault) => {
    seen = dec.decode((await vault.readBytes(template))!);
    return request().plan(source, vault);
  } });
  assert.equal(seen, "new");
});

test("a task's text goes with its line, and an unfinished conversion is still taken back", async () => {
  const note = NOTE.replace(LINE, `${LINE}\r\n  one\r\n\r\n  two`);
  const whole = start + enc.encode(`${LINE}\r\n  one\r\n\r\n  two`).length;
  const ask: Conversion = { ...request(), revision: core.revision(enc.encode(note)), end: whole,
    plan: async () => ({ path: OBJECT, source: "one\n\ntwo\n", patches: [{ startByte: start, endByte: whole, replacement: "- [[Tasks/Žluť]]" }] }) };
  const at = folder({ beforeEdit: () => at.files.set("Plán.md", enc.encode(`${note}!`)) });
  at.files.set("Plán.md", enc.encode(note));
  await assert.rejects(convertLine(core, at.store, ask), { kind: "conflict" });
  assert.equal(at.text(OBJECT), null, "the copy goes: the task and its text are still there");
  const fine = folder();
  fine.files.set("Plán.md", enc.encode(note));
  const made = await convertLine(core, fine.store, ask);
  assert.equal(fine.text("Plán.md"), LINKED);
  assert.equal(dec.decode(enc.encode(LINKED).subarray(made.start_byte, made.end_byte)), "- [[Tasks/Žluť]]");
});
