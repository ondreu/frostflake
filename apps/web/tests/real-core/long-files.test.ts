// Files too long for memory, over the web app's own host and the real core: a
// notebook with objects gets the file and its File object, or neither.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { NoteStore } from "../../src/storage.ts";
import { realVault } from "./host.ts";

/** Says it is 70 MB; whoever reads all of it fails. */
function long() {
  const file = new Blob(["film"]);
  Object.defineProperty(file, "size", { value: 70 * 2 ** 20 });
  file.arrayBuffer = async () => { throw new Error("read whole"); };
  return file;
}

async function notebook() {
  const vault = await realVault({ ".frostflake/notebook.json": '{"version":1,"kind":"objects"}\n' }, { folders: true });
  const store = vault.store as NoteStore;
  store.createFile = async (path: string) => {
    if (await store.readBytes(path)) throw new Error("there already");
    await store.put(path, new TextEncoder().encode("film"));
  };
  const before = await vault.paths();
  return { ...vault, store, made: async () => (await vault.paths()).filter((path) => !before.includes(path)).sort() };
}

test("a long file gets its File object, and a second one its own", async () => {
  const at = await notebook();
  assert.equal((await at.host.importAttachment!({ name: "Film.mp4", bytes: long() })).path, "Attachments/Film.mp4");
  assert.equal((await at.host.importAttachment!({ name: "Film.mp4", bytes: long() })).path, "Attachments/Film 1.mp4");
  const made = await at.made();
  assert.equal(made.length, 4, JSON.stringify(made));
  const objects = await Promise.all(made.filter((path) => path.endsWith(".md")).map((path) => at.text(path)));
  for (const file of ["Film", "Film 1"]) assert.equal(objects.filter((text) => text.includes(`Attachments/${file}.mp4`)).length, 1, file);
});

test("no copy stays when its File object cannot be made", async () => {
  const at = await notebook();
  const folders = at.store.withFolders!;
  at.store.withFolders = (run) => folders((session) => run({ ...session, commit: async () => { throw new Error("no room"); } }));
  await assert.rejects(at.host.importAttachment!({ name: "Film.mp4", bytes: long() }));
  assert.deepEqual(await at.made(), []);
});

test("a full browser is told once, without copying again", async () => {
  const at = await notebook();
  let tries = 0;
  at.store.createFile = async () => { tries += 1; throw new DOMException("full", "QuotaExceededError"); };
  await assert.rejects(at.host.importAttachment!({ name: "Film.mp4", bytes: long() }), { code: "storage_full" });
  assert.equal(tries, 1);
});
