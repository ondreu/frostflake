// A daily note gets its day and dates with the user's edit in the browser, and
// no other note is written to.
import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";

const encode = new TextEncoder();
async function append(vault: Awaited<ReturnType<typeof realVault>>, path: string, words: string) {
  const { source, revision } = await vault.host.readNote(path);
  const end = encode.encode(source).length;
  return vault.host.editNote({ path, revision, patches: [{ startByte: end, endByte: end, replacement: words }] });
}

test("a daily note without properties gets its day with an edit, others stay as they are", async () => {
  const vault = await realVault({ "Daily/2026-03-05.md": "One\n", "Daily/2026-03-06.md": "Two\n", "Notes/2026-03-07.md": "Three\n" });
  await vault.host.readNote("Daily/2026-03-06.md");
  const saved = await append(vault, "Daily/2026-03-05.md", "more\n");
  assert.equal(saved.source, "---\ndate: 2026-03-05\n---\nOne\nmore\n");
  assert.equal(await vault.text("Daily/2026-03-05.md"), saved.source);
  assert.equal(await vault.text("Daily/2026-03-06.md"), "Two\n");
  await append(vault, "Notes/2026-03-07.md", "more\n");
  assert.equal(await vault.text("Notes/2026-03-07.md"), "Three\nmore\n");
});

test("the folder and format of Obsidian's settings say which notes are daily ones", async () => {
  const vault = await realVault({ ".obsidian/daily-notes.json": '{"folder":"Journal","format":"DD.MM.YYYY"}', "Journal/05.03.2026.md": "---\nmood: fine\n---\nOne\n" });
  await append(vault, "Journal/05.03.2026.md", "more\n");
  assert.equal(await vault.text("Journal/05.03.2026.md"), "---\nmood: fine\ndate: 2026-03-05\n---\nOne\nmore\n");
});

test("the first word of a day without properties can be changed: the day and the edit do not get in each other's way", async () => {
  const vault = await realVault({ "Daily/2026-03-05.md": "Notes of the day.\n" });
  const { revision } = await vault.host.readNote("Daily/2026-03-05.md");
  const saved = await vault.host.editNote({ path: "Daily/2026-03-05.md", revision, patches: [{ startByte: 0, endByte: 5, replacement: "**Notes**" }] });
  assert.equal(saved.source, "---\ndate: 2026-03-05\n---\n**Notes** of the day.\n");
  assert.equal(await vault.text("Daily/2026-03-05.md"), saved.source);
});

test("a task on a daily note becomes a page without asking for the vault while it is locked", async () => {
  const line = "- [ ] Buy a gift #task\n";
  const vault = await realVault({ "Daily/2026-03-05.md": line, "templates/Task.md": "---\ntype: Task\ndescribes: type\ndue:\n---\n" });
  const { store } = vault;
  // A folder store holds one lock for the whole conversion: a read beside the session would wait for it forever.
  let locked = false;
  const beside: string[] = [];
  const readBytes = store.readBytes.bind(store);
  store.readBytes = async (path) => { if (locked) beside.push(path); return readBytes(path); };
  Object.assign(store, { withFolders: async (act: (session: unknown) => Promise<unknown>) => {
    locked = true;
    try {
      return await act({
        receipt: async () => null, readBytes,
        inventory: async () => (await store.list()).map((path) => ({ path, directory: false })),
        commit: async ({ changes }: { changes: { path: string; before: Uint8Array | null; after: Uint8Array }[] }) => {
          for (const { path, before, after } of changes) await store.writeIf(path, after, before && (await store.read(path)).revision);
        },
      });
    } finally { locked = false; }
  } });
  const { revision } = await vault.host.readNote("Daily/2026-03-05.md");
  const [task] = await vault.host.listTasks!(await vault.host.taskFilter!());
  const made = await vault.host.convertTask!({ ...task, revision }, "convert-1");
  assert.deepEqual(beside, []);
  assert.match(await vault.text("Daily/2026-03-05.md"), /^---\ndate: 2026-03-05\n---\n- \[\[/);
  assert.match(await vault.text(made.path), /^type: Task$/m);
});
