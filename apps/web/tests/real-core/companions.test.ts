// The properties of a canvas, drawing or table, kept in a hidden note beside
// the file, through everything that moves the file: the browser's own host
// with the real core.
import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";

const { undoWrite, writeProperty, writeProperties, readProperties } = await import("../../../../packages/ui/src/base-write.ts");
const { baseFeed } = await import("../../src/base-feed.ts");

const MAP = '{"nodes":[],"edges":[]}';
const PROPS = '---\nstatus: open\nowner: "[[Ada]]"\n---\n';
const FILES = { "Plans/Map.canvas": MAP, "Plans/.Map.canvas.properties.md": PROPS, "Ada.md": "# Ada\n" };
type Vault = Awaited<ReturnType<typeof realVault>>;

/** The store as a browser without folder moves has it: one file at a time. */
async function vault(files: Record<string, string> = FILES, folders = false): Promise<Vault> {
  return realVault(files, { folders });
}
const userFiles = async (at: Vault) => (await at.paths()).filter((path) => !path.startsWith(".frostflake/") && !path.endsWith(".trashinfo") && !path.endsWith(".json"));
const revision = async (at: Vault, path: string) => (await at.store.read(path)).revision;
const move = async (at: Vault, from: string, to: string) => at.host.moveNote!(from, await revision(at, from), to);

for (const name of ["Map.canvas", "Data.csv", "Sketch.excalidraw"]) test(`${name}: the first property makes the hidden note, the next one edits it`, async () => {
  const at = await vault({ [`Plans/${name}`]: "a,b\n" });
  assert.equal(await readProperties(at.host, `Plans/${name}`), "");
  const first = await writeProperty(at.host, `Plans/${name}`, { set: { status: "open" } });
  assert.equal(await at.text(`Plans/.${name}.properties.md`), "---\nstatus: open\n---\n");
  await writeProperty(at.host, `Plans/${name}`, { set: { status: "done" } });
  assert.equal(await at.text(`Plans/.${name}.properties.md`), "---\nstatus: done\n---\n");
  assert.equal(await undoWrite(at.host, first!), false, "an older write is not undone over a newer one");
  assert.equal(await at.text(`Plans/${name}`), "a,b\n", "the file itself is never written");
});

test("nothing is made while nothing is filled in", async () => {
  const at = await vault({ "Map.canvas": MAP });
  await readProperties(at.host, "Map.canvas");
  assert.equal(await writeProperty(at.host, "Map.canvas", { remove: "status" } as never).catch(() => null), null);
  assert.deepEqual(await userFiles(at), ["Map.canvas"]);
});

test("several files are changed together, notes and files with properties beside them", async () => {
  const at = await vault({ "Map.canvas": MAP, "A.md": "text\n" });
  const answers = await writeProperties(at.host, ["Map.canvas", "A.md"].map((path) => ({ path, edit: { set: { status: "open" } } })));
  assert.equal(answers.every((answer) => "done" in answer), true, JSON.stringify(answers));
  assert.match(await at.text(".Map.canvas.properties.md"), /status: open/);
  assert.match(await at.text("A.md"), /status: open/);
});

test("a rename, a move, a delete and a restore take the properties along", async () => {
  const at = await vault();
  await move(at, "Plans/Map.canvas", "Plans/Atlas.canvas");
  assert.deepEqual(await userFiles(at), ["Ada.md", "Plans/.Atlas.canvas.properties.md", "Plans/Atlas.canvas"]);
  await move(at, "Plans/Atlas.canvas", "Else/Atlas.canvas");
  assert.deepEqual(await userFiles(at), ["Ada.md", "Else/.Atlas.canvas.properties.md", "Else/Atlas.canvas"]);
  const { trashPath: trash_path } = await at.host.deleteNote!({ path: "Else/Atlas.canvas", expectedRevision: await revision(at, "Else/Atlas.canvas") });
  assert.deepEqual((await userFiles(at)).filter((path) => !path.startsWith(".trash/")), ["Ada.md"]);
  assert.deepEqual((await at.host.listTrash!()).map((entry) => entry.trashPath), [trash_path], "the Trash shows the file alone");
  await at.host.restoreFromTrash!(trash_path!);
  assert.deepEqual(await userFiles(at), ["Ada.md", "Else/.Atlas.canvas.properties.md", "Else/Atlas.canvas"]);
  assert.equal(await at.text("Else/.Atlas.canvas.properties.md"), PROPS);
});

