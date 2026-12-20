import assert from "node:assert/strict";
import test from "node:test";
import { persistenceState, requestPersistence } from "../src/persistence.ts";

function fake(persisted: boolean, grant: boolean | Error) {
  const calls: string[] = [];
  return {
    calls,
    api: {
      async persisted() { calls.push("persisted"); return persisted; },
      async persist() {
        calls.push("persist");
        if (grant instanceof Error) throw grant;
        persisted = grant;
        return grant;
      },
    },
  };
}

test("a notebook asks the browser for persistent storage when it is not yet granted", async () => {
  const granted = fake(false, true);
  assert.equal(await requestPersistence(granted.api), "persisted");
  assert.deepEqual(granted.calls, ["persisted", "persist"]);
  const refused = fake(false, false);
  assert.equal(await requestPersistence(refused.api), "best-effort");
});

test("an already persistent origin is not asked again, and failures never throw", async () => {
  const already = fake(true, true);
  assert.equal(await requestPersistence(already.api), "persisted");
  assert.deepEqual(already.calls, ["persisted"]);
  assert.equal(await requestPersistence(fake(false, new Error("blocked")).api), "best-effort");
  assert.equal(await requestPersistence(undefined), "unsupported");
  assert.equal(await requestPersistence({}), "unsupported");
  assert.equal(await persistenceState({ persisted: async () => { throw new Error("x"); } }), "best-effort");
});
