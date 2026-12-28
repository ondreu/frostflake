import assert from "node:assert/strict";
import { test } from "node:test";
import type { NoteHost, PathAsk } from "../src/host.ts";
import { findIn, noteLink, numbered, PathFinder, pathsThere } from "../src/vault-paths.ts";

const PATHS = ["Bases/Work.base", "Café/Déjà vu.md", "Inbox/202612261030.md", "Plan 2.md", "Plan.md", "Plans/Plan 3.md", "Sketch.excalidraw.md", "pic.PNG"];
const found = (ask: PathAsk) => findIn(PATHS, ask).paths;

test("paths are found as the core finds them", () => {
  // The same cases are in `pkm-vault-fs/src/paths.rs`.
  assert.deepEqual(found({ endings: [".md"], without: [".excalidraw.md"] }), ["Café/Déjà vu.md", "Inbox/202612261030.md", "Plan 2.md", "Plan.md", "Plans/Plan 3.md"]);
  assert.deepEqual(found({ words: "cafe DEJA" }), ["Café/Déjà vu.md"]);
  assert.deepEqual(found({ endings: [".png"] }), ["pic.PNG"]);
  assert.deepEqual(found({ names: ["plan", "Work.base"] }), ["Bases/Work.base", "Plan.md"]);
  assert.deepEqual(found({ folder: "Plans/" }), ["Plans/Plan 3.md"]);
  assert.deepEqual(found({ folder: "", direct: true, words: "plan" }), ["Plan 2.md", "Plan.md"]);
  assert.deepEqual(found({ outside: "Plans", words: "plan" }), ["Plan 2.md", "Plan.md"]);
  assert.deepEqual(found({ captured: true }), ["Inbox/202612261030.md"]);
  assert.deepEqual(found({ folders: true }), ["Bases", "Café", "Inbox", "Plans"]);
  assert.deepEqual(findIn(PATHS, { words: "plan", limit: 1 }), { paths: ["Plan 2.md"], total: 3 });
});

const host = (paths: string[]) => {
  const asks: PathAsk[] = [];
  return { asks, host: {
    listPaths: async () => { throw new Error("the whole list never comes to the window"); },
    findPaths: async (_list: string, wanted: PathAsk[]) => { asks.push(...wanted); return wanted.map((ask) => findIn(paths, ask)); },
    pathsThere: async (wanted: string[]) => wanted.filter((path) => paths.includes(path)),
  } as unknown as NoteHost };
};

test("a free name is found without the list", async () => {
  const many = Array.from({ length: 150 }, (_, at) => `Notes/${at ? `Untitled ${at + 1}` : "Untitled"}.md`);
  const taken = await numbered(host(many).host, "Untitled");
  assert.equal(taken.length, 150);
  assert.deepEqual(await numbered(host(["Else.md"]).host, "Untitled"), []);
});

test("which files are there is asked for those files only", async () => {
  assert.deepEqual([...await pathsThere(host(PATHS).host, ["Plan.md", "Gone.md"])], ["Plan.md"]);
});

test("a picker in a small vault asks once, in a large one for what is typed", async () => {
  const small = host(PATHS);
  const one = new PathFinder(small.host, {});
  assert.equal(await one.find(), true);
  assert.equal(await one.find("plan"), false);
  assert.equal(small.asks.length, 1);
  const large = host(Array.from({ length: 9_000 }, (_, at) => `Note ${at}.md`));
  const two = new PathFinder(large.host, {});
  await two.find();
  assert.equal(two.all, false);
  assert.equal(two.paths?.length, 2_000);
  await two.find("8765");
  assert.deepEqual(two.paths, ["Note 8765.md"]);
  assert.equal(two.total, 1);
});

test("a link is a name only when no other note has it, and gets its folder when another has, or nobody can say", async () => {
  const host = (paths: string[]) => ({ listPaths: async () => paths }) as unknown as NoteHost;
  assert.equal(await noteLink(host(["Work/Plan.md", "Home/Tax.md"]), "Work/Plan.md"), "[[Plan]]");
  assert.equal(await noteLink(host(["Work/Plan.md", "Home/plan.md"]), "Work/Plan.md"), "[[Work/Plan]]");
  const broken = { listPaths: async () => { throw new Error("busy"); } } as unknown as NoteHost;
  assert.equal(await noteLink(broken, "Work/Plan.md"), "[[Work/Plan]]");
});
