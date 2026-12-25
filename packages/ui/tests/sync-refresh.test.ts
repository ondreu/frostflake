import assert from "node:assert/strict";
import { test } from "node:test";
import { createSyncFileRefresh } from "../src/sync-refresh.ts";

/** A clock that only runs when the test says so; no real timers. */
function clock() {
  const pending = new Map<number, () => void>();
  let next = 0;
  return {
    get pending() { return pending.size; },
    schedule(run: () => void) { const id = ++next; pending.set(id, run); return id; },
    cancel(id: unknown) { pending.delete(id as number); },
    tick() {
      const due = [...pending.values()];
      pending.clear();
      for (const run of due) run();
    },
  };
}

test("a sync status change with applied changes triggers one list refresh", () => {
  const timer = clock();
  let refreshes = 0;
  const tracker = createSyncFileRefresh(() => { refreshes += 1; }, {
    delayMs: 100, schedule: timer.schedule, cancel: timer.cancel,
  });
  tracker.report(0); // the first status is a baseline, not a change
  tracker.report(1); // a note pulled by this round
  tracker.report(2); // another note, in the same burst
  assert.equal(timer.pending, 1, "the burst is debounced to one refresh");
  timer.tick();
  assert.equal(refreshes, 1);
});

test("an idle round triggers no list refresh", () => {
  const timer = clock();
  let refreshes = 0;
  const tracker = createSyncFileRefresh(() => { refreshes += 1; }, {
    delayMs: 100, schedule: timer.schedule, cancel: timer.cancel,
  });
  tracker.report(0); // sync starts with no changes applied
  tracker.report(0); // a round finished, but nothing was written
  tracker.report(0);
  assert.equal(timer.pending, 0);
  timer.tick();
  assert.equal(refreshes, 0);
});

test("a first status that already has applied changes refreshes the list", () => {
  const timer = clock();
  let refreshes = 0;
  const tracker = createSyncFileRefresh(() => { refreshes += 1; }, {
    delayMs: 100, schedule: timer.schedule, cancel: timer.cancel,
  });
  // The first round can finish before the editor subscribes to status.
  tracker.report(undefined);
  tracker.report(4);
  assert.equal(timer.pending, 1);
  timer.tick();
  assert.equal(refreshes, 1);
});

test("a note being written elsewhere reloads the lists at once, then every two seconds", () => {
  let time = 0;
  const waits: number[] = [];
  let due: (() => void) | null = null;
  let refreshes = 0;
  const tracker = createSyncFileRefresh(() => { refreshes += 1; }, {
    now: () => time, schedule: (run, ms) => { waits.push(ms); due = run; return 1; }, cancel: () => { due = null; },
  });
  const fire = () => { time += waits.at(-1)!; const run = due!; due = null; run(); };
  tracker.report(1);
  fire();
  time += 850;
  tracker.report(2);
  tracker.report(3); // does not put the reload off
  assert.deepEqual(waits, [150, 1150]);
  fire();
  assert.equal(refreshes, 2);
  time += 60_000;
  tracker.report(4);
  assert.equal(waits.at(-1), 150, "a change after a quiet time shows at once");
});
