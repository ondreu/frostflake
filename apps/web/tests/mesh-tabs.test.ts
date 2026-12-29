import assert from "node:assert/strict";
import { register } from "node:module";
import test, { mock } from "node:test";

register(new URL("./ts-transform-loader.mjs", import.meta.url).href, import.meta.url);

/** Web Locks as the browser grants them, in order and with `steal`. */
class Locks {
  private held = new Map<string, { lose: () => void }>();
  private waiting = new Map<string, (() => void)[]>();
  request(name: string, second: { steal?: boolean; ifAvailable?: boolean; signal?: AbortSignal } | (() => Promise<unknown>), third?: () => Promise<unknown>): Promise<unknown> {
    const [options, run] = third ? [second as { steal?: boolean; ifAvailable?: boolean; signal?: AbortSignal }, third] : [{}, second as () => Promise<unknown>];
    return new Promise((resolve, reject) => {
      const take = () => {
        const mine = { lose: () => reject(new DOMException("stolen", "AbortError")) };
        this.held.set(name, mine);
        void run().then(resolve, reject).finally(() => {
          if (this.held.get(name) !== mine) return;
          this.held.delete(name);
          this.waiting.get(name)?.shift()?.();
        });
      };
      if (options.steal) this.held.get(name)?.lose();
      else if (this.held.has(name)) {
        if (options.ifAvailable) return void (third as (lock: null) => unknown)(null);
        options.signal?.addEventListener("abort", () => reject(options.signal!.reason));
        this.waiting.set(name, [...this.waiting.get(name) ?? [], take]);
        return;
      }
      take();
    });
  }
}

/** Which workers were told to open the vault, and are still running. */
const opened: FakeWorker[] = [];
/** Which workers look for another device; they answer when a test says so. */
const joins: FakeWorker[] = [];
class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  over = false;
  postMessage({ id, request }: { id: number; request: [string] }) {
    if (request[0] === "join") return void joins.push(this);
    if (request[0] === "open") opened.push(this);
    queueMicrotask(() => this.say({ id, value: undefined }));
  }
  say(data: unknown) { if (!this.over) this.onmessage?.({ data }); }
  terminate() { this.over = true; }
}

const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true });
put("navigator", { locks: new Locks() });
put("Worker", FakeWorker);
put("BroadcastChannel", class { postMessage() {} close() {} });
put("addEventListener", () => {});
put("document", { addEventListener() {}, visibilityState: "visible" });
put("window", globalThis);
const { WebMesh } = await import("../src/mesh.ts");
const { withoutMesh } = await import("../src/mesh-state.ts");
const { webJoinHost } = await import("../src/mesh-join.ts");

const settled = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };
const later = async (ms: number) => { mock.timers.tick(ms); await settled(); };
const alive = () => opened.filter((worker) => !worker.over);

const free = async () => () => {};

test("a tab that lost the vault to another does not take it back while that one runs", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const vault = { id: "one", kind: "opfs", name: "notes" } as const;
  const [first, second] = [new WebMesh(vault, free), new WebMesh(vault, free)];
  first.start();
  second.start();
  await settled();
  assert.equal(opened.length, 1);
  opened[0].say({ failed: "not_owner" });
  await settled();
  assert.deepEqual([opened.length, opened[0].over], [2, true], "the tab that waited runs it now");
  for (let round = 0; round < 5; round++) await later(10 * 60_000);
  assert.deepEqual(alive(), [opened[1]], "and it alone");
  assert.equal(opened.length, 2);
  second.stop();
  await settled();
  assert.equal(alive().length, 1, "the first goes on once the second is closed");
  assert.equal(opened.length, 3);

  // One that crashed starts again by itself, in the same tab.
  opened[2].say({ failed: "crashed" });
  await later(10 * 60_000);
  assert.deepEqual([opened.length, alive().length], [4, 1]);

  // While a vault is deleted nobody runs it, however long that takes.
  let finish = () => {};
  const deleting = withoutMesh(vault.id, () => new Promise<void>((done) => { finish = done; }));
  await settled();
  assert.equal(alive().length, 0, "it stops at once");
  await later(10 * 60_000);
  assert.equal(alive().length, 0);
  finish();
  await deleting;
  await settled();
  assert.equal(alive().length, 1, "it goes on if the vault stayed");
  first.stop();
  mock.timers.reset();
});

test("a second try to join takes the place of the first in this tab, and is not taken for another tab", async () => {
  const here = { id: "two", kind: "opfs", name: "notes" } as const;
  const host = webJoinHost({ list: () => [] } as never, () => {}, here);
  const first = host.start("ABC-DEF-GHJ", "Browser", true).then(() => null, (error: Error) => error.message);
  await settled();
  assert.equal(joins.length, 1);
  const second = host.start("ABC-DEF-GHJ", "Browser", true).then(() => null, (error: Error) => error.message);
  await settled();
  assert.deepEqual([joins.length, joins[0].over, joins[1]?.over], [2, true, false], "the second runs, and the end of the first does not end it");
  assert.notEqual(await first, null);
  joins[1].say({ id: 0, value: undefined });
  assert.equal(await second, null);
});

test("an attempt that is left while it still loads lets go at once, so one click is enough afterwards", async () => {
  const here = { id: "three", kind: "opfs", name: "notes" } as const;
  const host = webJoinHost({ list: () => [] } as never, () => {}, here);
  await host.prepare!();
  const before = joins.length;
  void host.start("ABC-DEF-GHJ", "Browser", true).catch(() => undefined);
  await settled();
  assert.equal(joins.length, before + 1);
  await host.cancel();
  const again = webJoinHost({ list: () => [] } as never, () => {}, here);
  const next = again.start("ABC-DEF-GHJ", "Browser", true).then(() => null, (error: Error) => error.message);
  await settled();
  assert.deepEqual([joins.length, joins[before].over], [before + 2, true]);
  joins[before + 1].say({ id: 0, value: undefined });
  assert.equal(await next, null);
});
