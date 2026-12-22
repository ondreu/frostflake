import assert from "node:assert/strict";
import test from "node:test";
import type { NoteHost, Patch } from "../src/host.ts";
import { applyPatch, createRow, inversePatch, undoWrite, writeProperty, writeView } from "../src/base-write.ts";

/** Notes in memory with the hosts' revision check; `meanwhile` runs before each write. */
function memory(files: Record<string, string>, meanwhile?: () => void) {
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
      files[path] = patches.reduce(applyPatch, files[path]);
      writes.push(path);
      return { path, revision: revision(path) };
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
  assert.equal(applyPatch(after, inversePatch(NOTE, patch)), NOTE);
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
  assert.deepEqual(await createRow(host, "One", plan), { path: "Projects/One.md" });
  assert.match(files["Projects/One.md"], /status: Idea/);
  const broken = { ...host, planPropertyEdit: async () => { throw { kind: "failed", code: "x", message: "No room" }; } } as unknown as NoteHost;
  const made = await createRow(broken, "Two", plan);
  assert.equal(made.path, "Projects/Two.md");
  assert.equal((made.problem as { message: string }).message, "No room");
});