test("deleting for good removes both", async () => {
  const at = await vault();
  const { trashPath: trash_path } = await at.host.deleteNote!({ path: "Plans/Map.canvas", expectedRevision: await revision(at, "Plans/Map.canvas") });
  await at.host.deleteForever!(trash_path!);
  assert.deepEqual(await userFiles(at), ["Ada.md"]);
});

test("a link in the properties follows a renamed note", async () => {
  const at = await vault();
  await move(at, "Ada.md", "Ada Lovelace.md");
  assert.equal(await at.text("Plans/.Map.canvas.properties.md"), PROPS.replace("[[Ada]]", "[[Ada Lovelace]]"));
});

test("properties left at a place are set aside in the Trash, not taken for those of a file that comes", async () => {
  const at = await vault({ "New.canvas": MAP, ".Map.canvas.properties.md": PROPS });
  await move(at, "New.canvas", "Map.canvas");
  const files = await userFiles(at);
  assert.equal(files.includes(".Map.canvas.properties.md"), false);
  assert.equal(await at.text(".trash/Map.canvas.properties.md"), PROPS);
});

/** The tab closes before the nth change of the store: that one and all after it never happen. */
function closesAt(at: Vault, stop: number) {
  let changes = 0;
  const real: Record<string, unknown> = {};
  for (const name of ["renameIf", "writeIf", "removeIf", "put", "remove"] as const) {
    real[name] = at.store[name];
    (at.store as unknown as Record<string, unknown>)[name] = async (...args: unknown[]) => {
      if (changes++ >= stop) throw new Error("the tab was closed");
      return (real[name] as (...all: unknown[]) => Promise<unknown>).apply(at.store, args);
    };
  }
  return () => { Object.assign(at.store, real); return changes > stop; };
}

for (const [what, run, places] of [
  ["a move", (at: Vault) => move(at, "Plans/Map.canvas", "Else/Atlas.canvas"), ["Plans/Map.canvas", "Else/Atlas.canvas"]],
  ["a delete", async (at: Vault) => at.host.deleteNote!({ path: "Plans/Map.canvas", expectedRevision: await revision(at, "Plans/Map.canvas") }), ["Plans/Map.canvas", ".trash/Plans/Map.canvas"]],
] as const) test(`${what} cut off anywhere leaves the file with its properties beside it`, async () => {
  let stopped = true;
  for (let stop = 0; stopped; stop += 1) {
    assert.ok(stop < 30);
    const at = await vault();
    const reopen = closesAt(at, stop);
    await Promise.resolve(run(at)).catch(() => undefined);
    stopped = reopen();
    const paths = await at.paths();
    const here = places.filter((path) => paths.includes(path));
    assert.equal(here.length, 1, `${stop}: ${paths}`);
    const slash = here[0].lastIndexOf("/") + 1;
    assert.equal(await at.text(`${here[0].slice(0, slash)}.${here[0].slice(slash)}.properties.md`), PROPS, `${stop}: ${paths}`);
    // The same again finishes it, with one copy of the properties.
    if (here[0] === places[0]) await (run as (vault: Vault) => Promise<unknown>)(at);
    if (what === "a move" && here[0] === places[0]) assert.equal((await at.paths()).filter((path) => path.endsWith(".properties.md")).length, 1, `${stop}`);
  }
});

test("a base shows the file with its properties, and never the hidden note", async () => {
  const at = await vault();
  const rows = new Map<string, string>();
  const feed = baseFeed(at.store, ({ files, gone, clear }) => {
    if (clear) rows.clear();
    for (const path of gone) rows.delete(path);
    for (const file of files) rows.set(file.path, file.text);
  }, () => 1e9, 0);
  const look = (changed: string[] | null) => feed({ templates: null, changed, large: false });
  await look(null);
  assert.equal(rows.get("Plans/Map.canvas"), PROPS);
  assert.equal([...rows.keys()].some((path) => path.endsWith(".properties.md")), false);
  await writeProperty(at.host, "Plans/Map.canvas", { set: { status: "done" } });
  await look(null);
  assert.match(rows.get("Plans/Map.canvas")!, /status: done/);
  await writeProperty(at.host, "Plans/Map.canvas", { set: { status: "late" } });
  await look(["Plans/Map.canvas"]);
  assert.match(rows.get("Plans/Map.canvas")!, /status: late/);
  await at.store.remove("Plans/.Map.canvas.properties.md");
  await look(null);
  assert.equal(rows.get("Plans/Map.canvas"), "");
});

