import assert from "node:assert/strict";
import { test } from "node:test";
import type { Json, NoteHost, ObjectType } from "../src/host.ts";
import { applyChanges, carryMode, carryRows, carryTo, changeTypes, updateType } from "../src/type-changes.ts";

const idea: ObjectType = { name: "Idea", plural: "Ideas", icon: "lightbulb", folder: "Ideas", file_name: "{{title}}", template: "Templates/Idea.md", base: "Views/Ideas.base",
  properties: [{ key: "status", kind: "text", choices: ["new"] }], view: { kind: "table", columns: ["status"], sort: [] } };

/** A host that writes down what it was asked, refusing at one step. */
function recorder(refuse = "") {
  const log: string[] = [];
  let id = 0;
  const step = (name: string) => { if (name === refuse) throw { code: "conflict" }; log.push(name); };
  const host = {
    async previewSchemaChange(type: string, change: { action: string }) { return { id: `${type}:${change.action}`, files: [], registry_revision: null }; },
    async applySchemaChange(type: string, change: { action: string }) { step(`apply ${type} ${change.action}`); return { id: `s${++id}`, files: [] }; },
    async undoSchemaChange(receipt: string) { step(`undo ${receipt}`); },
    async previewTypeChange(path: string, type: string) { return { id: path, from: path, to: path.replace("Books", `${type}s`), links: [] }; },
    async applyTypeChange(path: string) { step(`move ${path}`); return { id: `t:${path}`, files: [] }; },
    async undoTypeChange(receipt: string) { step(`undo ${receipt}`); },
  } as unknown as NoteHost;
  return { host, log };
}

test("changing a type keeps every property without a place in the new one", () => {
  const notes: [string, Json][][] = [[["type", "Book"], ["status", "Read"], ["rating", 5], ["shelf", null]], [["type", "Book"], ["rating", 4]]];
  const rows = carryRows(notes, idea);
  // Before, what the new type does not know was dropped unless each row was changed by hand.
  assert.deepEqual(rows, [{ from: "status", values: ["Read"], to: "status" }, { from: "rating", values: ["5", "4"], to: undefined }]);
  assert.deepEqual(carryMode(rows, notes[0]), { mode: "map", mapping: { status: "status" } });
  assert.deepEqual(carryMode(rows, notes[1]), { mode: "map", mapping: {} });
  assert.deepEqual(carryMode(carryTo(rows, "rating", null), notes[1]), { mode: "map", mapping: { rating: null } });
  assert.deepEqual(carryTo(rows, "rating", "status").map((row) => row.to), [undefined, "status"]);
});

test("a refused step takes the ones before it back", async () => {
  const { host, log } = recorder("apply Tome define");
  await assert.rejects(applyChanges(host, "Book", [{ action: "rename_type", to: "Tome", plural: "Tomes" }, { action: "define", key: "a", kind: "text" }]));
  assert.deepEqual(log, ["apply Book rename_type", "undo s1"]);
});

test("the Undo of several changes runs from the last to the first", async () => {
  const { host, log } = recorder();
  const { undo } = await applyChanges(host, "Book", [{ action: "remove", key: "a" }, { action: "remove", key: "b" }]);
  await undo();
  assert.deepEqual(log.slice(2), ["undo s2", "undo s1"]);
});

test("many objects change type until one is refused; what moved can still go back", async () => {
  const { host, log } = recorder("move Books/C.md");
  const result = await changeTypes(host, ["Books/A.md", "Books/B.md", "Books/C.md", "Books/D.md"], "Idea", () => ({ mode: "template" }));
  assert.deepEqual(result.moved.map(({ to }) => to), ["Ideas/A.md", "Ideas/B.md"]);
  assert.deepEqual(result.problem, { code: "conflict" });
  await result.undo();
  assert.deepEqual(log.slice(2), ["undo t:Books/B.md", "undo t:Books/A.md"]);
});

test("a new icon sends the whole definition, so nothing of the type is emptied", async () => {
  let sent: Record<string, unknown> = {};
  await updateType({ updateObjectType: async (request: Record<string, unknown>) => { sent = request; } } as unknown as NoteHost, { ...idea, template_revision: "r1" }, { icon: "star" });
  assert.deepEqual({ ...sent, expected_revision: undefined, type: undefined }, { ...idea, icon: "star", color: null, expected_revision: undefined, type: undefined });
  assert.equal(sent.expected_revision, "r1");
});

test("a link that could not be written is named once the type is changed", async () => {
  const { host } = recorder();
  const plain = host.previewTypeChange!;
  host.previewTypeChange = async (...ask) => ({ ...await plain(...ask), unwritten: [{ path: "Log.md", start_byte: 0, end_byte: 1, reason: "unrepresentable" }] });
  assert.deepEqual((await changeTypes(host, ["Books/A.md"], "Idea", () => ({ mode: "template" }))).unlinked, ["Log.md"]);
});
