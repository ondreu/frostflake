import assert from "node:assert/strict";
import { test } from "node:test";
import { ARTIFACT_VM_SPARES, ARTIFACT_VM_SPARE_MS, startArtifactVm, warmArtifactVm } from "../src/artifact-vm.ts";

class FakeWorker {
  static last: FakeWorker;
  static made: FakeWorker[] = [];
  sent: { type: string }[] = [];
  gone = false;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { FakeWorker.last = this; FakeWorker.made.push(this); }
  postMessage(message: { type: string }) { this.sent.push(message); }
  terminate() { this.gone = true; }
  says(data: unknown) { this.onmessage?.({ data }); }
}

function start() {
  const errors: string[] = [];
  startArtifactVm("load()", { initialDom: { tag: "body", id: "b", attrs: {}, children: [] } as never,
    onSnapshot() {}, onRequest() {}, onError: (reason) => errors.push(reason) });
  return { errors, worker: FakeWorker.made.find((worker) => worker.sent.length) ?? FakeWorker.last };
}

test("a slow device that loads the sandbox late is not taken for a page that works too long", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const before = globalThis.Worker;
  globalThis.Worker = FakeWorker as never;
  try {
    const slow = start();
    context.mock.timers.tick(12_000);
    assert.deepEqual(slow.errors, []);
    slow.worker.says({ type: "ready" });
    assert.equal(slow.worker.sent[0].type, "start");
    // From here on it is the artifact's own code, with the same 5 seconds as ever.
    context.mock.timers.tick(4_999);
    assert.deepEqual(slow.errors, []);
    context.mock.timers.tick(1);
    assert.deepEqual(slow.errors, ["timeout"]);
    assert.ok(slow.worker.gone);

    const never = start();
    context.mock.timers.tick(30_000);
    assert.deepEqual(never.errors, ["worker"], "it says that the sandbox did not start, not that the code was slow");
    assert.ok(never.worker.gone);
  } finally { globalThis.Worker = before; }
});

/** Runs `test` with workers that load only when told, and none left from before. */
function withWorkers(context: { mock: { timers: { enable(options: object): void; tick(ms: number): void } } }, run: (tick: (ms: number) => void) => void) {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const before = globalThis.Worker;
  globalThis.Worker = FakeWorker as never;
  FakeWorker.made = [];
  try { run((ms) => context.mock.timers.tick(ms)); } finally { context.mock.timers.tick(60_000); globalThis.Worker = before; }
}
const begin = () => {
  const errors: string[] = [];
  const handle = startArtifactVm("load()", { initialDom: { tag: "body", id: "b", attrs: {}, children: [] } as never,
    onSnapshot() {}, onRequest() {}, onError: (reason) => errors.push(reason) });
  return { errors, handle };
};
const starts = () => FakeWorker.made.map((worker) => worker.sent.filter(({ type }) => type === "start").length);

test("a sandbox that was loaded before starts its page at once, and each page has its own", (context) => withWorkers(context, () => {
  warmArtifactVm(2);
  assert.equal(FakeWorker.made.length, 2);
  assert.deepEqual(starts(), [0, 0], "nothing of any page is in a sandbox that waits");
  for (const worker of FakeWorker.made) worker.says({ type: "ready" });
  const first = begin();
  assert.deepEqual(starts(), [1, 0], "it started without waiting for anything to load");
  begin();
  begin();
  assert.equal(FakeWorker.made.length, 3, "a third page gets a new one");
  assert.deepEqual(starts(), [1, 1, 0]);
  // A page that ends takes its sandbox with it: no other page ever gets it.
  first.handle.terminate();
  assert.ok(FakeWorker.made[0].gone);
  begin();
  assert.equal(FakeWorker.made.length, 4);
  assert.deepEqual(starts(), [1, 1, 0, 0]);
}));

test("a page given to a sandbox that is still loading starts once, when it is ready", (context) => withWorkers(context, (tick) => {
  warmArtifactVm(1);
  const page = begin();
  tick(ARTIFACT_VM_SPARE_MS);
  assert.ok(!FakeWorker.made[0].gone, "it is the page's now, not a spare");
  FakeWorker.made[0].says({ type: "ready" });
  FakeWorker.made[0].says({ type: "ready" });
  assert.deepEqual(starts(), [1]);
  tick(5_000);
  assert.deepEqual(page.errors, ["timeout"], "the same 5 seconds as ever");
}));

test("sandboxes nobody asked for end, are few, and one that did not load is not given to a page", (context) => withWorkers(context, (tick) => {
  warmArtifactVm(50);
  assert.equal(FakeWorker.made.length, ARTIFACT_VM_SPARES);
  FakeWorker.made[0].onerror?.();
  FakeWorker.made[1].says({ type: "error", code: "worker" });
  assert.ok(FakeWorker.made[0].gone && FakeWorker.made[1].gone);
  begin();
  assert.ok(!FakeWorker.made[2].gone);
  tick(ARTIFACT_VM_SPARE_MS);
  assert.deepEqual(FakeWorker.made.map(({ gone }) => gone), [true, true, false, true, true, true]);
}));
