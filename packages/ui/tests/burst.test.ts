import assert from "node:assert/strict";
import { test } from "node:test";
import { oneAtATime, together } from "../src/burst.ts";

/** A clock the test moves by hand. */
function byHand() {
  let time = 0;
  let waiting: { at: number; run: () => void }[] = [];
  return {
    clock: { now: () => time, schedule: (run: () => void, ms: number) => { const each = { at: time + ms, run }; waiting.push(each); return each; },
      cancel: (each: unknown) => { waiting = waiting.filter((other) => other !== each); } },
    to(next: number) {
      for (;;) {
        const due = waiting.filter(({ at }) => at <= next).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        waiting = waiting.filter((each) => each !== due);
        time = due.at;
        due.run();
      }
      time = next;
    },
  };
}

test("one change is followed soon, and only once", () => {
  const hand = byHand();
  let times = 0;
  const call = together(() => { times += 1; }, { soonMs: 60, everyMs: 1000, clock: hand.clock });
  call();
  hand.to(59); assert.equal(times, 0);
  hand.to(60); assert.equal(times, 1);
  hand.to(5000); assert.equal(times, 1);
});

test("fifty changes in a row are followed a few times, the last one too", () => {
  const hand = byHand();
  const seen: number[] = [];
  let changes = 0;
  const call = together(() => { seen.push(changes); }, { soonMs: 60, everyMs: 1000, clock: hand.clock });
  for (let i = 0; i < 50; i += 1) { hand.to(i * 50); changes += 1; call(); }
  hand.to(10_000);
  assert.ok(seen.length <= 4, `${seen.length} times`);
  assert.equal(seen.at(-1), 50);
});

test("what is cancelled does not run", () => {
  const hand = byHand();
  let times = 0;
  const call = together(() => { times += 1; }, { clock: hand.clock });
  call(); call.cancel(); hand.to(5000);
  assert.equal(times, 0);
});

test("changes during a read are read once more after it, and a failed read does not stop that", async () => {
  let version = 0;
  const reads: number[] = [];
  const open: (() => void)[] = [];
  const read = oneAtATime(async () => {
    reads.push(version);
    await new Promise<void>((done) => open.push(done));
    if (reads.length === 1) throw new Error("once");
  });
  const tick = () => new Promise((done) => setImmediate(done));
  read("a.md");
  for (let i = 0; i < 20; i += 1) { version += 1; read("a.md"); }
  assert.deepEqual(reads, [0]);
  open.shift()!(); await tick();
  assert.deepEqual(reads, [0, 20]);
  open.shift()!(); await tick();
  version += 1; read("a.md");
  assert.deepEqual(reads, [0, 20, 21]);
});

test("a computer's clock that is set back does not stop what follows a change", async () => {
  const real = Date.now;
  let runs = 0;
  const call = together(() => { runs += 1; }, { soonMs: 1, everyMs: 20 });
  try {
    call();
    await new Promise((done) => setTimeout(done, 15));
    Date.now = () => real() - 3_600_000;
    call();
    await new Promise((done) => setTimeout(done, 60));
  } finally { Date.now = real; call.cancel(); }
  assert.equal(runs, 2);
});