test("files, search, quick open and the graph never name the hidden note", async (t) => {
  // The search keeps its reader for a while after a question; the test does not wait for that.
  const real = globalThis.setTimeout, timers: ReturnType<typeof setTimeout>[] = [];
  globalThis.setTimeout = ((...args: Parameters<typeof real>) => { const timer = real(...args); timers.push(timer); return timer; }) as typeof real;
  t.after(() => { globalThis.setTimeout = real; timers.forEach(clearTimeout); });
  const at = await vault();
  const said = JSON.stringify([
    await at.host.listFolder!("Plans"), await at.host.listPaths!().catch(() => null), await at.host.search!("open").catch(() => null),
    await at.host.graph!().catch(() => null),
  ]);
  assert.match(said, /Map\.canvas/);
  assert.equal(said.includes(".properties.md"), false, said);
});

test("a new drawing, an imported table and a folder never take the properties another file left behind", async () => {
  const at = await vault({
    ".Sketch.excalidraw.properties.md": PROPS, "Files/.Parts.csv.properties.md": PROPS, "Old/.Map.canvas.properties.md": PROPS,
  });
  await at.host.createDrawing!("Sketch.excalidraw");
  const { path } = await at.host.importAttachment!({ name: "Parts.csv", bytes: new TextEncoder().encode("a,b\n"), folder: "Files" } as never);
  assert.equal(path, "Files/Parts.csv");
  await at.host.importFolder!([["Old/Map.canvas", new TextEncoder().encode(MAP)]]);
  const files = await userFiles(at);
  assert.deepEqual(files.filter((file) => !file.startsWith(".trash/")), ["Files/Parts.csv", "Old/Map.canvas", "Sketch.excalidraw"]);
  for (const file of ["Sketch.excalidraw", "Files/Parts.csv", "Old/Map.canvas"]) assert.equal(await at.text(`.trash/${file}.properties.md`), PROPS, "listed in the Trash");
});

test("a folder that is imported brings the properties of its files, also of one that gets another name", async () => {
  const at = await vault({ "In/Map.canvas": MAP });
  const bytes = (text: string) => new TextEncoder().encode(text);
  const { copied } = await at.host.importFolder!([
    ["In/.Map.canvas.properties.md", bytes(PROPS)], ["In/Map.canvas", bytes("{}")], ["In/.Gone.csv.properties.md", bytes(PROPS)],
  ]);
  assert.deepEqual(copied, ["In/Map 1.canvas"]);
  assert.deepEqual((await at.paths()).filter((path) => path.endsWith(".properties.md")), ["In/.Map 1.canvas.properties.md"]);
});

test("a folder that is imported says what was left out", async () => {
  const at = await vault({});
  const one = new Uint8Array([1]);
  const { copied, skipped } = await at.host.importFolder!([["In/A.md", one], ["In/.git/config", one], ["In/B.md", one]]);
  assert.deepEqual(copied, ["In/A.md", "In/B.md"]);
  assert.deepEqual(skipped.map(([path]) => path), ["In/.git/config"]);
});

test("deleting for good, cut off anywhere, never leaves a file without its properties", async () => {
  let stopped = true;
  for (let stop = 0; stopped; stop += 1) {
    assert.ok(stop < 10);
    const at = await vault();
    const { trashPath } = await at.host.deleteNote!({ path: "Plans/Map.canvas", expectedRevision: await revision(at, "Plans/Map.canvas") });
    const reopen = closesAt(at, stop);
    await at.host.deleteForever!(trashPath!).catch(() => undefined);
    stopped = reopen();
    const paths = await at.paths();
    if (paths.includes(trashPath!)) assert.ok(paths.includes(".trash/Plans/.Map.canvas.properties.md"), `${stop}: ${paths}`);
  }
});

test("a link to the file itself follows its new name, and Undo brings it back", async () => {
  const own = (name: string) => `---\nabout: "[[${name}]]"\n---\n`;
  const at = await vault({ "Plans/Map.canvas": MAP, "Plans/.Map.canvas.properties.md": own("Plans/Map.canvas") }, true);
  const plan = await at.host.planFolder!({ kind: "move", path: "Plans/Map.canvas", new_path: "Else/Site.canvas" });
  const { id } = await at.host.moveFolder!(plan);
  assert.equal(await at.text("Else/.Site.canvas.properties.md"), own("Else/Site.canvas"));
  await at.host.undoFolder!(id);
  assert.equal(await at.text("Plans/.Map.canvas.properties.md"), own("Plans/Map.canvas"));
});

