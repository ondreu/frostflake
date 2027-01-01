import assert from "node:assert/strict";
import { test } from "node:test";
import { LONG_NOTE, longNotes } from "../src/long-notes.ts";
import { vaultQuestions } from "../src/vault-questions.ts";

const long = "a line\n".repeat(LONG_NOTE / 7 + 1);
const core = () => {
  const seen: string[] = [];
  return { seen, own: {
    blocks: (source: string) => { seen.push("blocks"); return [{ start: source.length }]; },
    comments: () => { seen.push("comments"); return []; },
    tasks: async (_source: string, request: unknown) => { seen.push("tasks"); return request; },
  } as unknown as Parameters<typeof longNotes>[0] };
};

test("a long note is read in the worker, a short one on the page", async () => {
  const { seen, own } = core();
  const asked: unknown[] = [];
  const texts = longNotes(own, async (name, request) => { asked.push([name, (request as { tasks?: unknown }).tasks]); return [0, "[1]"]; });
  assert.deepEqual(await texts.blocks("short"), [{ start: 5 }]);
  assert.deepEqual(seen, ["blocks"]);
  assert.deepEqual(await texts.blocks(long), [1]);
  assert.deepEqual(await texts.comments(long), [1]);
  assert.deepEqual(await texts.tasks(long, { op: "list" } as never), [1]);
  assert.deepEqual(seen, ["blocks"], "the page's thread read nothing of the long note");
  assert.deepEqual(asked, [["blocks", undefined], ["comments", undefined], ["tasks", { op: "list" }]]);
});

test("a refusal from the worker is the core's own", async () => {
  const texts = longNotes(core().own, async () => [1, JSON.stringify({ kind: "invalid", message: "no" })]);
  await assert.rejects(texts.tasks(long, {} as never), { kind: "invalid", message: "no" });
});

test("without a worker the page reads the note itself", async () => {
  const { seen, own } = core();
  const texts = longNotes(own, vaultQuestions(async (name, request) =>
    [0, JSON.stringify(await (own as never as Record<string, (source: string) => unknown>)[name]((request as { source: string }).source))], () => { throw new Error("no workers"); }));
  assert.deepEqual(await texts.blocks(long), [{ start: long.length }]);
  assert.deepEqual(seen, ["blocks"]);
});

test("a worker that cannot load the core leaves the note to the page", async () => {
  const { seen, own } = core();
  let asked = 0;
  const broken = { onmessage: null, onerror: null, terminate: () => {}, postMessage({ id }: { id: number }) {
    asked += 1;
    setTimeout(() => (this.onmessage as never as (event: unknown) => void)({ data: { id, error: "Failed to fetch" } }));
  } };
  const texts = longNotes(own, vaultQuestions(async () => { throw new Error("not asked"); }, () => broken as never, 10));
  assert.deepEqual(await texts.blocks(long), [{ start: long.length }]);
  assert.deepEqual(await texts.comments(long), []);
  assert.deepEqual(seen, ["blocks", "comments"]);
  assert.equal(asked, 1, "the next questions do not wait for it again");
});

test("a worker that never answers holds up no save for long", async () => {
  const { seen, own } = core();
  const texts = longNotes(own, () => new Promise(() => {}), 20);
  assert.deepEqual(await texts.blocks(long), [{ start: long.length }]);
  assert.deepEqual(seen, ["blocks"]);
});
