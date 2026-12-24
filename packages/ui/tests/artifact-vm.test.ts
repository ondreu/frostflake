import assert from "node:assert/strict";
import { test } from "node:test";
import { startArtifactVm } from "../src/artifact-vm.ts";

class FakeWorker {
  static last: FakeWorker;
  sent: { type: string }[] = [];
  gone = false;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { FakeWorker.last = this; }
  postMessage(message: { type: string }) { this.sent.push(message); }
  terminate() { this.gone = true; }
  says(data: unknown) { this.onmessage?.({ data }); }
}

function start() {
  const errors: string[] = [];
  startArtifactVm("load()", { initialDom: { tag: "body", id: "b", attrs: {}, children: [] } as never,
    onSnapshot() {}, onRequest() {}, onError: (reason) => errors.push(reason) });
  return { errors, worker: FakeWorker.last };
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