test("a delete names the links in properties that break, and not the file's own", async () => {
  const at = await vault();
  assert.deepEqual((await at.host.planDelete!("Ada.md")).map(({ path, link }) => [path, link]), [["Plans/.Map.canvas.properties.md", "[[Ada]]"]]);
  const own = await vault({ "Map.canvas": MAP, ".Map.canvas.properties.md": '---\nabout: "[[Map.canvas]]"\n---\n' });
  assert.deepEqual(await own.host.planDelete!("Map.canvas"), []);
});

test("a link that YAML would misread stays, and the move says so", async () => {
  // In brackets without quotes a comma ends the name.
  const single = (name: string) => `---\nowner: [[${name}]]\n---\n`;
  const at = await vault({ "Ada.md": "# Ada\n", "People/Eva.md": "Eva\n", "Map.canvas": MAP, ".Map.canvas.properties.md": single("Ada"), "B.csv": "a\n", ".B.csv.properties.md": single("Map.canvas") }, true);
  const moved = await at.host.moveNote!("Ada.md", await revision(at, "Ada.md"), "O'Hara, Ada.md");
  assert.deepEqual(moved.unlinked, [".Map.canvas.properties.md"]);
  assert.equal(await at.text(".Map.canvas.properties.md"), single("Ada"), "never made unreadable");
  // A canvas moves another way, with the same care.
  assert.deepEqual((await at.host.moveNote!("Map.canvas", await revision(at, "Map.canvas"), "Map, new.canvas")).unlinked, [".B.csv.properties.md"]);
  assert.equal(await at.text(".B.csv.properties.md"), single("Map.canvas"));
  // Nothing is said when every link followed.
  assert.equal((await at.host.moveNote!("People/Eva.md", await revision(at, "People/Eva.md"), "People/Eve.md")).unlinked, undefined);
});

for (const zip of [false, true]) for (const objects of [false, true]) test(`an exported vault imported ${zip ? "as a ZIP" : "as a folder"} ${objects ? "with objects" : "as it is"} has the same properties`, async () => {
  const files: Record<string, string> = {
    ...FILES, "Books/Dune.md": "---\ntype: Book\nauthor: Frank\n---\n", "Books/Emma.md": "---\ntype: Book\nauthor: Jane\n---\n",
    "Data/Parts.csv": "a,b\n", "Data/.Parts.csv.properties.md": "---\nstatus: stock\n---\n",
  };
  const from = await vault(files);
  const { writeExport } = await import("../../src/vault-export.ts");
  const { webImportHost } = await import("../../src/import-host.ts");
  const { loadImport } = await import("../../src/core.ts");
  const { VaultList } = await import("../../src/vaults.ts");
  const parts: Uint8Array[] = [];
  await writeExport(from.store, { includeTrash: false, onProgress: () => {}, signal: new AbortController().signal } as never, async (bytes) => { parts.push(bytes.slice()); });
  const archive = await new Blob(parts as BlobPart[]).arrayBuffer();
  const picked = zip ? [{ name: "Old.zip", path: "Old.zip", size: archive.byteLength, arrayBuffer: async () => archive }]
    : await Promise.all((await from.paths()).map(async (path) => {
      const bytes = (await from.store.readBytes(path))!;
      return { name: path.split("/").pop()!, path: `Old/${path}`, size: bytes.length, arrayBuffer: async () => new Uint8Array(bytes).buffer };
    }));
  const to = await vault({});
  const kept = new Map<string, string>();
  const list = new VaultList({ getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) } as never);
  const host = webImportHost({ presets: async () => ({ presets: [], max: 2 }) } as never, list, () => {}, {
    call: async (name, inputs) => (await loadImport("pkm_import.wasm")).call(name, inputs), pick: async () => ({ label: "Old", zip, files: picked }),
    openStore: async () => ({ store: to.store }), deleteStore: async () => {}, newId: () => "a".repeat(32), initializeHearth: () => {}, opfsUnavailable: () => null,
  } as never);
  await (zip ? host.pickZip!("") : host.pickSource!(""));
  let choices: unknown;
  if (objects) {
    const { suggestions } = await host.suggest!("Old", "New");
    assert.equal(JSON.stringify(suggestions).includes(".properties.md"), false, "properties are suggested for nothing");
    choices = { types: suggestions.types.filter((type) => type.recommended).map(({ id, name, plural, icon }) => ({ name, plural, icon, from: [{ suggestion: id }] })) };
  }
  const { plan } = await host.preview("Old", "New", choices as never);
  assert.ok(plan);
  await host.run("Old", "New");
  for (const [file, name, props] of [["Plans/Map.canvas", "Map.canvas", PROPS], ["Data/Parts.csv", "Parts.csv", files["Data/.Parts.csv.properties.md"]]]) {
    const paths = await to.paths();
    const now = paths.find((path) => path.split("/").pop() === name)!;
    assert.ok(now, `${file}: ${paths}`);
    if (!objects) assert.equal(now, file);
    const beside = now.replace(/[^/]*$/, (leaf) => `.${leaf}.properties.md`);
    const text = await to.text(beside);
    assert.equal(objects ? text.replace(/\[\[[^\]]*Ada\]\]/, "[[Ada]]") : text, props);
  }
});

