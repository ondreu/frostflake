import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { fileMoved, findFile, forgetFiles, isUnsaved, keepFiles, lookAtFiles, askWith, mayLeave, openFile, placeBeside, unsavedFiles, watchFiles, type OpenFile, type Work } from "../src/open-files.ts";

function marked(path: string): { file: OpenFile; log: string[] } {
  const log: string[] = [];
  const file = openFile(path);
  const work: Work = { async save() { log.push("save"); return true; }, moved(from, to) { log.push(`${from}>${to}`); }, release() { log.push("release"); } };
  file.work = work;
  file.set({ unsaved: true });
  return { file, log };
}
beforeEach(() => forgetFiles());

test("unsaved marks outlive their page; what was only read does not", () => {
  const { file, log } = marked("a.png");
  const gone = file.attach();
  gone();
  assert.equal(file.work !== null, true);
  assert.deepEqual(log, []);
  file.set({ unsaved: false });
  assert.equal(file.work, null);
  assert.deepEqual(log, ["release"]);
});

test("a file with unsaved marks is kept although no tab names it, others are let go", () => {
  marked("a.png");
  openFile("b.png");
  keepFiles(new Set());
  assert.equal(findFile("a.png")?.state.unsaved, true);
  assert.equal(findFile("b.png"), undefined);
});

test("a new name takes the file, its work and the note it was opened from along", () => {
  const { file, log } = marked("Files/a.png");
  file.set({ spot: { from: "Note.md", path: "Files/a.png", nth: 0, of: 1 } });
  fileMoved("Files/a.png", "Files/b.png");
  fileMoved("Note.md", "Other.md");
  assert.equal(isUnsaved("Files/b.png"), true);
  assert.equal(findFile("Files/a.png"), undefined);
  assert.deepEqual(file.state.spot, { from: "Other.md", path: "Files/b.png", nth: 0, of: 1 });
  assert.equal(log[0], "Files/a.png>Files/b.png");
});

test("of two files that come to one name, the one with unsaved marks stays in sight", () => {
  marked("a.png");
  openFile("b.png");
  fileMoved("b.png", "a.png");
  assert.equal(findFile("a.png")?.state.unsaved, true);
});

test("leaving asks only about unsaved marks, and never leaves them when nobody can be asked", async () => {
  assert.equal(await mayLeave(), true);
  const { file } = marked("a.png");
  openFile("b.png");
  assert.equal(await mayLeave(), false);
  const asked: string[][] = [];
  const stop = askWith(async (files) => { asked.push(files.map(({ state }) => state.path)); return true; });
  assert.equal(await mayLeave([findFile("b.png")!]), true);
  assert.deepEqual(asked, []);
  assert.equal(await mayLeave(), true);
  assert.deepEqual(asked, [["a.png"]]);
  stop();
  file.discard();
  assert.deepEqual(unsavedFiles(), []);
});

test("a file changed or deleted elsewhere is noticed, and one that only cannot be looked at is not called gone", async () => {
  const { file } = marked("a.png");
  const changed: string[] = [];
  let info: { size: number; modified: number } | Error = { size: 1, modified: 1 };
  let read: unknown = new Error("offline");
  const host = { async fileInfo() { if (info instanceof Error) throw info; return info; }, async readAttachment() { if (read instanceof Error) throw read; return read; } };
  const look = () => lookAtFiles(host, (path) => changed.push(path));
  await look();
  await look();
  assert.deepEqual(changed, []);
  info = { size: 2, modified: 2 };
  await look();
  assert.deepEqual(changed, ["a.png"]);
  info = new Error("no answer");
  await look();
  assert.equal(file.state.gone, false);
  read = Object.assign(new Error("The file is gone."), { code: "not_found" });
  await look();
  assert.equal(file.state.gone, true);
  assert.equal(file.state.unsaved, true);
  info = { size: 2, modified: 2 };
  await look();
  assert.equal(file.state.gone, false);
});

test("the marks of a deleted file never bring its name or its folder back, whoever deleted it", async () => {
  const host = (entries: number | null, there = false) => ({
    readAttachment: async () => { if (!there) throw { code: "not_found" }; return {}; },
    listFolder: async () => {
      if (entries === null) throw { code: "not_found" };
      return { folder: "", entries: Array(entries).fill({}), next_cursor: null };
    },
  }) as never;
  const edited = "station (edited).png";
  assert.deepEqual(await placeBeside(host(3, true), "Files/station (edited).png", edited), { name: edited, folder: "Files" });
  assert.deepEqual(await placeBeside(host(3), "Files/station.png", edited), { name: edited, folder: "Files" });
  assert.deepEqual(await placeBeside(host(3), "Files/Station (edited).png", edited), { name: "station (edited) 2.png", folder: "Files" });
  assert.deepEqual(await placeBeside(host(3), "Files/station (edited) 2.png", edited), { name: "station (edited) 3.png", folder: "Files" });
  // Named, or the import would make the usual folder again.
  for (const gone of [0, null]) assert.deepEqual(await placeBeside(host(gone), "Attachments/station (edited).png", edited), { name: "station (edited) 2.png", folder: "" });
});

test("a PDF that was read stands beside its page, and goes with it", async () => {
  const pdf = {} as NonNullable<OpenFile["state"]["pdf"]>;
  const file = openFile("a.pdf");
  const gone = file.attach();
  file.set({ pdf });
  let told = 0;
  const stop = watchFiles(() => { told += 1; });
  gone();
  assert.equal(file.state.pdf, null);
  assert.equal(told, 1, "the side panel hears of it");
  const again = file.attach();
  file.set({ pdf, unsaved: true });
  again();
  assert.equal(file.state.pdf, pdf, "unsaved marks keep it");
  file.discard();
  assert.equal(file.state.pdf, null);
  stop();
});
