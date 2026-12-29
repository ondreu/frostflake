import { test } from "node:test";
import assert from "node:assert/strict";
import { unstick } from "../src/unstick.ts";

/** A player that stands still although it plays, until it is started for the `wakes`th time. */
function player(wakes: number, held = 30) {
  const target = new EventTarget();
  const it = Object.assign(target, {
    paused: true, ended: false, seeking: false, currentTime: 40, starts: 0,
    buffered: { length: 1, start: () => 0, end: () => held },
    pause() { it.paused = true; },
    async play() { it.paused = false; it.starts += 1; it.dispatchEvent(new Event("play")); },
    pass(ms: number) { if (!it.paused && it.starts >= wakes) it.currentTime += ms / 1000; },
  });
  return it;
}
const run = (t: { mock: { timers: { enable: (o: object) => void; tick: (ms: number) => void } } }, it: ReturnType<typeof player>, ms: number) => {
  for (let at = 0; at < ms; at += 100) { it.pass(100); t.mock.timers.tick(100); }
};

test("a player that stands still with the next seconds at hand is started again, once", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const it = player(2, 60);
  unstick(it as never);
  void it.play();
  run(t, it, 5000);
  assert.equal(it.starts, 2);
  assert.ok(it.currentTime > 42, `at ${it.currentTime}`);
});

test("one that plays, waits for data or is held by the system is left alone", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const [plays, waits, held] = [player(1, 60), player(9, 40.2), player(99, 60)];
  for (const it of [plays, waits, held]) { unstick(it as never); void it.play(); }
  for (const it of [plays, waits, held]) run(t, it, 5000);
  assert.deepEqual([plays.starts, waits.starts, held.starts], [1, 1, 3]);
});

test("a pause of the reader's own stays one", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const it = player(9, 60);
  const end = unstick(it as never);
  void it.play();
  run(t, it, 600);
  it.pause();
  run(t, it, 3000);
  assert.equal(it.starts, 1);
  end();
});
