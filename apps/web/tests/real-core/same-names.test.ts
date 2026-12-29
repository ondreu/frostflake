// Names that are there already, over the web app's own host and the real core:
// a new file of any kind takes no link over, and no way of making or moving a
// file gives a folder two names that differ only in case or Unicode form.
import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";

type Vault = Awaited<ReturnType<typeof realVault>>;
const BASE = "views:\n  - type: table\n    name: All\n";
const links = (name: string) => `---\nsee: '[[${name}]]'\n---\n![[${name}]] [[${name}|it]]\n`;
const code = (wanted: string) => (error: { code?: string }) => error.code === wanted || assert.fail(JSON.stringify(error));

const kinds: [string, string, (vault: Vault, name: string) => Promise<unknown>][] = [
  ["a base", "Board.base", ({ host }, path) => host.createBaseFile!({ path, source: BASE })],
  ["a drawing", "Board.excalidraw.md", ({ host }, path) => host.createDrawing!(path)],
  ["a table", "Board.csv", ({ host }, name) => host.importAttachment!({ name, bytes: new TextEncoder().encode("a,b\n"), folder: "A" })],
  ["a canvas", "Board.canvas", ({ host }, name) => host.importAttachment!({ name, bytes: new TextEncoder().encode("{}"), folder: "A" })],
  ["a picture", "photo.png", ({ host }, name) => host.importAttachment!({ name, bytes: new Uint8Array([1]), folder: "A" })],
  ["a folder's file", "photo.png", ({ host }, name) => host.importFolder!([[name, new Uint8Array([1])]])],
  ["a day", "2026-12-20.md", ({ host }) => host.dailyNote!("2026-12-20", { folder: "", format: "YYYY-MM-DD", template: null, carryOver: false } as never)],
];

for (const [kind, name, make] of kinds) {
  test(`${kind} made with a name that is taken elsewhere leaves the links to the older file`, async () => {
    const named = name.replace(/\.md$/, "");
    const vault = await realVault({ [`Jobs/Old/${name}`]: "", "Links.md": links(named) });
    const before = (await vault.paths()).length;
    await make(vault, name);
    assert.equal((await vault.paths()).length, before + 1, "it was made");
    assert.equal(await vault.text("Links.md"), links(`${await folders(vault, named)}${named}`));
  });
}

/** The folders the links got, which the core chooses: the shortest that names one file. */
async function folders(vault: Vault, named: string) {
  const found = /see: '\[\[(.*?)\]\]'/.exec(await vault.text("Links.md"))![1];
  assert.ok(found.endsWith(`Old/${named}`), found);
  return found.slice(0, -named.length);
}

test("names in two Unicode forms are one name for links too", async () => {
  const vault = await realVault({ "Jobs/Caf\u00e9.md": "", "Links.md": "[[Cafe\u0301]]\n" });
  await vault.host.createNote!({ title: "Cafe\u0301" } as never);
  assert.match(await vault.text("Links.md"), /\[\[Jobs\//);
});

test("a move or a rename never makes two files that differ only in case or Unicode form", async () => {
  const vault = await realVault({ "Caf\u00e9.md": "one", "Plan.md": "two", "Other.md": "three", "Board.base": BASE, "Second.base": BASE, "Work/A.md": "four" });
  const move = async (from: string, to: string) => vault.host.moveNote!(from, (await vault.store.read(from)).revision, to);
  const before = await vault.paths();
  for (const [from, to] of [["Other.md", "plan.md"], ["Other.md", "CAFE\u0301.md"], ["Second.base", "board.base"]]) await assert.rejects(move(from, to), code("exists"), to);
  await assert.rejects(move("Other.md", "work/Other.md"), code("equivalent_folder_exists"));
  assert.deepEqual(await vault.paths(), before);
  // Its own name in other letters is no other file.
  assert.equal((await move("Plan.md", "PLAN.md")).path, "PLAN.md");
});

test("a day is not made beside one written in other letters", async () => {
  const vault = await realVault({ "DAILY/2026-12-19.md": "one" });
  const before = await vault.paths();
  await assert.rejects(vault.host.dailyNote!("2026-12-20", { folder: "Daily", format: "YYYY-MM-DD", template: null, carryOver: false } as never), code("equivalent_folder_exists"));
  assert.deepEqual(await vault.paths(), before);
});

test("a note that changes while its links are planned is not written in the wrong place", async () => {
  const vault = await realVault({ "Jobs/Plan.md": "", "Links.md": "See [[Plan]].\n" });
  const list = vault.store.readMany?.bind(vault.store);
  const read = vault.store.read.bind(vault.store);
  const change = async () => {
    vault.store.readMany = list as never; vault.store.read = read;
    await vault.store.writeIf("Links.md", new TextEncoder().encode("Words before, then [[Plan]].\n"), (await read("Links.md")).revision);
  };
  if (list) vault.store.readMany = (async (paths: string[]) => { const all = await list(paths); if (paths.includes("Links.md")) await change(); return all; }) as never;
  else vault.store.read = async (path: string) => { const one = await read(path); if (path === "Links.md") await change(); return one; };
  await assert.rejects(vault.host.createNote!({ title: "Plan" } as never), code("link_update_failed"));
  assert.equal(await vault.text("Links.md"), "Words before, then [[Plan]].\n");
  assert.ok(!(await vault.paths()).includes("Plan.md"));
});

test("a note goes to the Trash in a vault with a canvas, and the links to it are named", async () => {
  const vault = await realVault({ "Plan.md": "", "Map.canvas": '{"nodes":[{"id":"a","type":"file","file":"Plan.md","x":0,"y":0,"width":9,"height":9}]}', "Links.md": "[[Plan]]\n" });
  const { brokenLinks } = await vault.host.deleteNote!({ path: "Plan.md", expectedRevision: (await vault.store.read("Plan.md")).revision });
  assert.deepEqual([...new Set(brokenLinks.map((link) => link.path))].sort(), ["Links.md", "Map.canvas"]);
  assert.ok(!(await vault.paths()).includes("Plan.md"));
});
