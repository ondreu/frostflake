import { test } from "node:test";
import assert from "node:assert/strict";
import { createStarter } from "../src/sync-start.ts";

type Settings = { server: string };
type Sync = { started: number };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

test("concurrent starts share one settings load and one engine", async () => {
  const load = deferred<Settings | null>();
  let loads = 0;
  let created = 0;
  let started = 0;
  let current: Sync | null = null;
  const starter = createStarter<Settings, Sync>({
    load: () => { loads += 1; return load.promise; },
    current: () => current,
    create: () => { created += 1; return { started: 0 }; },
    set: (sync) => { current = sync; },
    start: (sync) => { started += 1; sync.started += 1; },
    report: () => {},
  });
  const first = starter.start();
  const second = starter.start();
  load.resolve({ server: "http://127.0.0.1:1" });
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a, b);
  assert.equal(loads, 1);
  assert.equal(created, 1);
  assert.equal(started, 1);
});

test("an engine that already exists is returned without reading settings", async () => {
  let loads = 0;
  const existing: Sync = { started: 1 };
  const starter = createStarter<Settings, Sync>({
    load: () => { loads += 1; return Promise.resolve({ server: "x" }); },
    current: () => existing,
    create: () => { throw new Error("must not create"); },
    set: () => { throw new Error("must not set"); },
    start: () => { throw new Error("must not start"); },
    report: () => {},
  });
  assert.equal(await starter.start(), existing);
  assert.equal(loads, 0);
});

test("a failed settings load is retried and then reported as clear", async () => {
  let loads = 0;
  let problems: (string | null)[] = [];
  let current: Sync | null = null;
  const starter = createStarter<Settings, Sync>({
    load: () => {
      loads += 1;
      return loads === 1 ? Promise.reject(new Error("the secret store is blocked")) : Promise.resolve({ server: "x" });
    },
    current: () => current,
    create: () => ({ started: 0 }),
    set: (sync) => { current = sync; },
    start: (sync) => { sync.started += 1; },
    report: (problem) => { problems.push(problem); },
    retryDelayMs: 1,
  });
  const sync = await starter.start();
  assert.ok(sync);
  assert.equal(loads, 2);
  assert.equal(starter.problem(), null);
  assert.deepEqual(problems, [null]);
});

test("a settings load that keeps failing reports the problem and can be retried", async () => {
  let loads = 0;
  let current: Sync | null = null;
  const starter = createStarter<Settings, Sync>({
    load: () => { loads += 1; return Promise.reject(new Error("the secret store is blocked")); },
    current: () => current,
    create: () => ({ started: 0 }),
    set: (sync) => { current = sync; },
    start: () => {},
    report: () => {},
    retryDelayMs: 1,
  });
  assert.equal(await starter.start(), null);
  assert.equal(loads, 2);
  assert.match(starter.problem() ?? "", /Sync could not start\. Check the settings, then try again\./);
  // A later call is a fresh attempt, not a permanently cached failure.
  assert.equal(await starter.start(), null);
  assert.equal(loads, 4);
});
