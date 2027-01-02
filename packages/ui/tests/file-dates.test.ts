import assert from "node:assert/strict";
import { test } from "node:test";
import { fileEdited, noteTime } from "../src/file-dates.ts";
import type { NoteHost } from "../src/host.ts";

/** A host with one table and, once written, its properties. */
function vault(kind = "objects", properties: [string, unknown][] = [], disk = "2026-03-04T05:06:07Z") {
  const edits: Record<string, string>[] = [];
  const host = {
    notebookKind: async () => kind,
    readNote: async () => { if (!properties.length && !edits.length) throw { code: "note_missing" }; return { source: "x", revision: "1" }; },
    properties: async () => ({ properties: [...properties, ...edits.flatMap((each) => Object.entries(each))] }),
    askBase: async () => ({ groups: [{ rows: [{ cells: [disk, disk] }] }] }),
    planPropertyEdit: async (_source: string, { set }: { set: Record<string, string> }) => { edits.push(set); return { startByte: 0, endByte: 0, replacement: "" }; },
    editNote: async () => ({ revision: "2", source: "x" }),
    createCompanion: async () => ({ revision: "1", source: "" }),
  } as unknown as NoteHost;
  let now = Date.parse("2027-01-02T10:00:00Z");
  const runs: (() => void)[] = [];
  return { host, edits, pass: (ms: number) => { now += ms; },
    async edit(path: string, made = false) { fileEdited(host, path, made, () => now, (run) => runs.push(run)); runs.splice(0).forEach((run) => run()); await new Promise((done) => setTimeout(done, 5)); } };
}

test("a new table says when it was made, and once per sitting when it was changed", async () => {
  const { edit, edits, pass } = vault();
  const first = noteTime(new Date("2027-01-02T10:00:00Z"));
  await edit("Tables/Parts.csv", true);
  assert.deepEqual(edits, [{ created: first, updated: first }]);
  pass(60_000);
  await edit("Tables/Parts.csv");
  assert.equal(edits.length, 1, "the same sitting");
  pass(31 * 60_000);
  await edit("Tables/Parts.csv");
  assert.deepEqual(Object.keys(edits[1]), ["updated"], "when it was made stays");
  assert.match(edits[1].updated, /^2027-01-02T\d\d:32:00[+-]\d\d:\d\d$/);
});

test("a table made before its dates were kept takes the disk's word for the first", async () => {
  const { edit, edits } = vault();
  await edit("Map.canvas");
  assert.equal(edits[0].created, noteTime(new Date("2026-03-04T05:06:07Z")));
});

test("nothing is written in a folder notebook, for a template or for a note", async () => {
  const folders = vault("folders");
  await folders.edit("Parts.csv");
  const objects = vault();
  for (const path of ["Templates/Table.csv", "Note.md", "photo.png"]) await objects.edit(path);
  assert.deepEqual([...folders.edits, ...objects.edits], []);
});
