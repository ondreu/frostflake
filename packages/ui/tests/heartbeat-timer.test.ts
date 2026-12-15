import assert from "node:assert/strict";
import { test } from "node:test";
import * as mod from "../src/heartbeat-timer.ts";
import { createCardWatchdog } from "../src/hearth-watchdog.ts";

test("a live card keeps ticking across repeated re-render callback updates", async () => {
  assert.equal(typeof mod.createStableHeartbeat, "function", "heartbeat timer helper must exist");
  const heartbeat = mod.createStableHeartbeat(() => {}, 10);
  let ticks = 0;
  heartbeat.update(() => { ticks += 1; });
  heartbeat.start();
  // Re-renders replace the callback; a stable subscription must survive them.
  for (let render = 0; render < 2000; render += 1) heartbeat.update(() => { ticks += 1; });
  await new Promise((resolve) => setTimeout(resolve, 250));
  heartbeat.stop();
  assert.ok(ticks >= 20, `expected a tick every 10 ms across re-renders, got ${ticks}`);
  const before = ticks;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(ticks, before, "stopping the card stops its ticks");
});

test("heartbeats keep a running card alive but real silence still stops it", async () => {
  assert.equal(typeof mod.createStableHeartbeat, "function");
  let stopped = 0;
  const watchdog = createCardWatchdog({ timeoutMs: 60, onStop: () => { stopped += 1; } });
  watchdog.register("alive", "running");
  watchdog.register("hung", "running");
  const heartbeat = mod.createStableHeartbeat(() => watchdog.heartbeat("alive"), 10);
  heartbeat.start();
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(watchdog.state("alive"), "running", "a card that keeps signalling is never marked stopped");
  assert.equal(watchdog.state("hung"), "stopped", "a genuinely hung card is still stopped");
  assert.equal(stopped, 1);
  heartbeat.stop();
  watchdog.dispose();
});
