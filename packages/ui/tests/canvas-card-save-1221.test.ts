import assert from "node:assert/strict";
import { test } from "node:test";
import { writeCardText } from "../src/canvas-card-save.ts";

const board = (text: string | null) => JSON.stringify({
  nodes: [
    ...(text === null ? [] : [{ id: "a", type: "text", text, x: 0, y: 0, width: 200, height: 100 }]),
    { id: "b", type: "text", text: "Other", x: 240, y: 0, width: 200, height: 100 },
  ], edges: [],
});

/** One file; `race` runs once, between the read and the write. */
function vault(source: string, race?: (file: { source: string; revision: number }) => void) {
  const file = { source, revision: 0 };
  const host = {
    async readNote(path: string) { return { path, source: file.source, revision: String(file.revision) }; },
    async planCanvasChanges(before: string, changes: any[]) {
      const canvas = JSON.parse(before);
      for (const change of changes) {
        if (change.op === "add") canvas.nodes.push(change.node);
        else canvas.nodes.find((node: any) => node.id === change.id).text = change.text;
      }
      const after = JSON.stringify(canvas);
      return after === before ? null : { startByte: 0, endByte: 0, replacement: after };
    },
    async editNote(request: any) {
      const once = race; race = undefined; once?.(file);
      if (request.revision !== String(file.revision)) throw { kind: "conflict" };
      file.source = request.patches[0].replacement;
      file.revision += 1;
      return { path: request.path, source: file.source, revision: String(file.revision) };
    },
  };
  return { file, host: host as never, texts: () => JSON.parse(file.source).nodes.map((node: any) => node.text) };
}

test("a card's text is written while the file still holds what its editor read", async () => {
  const { host, texts } = vault(board("Old"));
  assert.equal((await writeCardText(host, "B.canvas", "a", "New", { text: "Old" }, false)).kind, "saved");
  assert.deepEqual(texts(), ["New", "Other"]);
});

test("an outside change blocks an open editor and writes nothing", async () => {
  const { host, file } = vault(board("Outside"));
  assert.equal((await writeCardText(host, "B.canvas", "a", "Mine", { text: "Old" }, false)).kind, "blocked");
  assert.equal(file.source, board("Outside"));
});

test("closing after an outside change keeps both texts, in a card that hides no other", async () => {
  const { host, file, texts } = vault(board("Outside"));
  const outcome = await writeCardText(host, "B.canvas", "a", "Mine", { text: "Old" }, true);
  assert.equal(outcome.kind, "rescued");
  assert.deepEqual(texts(), ["Outside", "Other", "Mine"]);
  const starts = JSON.parse(file.source).nodes.map((node: any) => `${node.x},${node.y}`);
  assert.equal(new Set(starts).size, starts.length);
});

test("closing after the card was deleted elsewhere keeps the typed text", async () => {
  const { host, texts } = vault(board(null));
  assert.equal((await writeCardText(host, "B.canvas", "a", "Mine", { text: "Old" }, true)).kind, "rescued");
  assert.deepEqual(texts(), ["Other", "Mine"]);
});

test("an outside change between the read and the write is compared again, not overwritten", async () => {
  const { host, texts } = vault(board("Old"), (file) => { file.source = board("Outside"); file.revision += 1; });
  assert.equal((await writeCardText(host, "B.canvas", "a", "Mine", { text: "Old" }, false)).kind, "blocked");
  assert.deepEqual(texts(), ["Outside", "Other"]);
});
