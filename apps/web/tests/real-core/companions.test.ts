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
async function vault(files: Record<string, string> = FILES): Promise<Vault> {
  return realVault(files);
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
