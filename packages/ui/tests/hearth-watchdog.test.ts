import assert from "node:assert/strict";
import { test } from "node:test";
import { createCardWatchdog, type CardLifecycleState } from "../src/hearth-watchdog.ts";

test("a card that never answers is stopped by the watchdog without touching other cards", async () => {
  const stopped: string[] = [];
  const watchdog = createCardWatchdog({
    timeoutMs: 20,
    onStop: (id, state) => { stopped.push(`${id}:${state}`); },
  });
  watchdog.register("busy-card", "running");
  watchdog.register("calm-card", "running");
  const beat = setInterval(() => watchdog.heartbeat("calm-card"), 5);
  try {
    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.deepEqual(stopped, ["busy-card:watchdog"]);
    assert.equal(watchdog.state("busy-card"), "stopped");
    assert.equal(watchdog.state("calm-card"), "running");
    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.deepEqual(stopped, ["busy-card:watchdog"], "a live card is never stopped by another card's hang");
  } finally {
    clearInterval(beat);
    watchdog.dispose();
  }
});

test("off-screen cards pause and resume; leaving Hearth stops every worker", () => {
  const stopped: string[] = [];
  const watchdog = createCardWatchdog({ timeoutMs: 5_000, onStop: (id, state) => { stopped.push(`${id}:${state}`); } });
  watchdog.register("a", "running");
  watchdog.register("b", "running");
  assert.equal(watchdog.setVisible("a", false), "paused");
  assert.equal(watchdog.state("a"), "paused");
  assert.equal(watchdog.setVisible("a", true), "running");
  watchdog.setVisible("b", false);
  watchdog.teardownAll();
  assert.deepEqual(stopped.sort(), ["a:teardown", "b:teardown"]);
  assert.equal(watchdog.state("a"), "stopped");
  assert.equal(watchdog.state("b"), "stopped");
});

test("a card first seen on screen registers running instead of stopped", () => {
  const watchdog = createCardWatchdog({ timeoutMs: 5_000 });
  assert.equal(watchdog.setVisible("fresh-card", true), "running");
  assert.equal(watchdog.state("fresh-card"), "running");
  assert.equal(watchdog.setVisible("fresh-card", false), "paused");
  watchdog.dispose();
});

test("revoked cards report the revocation and stay stopped until re-enabled", () => {
  const stopped: [string, string][] = [];
  const watchdog = createCardWatchdog({ timeoutMs: 5_000, onStop: (id, state) => { stopped.push([id, state]); } });
  watchdog.register("card", "running");
  assert.equal(watchdog.revoke("card"), "stopped");
  assert.deepEqual(stopped, [["card", "revoked"]]);
  assert.equal(watchdog.setVisible("card", true), "stopped");
  assert.equal(watchdog.restart("card"), "running");
  assert.equal(watchdog.state("card"), "running");
});

test("a card that waits for Run, or stopped running, is not taken for a hanging one", async () => {
  const stopped: string[] = [];
  const watchdog = createCardWatchdog({ timeoutMs: 15, onStop: (id, reason) => { stopped.push(`${id}:${reason}`); } });
  watchdog.setVisible("waits", true);
  watchdog.setVisible("rests", true);
  watchdog.heartbeat("rests");
  watchdog.rest("rests");
  watchdog.setVisible("hangs", true);
  watchdog.heartbeat("hangs");
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(stopped, ["hangs:watchdog"]);
  watchdog.dispose();
});
