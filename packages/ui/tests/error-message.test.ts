import assert from "node:assert/strict";
import { test } from "node:test";
import { t } from "../src/i18n.ts";
import { WORKER_FAILED_KEY, workerFailedMessage } from "../src/worker-failed.ts";

test("worker failures use a stable i18n key and an English default", () => {
  assert.equal(WORKER_FAILED_KEY, "error.workerFailed");
  assert.equal(
    workerFailedMessage(t, "create_seed"),
    "The app could not finish that step (create_seed). A log was written.",
  );
});

test("worker failures name the step and point to the written log", () => {
  const message = workerFailedMessage(t, "switch_stop_sync");
  assert.match(message, /switch_stop_sync/, "the step code reaches the user");
  assert.match(message, /log/i, "the user learns that a log was written");
  assert.doesNotMatch(message, /panicked|JoinError|task /i, "no runtime dump reaches the user");
});

test("an unknown worker step still yields the generic sentence", () => {
  assert.match(workerFailedMessage(t), /could not finish that step/);
  assert.match(workerFailedMessage(t), /log/i);
});
