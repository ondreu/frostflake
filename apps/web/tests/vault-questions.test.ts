import assert from "node:assert/strict";
import { test } from "node:test";
import { LARGE_VAULT, vaultQuestions, vaultSize } from "../src/vault-questions.ts";

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
type Fake = Parameters<typeof vaultQuestions>[1] extends (() => infer W) | undefined ? W : never;

function setup(answer: (worker: Fake, data: { id: number; name: string }) => void) {
  const seen = { here: 0, started: 0, ended: 0 };
  const ask = vaultQuestions(async () => { seen.here += 1; return [0, "here"]; }, () => {
    seen.started += 1;
    const worker = { onmessage: null, onerror: null, terminate: () => { seen.ended += 1; },
      postMessage: (data: { id: number; name: string }) => setTimeout(() => answer(worker, data)) } as unknown as Fake;
    return worker;
  }, 30);
  return { ask, seen };
}

test("a small vault is answered in place, a large one in the worker", async () => {
  const { ask, seen } = setup((worker, { id, name }) => worker.onmessage!({ data: { id, status: 0, text: name } } as never));
  assert.deepEqual(await ask("pkm_graph", {}, LARGE_VAULT), [0, "here"]);
  assert.deepEqual(await ask("pkm_similar_pairs", {}, 50), [0, "here"]);
  assert.equal(seen.started, 0);
  assert.deepEqual(await ask("pkm_similar_pairs", {}, 51), [0, "pkm_similar_pairs"], "comparing notes takes longer");
  const both = await Promise.all([ask("pkm_graph", {}, LARGE_VAULT + 1), ask("pkm_similar_pairs", {}, LARGE_VAULT + 1)]);
  assert.deepEqual(both, [[0, "pkm_graph"], [0, "pkm_similar_pairs"]]);
  assert.deepEqual(seen, { here: 2, started: 1, ended: 0 });
  await wait(60);
  assert.equal(seen.ended, 1, "it lets go of the notes when nothing is asked");
  await ask("pkm_graph", {}, LARGE_VAULT + 1);
  assert.equal(seen.started, 2);
  await wait(60);
});

test("a refusal is passed on; a worker that dies is not the end", async () => {
  const refused = setup((worker, { id }) => worker.onmessage!({ data: { id, error: "no" } } as never));
  await assert.rejects(refused.ask("pkm_graph", {}, LARGE_VAULT + 1), { message: "no" });
  await wait(40);
  const dies = setup((worker) => worker.onerror!({} as never));
  assert.deepEqual(await dies.ask("pkm_graph", {}, LARGE_VAULT + 1), [0, "here"]);
  const never = vaultQuestions(async () => [0, "here"], () => { throw new Error("no workers"); });
  assert.deepEqual(await never("pkm_graph", {}, LARGE_VAULT + 1), [0, "here"]);
});

test("one note of thousands of lines is a large vault, a handful of short ones is not", () => {
  assert.ok(vaultSize([{ text: "a line of an ordinary length in a note\n".repeat(6000) }]) > LARGE_VAULT);
  assert.ok(vaultSize(Array.from({ length: 40 }, () => ({ text: "word ".repeat(150) }))) <= LARGE_VAULT);
  assert.equal(vaultSize(Array.from({ length: 1200 }, () => ({ text: "" }))), 1200);
});
