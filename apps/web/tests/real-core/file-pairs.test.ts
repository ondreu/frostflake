// A file and its File object go to the trash and come back together, and a
// file that came without an object gets one: the browser's own host with the
// real core.
import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";

const { ALONE, fileOfObject, filesAlone, giveObjects, keepPaired, pairedHost } = await import("../../../../packages/ui/src/file-pairs.ts");

const NOTEBOOK = { ".frostflake/notebook.json": '{"version":1,"kind":"objects"}', ".frostflake/types.json": '{"version":1,"types":[{"name":"File","plural":"Files","folder":"Files","template":"Templates/File.md","base":"Files.base","icon":"file","properties":[{"key":"file","kind":"text"}]}]}', "Templates/File.md": "---\ntype: File\nfile:\n---\n" };
const object = (path: string) => `---\ntype: File\nfile: "[[${path}]]"\n---\n`;
const PHOTO = { "Attachments/a.png": "png", "Files/a.png.md": object("Attachments/a.png") };
const vault = async (files: Record<string, string>) => {
  const at = await realVault({ ...NOTEBOOK, ...files }, { folders: true });
  const host = pairedHost(at.host);
  const own = async () => (await at.paths()).filter((path) => !path.startsWith(".") && !path.startsWith("Templates/"));
  const drop = async (path: string) => host.deleteNote!({ path, expectedRevision: (await host.readNote(path)).revision });
  const dropFile = async (path: string) => host.deleteFolder!(await host.planFolder!({ kind: "delete", path }));
  return { at, host, own, drop, dropFile };
};

test("the file of an object is read from its text only", () => {
  assert.equal(fileOfObject(object("Attachments/a b.png")), "Attachments/a b.png");
  assert.equal(fileOfObject('---\r\nfile: "[[x/y.pdf]]"\r\ntype: "File"\r\n---\r\n'), "x/y.pdf");
  for (const other of ["type: File\nfile: [[a.png]]", "---\ntype: Files\nfile: \"[[a.png]]\"\n---\n", "---\ntype: Note\nfile: \"[[a.png]]\"\n---\n", "---\ntype: File\n---\nfile: \"[[a.png]]\"\n"]) assert.equal(fileOfObject(other), null, other);
});

test("an object takes its file to the trash, and brings it back", async () => {
  const { at, host, own, drop } = await vault(PHOTO);
  const { trashPath } = await drop("Files/a.png.md");
  assert.deepEqual(await own(), []);
  await host.restoreFromTrash!(trashPath!);
  assert.deepEqual(await own(), Object.keys(PHOTO));
  assert.equal(await at.text("Attachments/a.png"), "png");
  assert.equal(await at.text("Files/a.png.md"), PHOTO["Files/a.png.md"]);
});

test("a file takes its object along, and Undo brings both back", async () => {
  const { host, own, dropFile } = await vault(PHOTO);
  const { id } = await dropFile("Attachments/a.png");
  assert.deepEqual(await own(), []);
  await host.undoFolder!(id);
  assert.deepEqual(await own(), Object.keys(PHOTO));
});

test("a file brought back from the Trash page has its object again", async () => {
  const { host, own, dropFile } = await vault(PHOTO);
  await dropFile("Attachments/a.png");
  const entry = (await host.listTrash!()).find(({ originalPath }) => originalPath === "Attachments/a.png");
  await host.restoreFromTrash!(entry!.trashPath);
  assert.deepEqual(await own(), Object.keys(PHOTO));
});

test("a file another object shows too stays, and so does everything that is no File object", async () => {
  const { own, drop } = await vault({ ...PHOTO, "Files/Second.md": object("Attachments/a.png"), "Notes/N.md": '---\ntype: Note\nfile: "[[Attachments/a.png]]"\n---\n', "Notes/M.md": "![[Attachments/a.png]]\n" });
  await drop("Notes/N.md");
  await drop("Notes/M.md");
  await drop("Files/a.png.md");
  assert.deepEqual(await own(), ["Attachments/a.png", "Files/Second.md"]);
  await drop("Files/Second.md");
  assert.deepEqual(await own(), []);
});

test("an object whose file is not there, or is a note, goes alone", async () => {
  const { own, drop } = await vault({ "Files/gone.md": object("Attachments/gone.png"), "Files/note.md": object("Notes/N.md"), "Notes/N.md": "text\n" });
  await drop("Files/gone.md");
  await drop("Files/note.md");
  assert.deepEqual(await own(), ["Notes/N.md"]);
});

test("files without an object get one each, wherever they are, and only once", async () => {
  const { at, host, own } = await vault({ ...PHOTO, "Pictures/a.png": "other", "Pictures/b [1].png": "no link", "Moved/renamed.md": object("Attachments/c.pdf"), "Attachments/c.pdf": "pdf", "Plans/Map.canvas": '{"nodes":[],"edges":[]}', "Data.csv": "a\n", "Templates/t.png": "t" });
  assert.deepEqual(await filesAlone(host), ["Pictures/a.png"]);
  assert.equal(await giveObjects(host, ["Pictures/a.png", "Gone.png"]), 1);
  assert.equal(await at.text("Files/a.png 2.md"), object("Pictures/a.png"), "the same bytes on every device: no date");
  assert.deepEqual(await filesAlone(host), []);
  const before = await own();
  assert.equal(await host.giveFileObject!("Pictures/a.png"), "Files/a.png 2.md");
  assert.deepEqual(await own(), before);
});

test("a file that has just come waits for its own object", async () => {
  const { at, host } = await vault({ "Attachments/new.png": "png", "Attachments/alone.png": "png" });
  const looks: number[] = [];
  const { setTimeout: usual } = globalThis;
  const due: (() => void)[] = [];
  globalThis.setTimeout = ((run: () => void, ms: number) => { looks.push(ms); due.push(run); return 0; }) as unknown as typeof setTimeout;
  let made = 0;
  try {
    const stop = keepPaired(host, () => { made += 1; });
    const look = async () => { const count = looks.length; due.shift()!(); while (looks.length === count) await new Promise((done) => setImmediate(done)); };
    await look();
    assert.equal(made, 0);
    assert.equal(looks.at(-1), ALONE);
    // Its own object came by sync meanwhile.
    await at.store.put("Files/new.png.md", new TextEncoder().encode(object("Attachments/new.png")));
    await look();
    assert.equal(made, 1);
    stop();
  } finally { globalThis.setTimeout = usual; }
  assert.deepEqual((await at.paths()).filter((path) => path.startsWith("Files/")).sort(), ["Files/alone.png.md", "Files/new.png.md"]);
});
