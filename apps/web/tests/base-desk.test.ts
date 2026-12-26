import assert from "node:assert/strict";
import { test } from "node:test";
import { baseDesk } from "../src/base-desk.ts";
import type { BaseOrder, BaseReply } from "../src/base-worker.ts";

/** A worker that answers when it is let to, and writes down what it was asked. */
function fakeWorker() {
  const orders: BaseOrder[] = [];
  let hold: Promise<void> = Promise.resolve();
  let broken = false, ended = 0;
  const worker = {
    onmessage: null as ((event: MessageEvent<BaseReply>) => void) | null,
    onerror: null as ((event: ErrorEvent) => void) | null,
    postMessage(order: BaseOrder) {
      orders.push(order);
      void hold.then(() => {
        const value = order.op === "look" ? false : order.op === "pkm_base_ask" ? JSON.stringify({ id: "7", total: 5, groups: [] })
          : order.op === "pkm_base_page" ? JSON.stringify({ paths: ["a.md"] }) : null;
        const reply = broken ? { id: order.id, failed: "RuntimeError" } : { id: order.id, value };
        this.onmessage?.({ data: reply } as MessageEvent<BaseReply>);
      });
    },
    terminate() { ended += 1; },
  };
  return { worker, orders, asked: () => orders.filter((order) => order.op === "pkm_base_ask"), ended: () => ended, break: () => { broken = true; },
    wait: () => { let go = () => {}; hold = new Promise((done) => { go = done; }); return go; } };
}
const paths = Array.from({ length: 2_000 }, (_, at) => `Note ${at}.md`);
const store = { name: "vault", sharedByName: true, list: async () => paths, files: async () => [], read: async () => { throw new Error("the page read a note of a large vault"); } };
const question = (view: number) => ({ base: null, ask: { view }, now_ms: 0 });

test("a question that was withdrawn before its turn is never asked", async () => {
  const fake = fakeWorker();
  const desk = baseDesk(store as never, async () => null, () => fake.worker as never);
  const go = fake.wait();
  const first = desk.ask(question(0), null);
  const outdated = new AbortController();
  const second = desk.ask(question(1), null, outdated.signal);
  const third = desk.ask(question(2), null);
  outdated.abort();
  await assert.rejects(second, { code: "stopped" });
  go();
  assert.equal((await first).total, 5);
  await third;
  assert.deepEqual(fake.asked().map((order) => (order as { request: { ask: { view: number } } }).request.ask.view), [0, 2]);
  desk.end();
});

test("more of an answer is given by its id until the rows are somewhere else", async () => {
  const fake = fakeWorker();
  const desk = baseDesk(store as never, async () => null, () => fake.worker as never);
  const { id } = await desk.ask(question(0), null);
  assert.deepEqual(await desk.page(id!, {}), { paths: ["a.md"] });
  desk.end();
  assert.equal(fake.ended(), 1);
  assert.equal(await desk.page(id!, {}), null);
});

test("the worker goes when nobody asked for a while, and comes back", async () => {
  let started = 0;
  const fakes = [fakeWorker(), fakeWorker()];
  const desk = baseDesk(store as never, async () => null, () => fakes[started++].worker as never, 10);
  await desk.ask(question(0), null);
  await new Promise((done) => setTimeout(done, 40));
  assert.equal(fakes[0].ended(), 1);
  assert.equal((await desk.ask(question(0), null)).total, 5);
  assert.equal(started, 2);
  desk.end();
});