test("a new file takes no link from the properties of a canvas", async () => {
  const at = await vault({ "Map.canvas": MAP, ".Map.canvas.properties.md": '---\nwho: "[[Ada]]"\nsee: "[[Parts.csv]]"\n---\n', "Ann's/Ada.md": "", "Ann's/Parts.csv": "a,b\n" });
  await at.host.createNote!({ title: "Ada" } as never);
  await at.host.importAttachment!({ name: "Parts.csv", bytes: new TextEncoder().encode("a,b\n"), folder: "A" });
  assert.equal(await at.text(".Map.canvas.properties.md"), `---\nwho: "[[Ann's/Ada]]"\nsee: "[[Ann's/Parts.csv]]"\n---\n`);
});

test("a link YAML would read otherwise is left as it is and named", async () => {
  const at = await vault({ "Map.canvas": MAP, ".Map.canvas.properties.md": "---\nwho: [[Ada]]\nand: '[[Ada]]'\n---\n", "Ada.md": "" });
  const moved = await move(at, "Ada.md", "O'Hara, Ada.md");
  assert.deepEqual(moved.unlinked, [".Map.canvas.properties.md"]);
  assert.equal(await at.text(".Map.canvas.properties.md"), "---\nwho: [[Ada]]\nand: '[[O''Hara, Ada]]'\n---\n");
});

test("objects that change type bring the links in the properties of a canvas along", async () => {
  const type = (name: string) => `---\ntype: ${name}\nfrostflake:\n  plural: ${name}s\n---\n# {{title}}\n`;
  const at = await realVault({
    ".frostflake/notebook.json": '{"version":1,"kind":"objects"}',
    "Templates/Book.md": type("Book"), "Templates/Paper.md": type("Paper"),
    "Books/One.md": "---\ntype: Book\n---\n", "Books/Two.md": "---\ntype: Book\n---\n",
    "Map.canvas": MAP, ".Map.canvas.properties.md": "---\na: '[[Books/One]]'\nb: [[Books/Two]]\n---\n",
  }, { folders: true });
  const mode = { mode: "template" } as const;
  const one = await at.host.previewTypeChange!("Books/One.md", "Paper", mode);
  await at.host.applyTypeChange!("Books/One.md", "Paper", mode, one.id);
  assert.equal(await at.text(".Map.canvas.properties.md"), "---\na: '[[Papers/One]]'\nb: [[Books/Two]]\n---\n");
  const change = { action: "merge_types", from: "Book", into: "Paper", mapping: {}, add: [] } as const;
  const two = await at.host.previewBulkChange!(change as never);
  await at.host.applyBulkChange!(change as never, two.id);
  assert.equal(await at.text(".Map.canvas.properties.md"), "---\na: '[[Papers/One]]'\nb: [[Papers/Two]]\n---\n");
});

test("on a disk where both Unicode forms are one file, a rename to the other form keeps the properties", async () => {
  const { withCompanion } = await import("../../src/companions.ts");
  const key = (path: string) => path.normalize("NFC").toLowerCase();
  const disk = new Map<string, [string, Uint8Array]>();
  const put = (path: string, text: string) => disk.set(key(path), [path, new TextEncoder().encode(text)]);
  const store = {
    list: async () => [...disk.values()].map(([path]) => path),
    readBytes: async (path: string) => disk.get(key(path))?.[1] ?? null,
    writeIf: async (path: string, bytes: Uint8Array) => { disk.set(key(path), [path, bytes]); },
    removeIf: async (path: string) => { disk.delete(key(path)); },
    renameIf: async (from: string, to: string) => { const [, bytes] = disk.get(key(from))!; disk.delete(key(from)); disk.set(key(to), [to, bytes]); },
  };
  const from = "Caf\u00e9.canvas", to = "Cafe\u0301.canvas";
  put(from, MAP);
  put(`.${from}.properties.md`, PROPS);
  await withCompanion(store as unknown as Parameters<typeof withCompanion>[0], from, to, () => store.renameIf(from, to));
  assert.deepEqual([...await store.list()].sort(), [`.${to}.properties.md`, to].sort());
});
