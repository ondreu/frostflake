import { test } from "node:test";
import assert from "node:assert/strict";
import { nextBackoffMs, parseRetryAfter, planRotation, retryDelayMs, type RotationPlanInput } from "../src/rotation-plan.ts";

const idle: RotationPlanInput = { wrapping: true, inFlight: false, due: false, pending: false, retryAt: null, now: 1_000 };
const allowed = () => true;
const refused = () => false;

test("a due device with a wrapping key starts a fresh rotation when the policy allows it", () => {
  let asked = 0;
  const step = planRotation({ ...idle, due: true }, () => { asked += 1; return true; });
  assert.deepEqual(step, { fresh: true });
  assert.equal(asked, 1);
});

test("a due device whose policy refuses the start does not rotate", () => {
  assert.equal(planRotation({ ...idle, due: true }, refused), null);
});

test("nothing due and nothing pending means no rotation, and the policy is not asked", () => {
  let asked = false;
  assert.equal(planRotation(idle, () => { asked = true; return true; }), null);
  assert.equal(asked, false);
});

test("a saved checkpoint resumes without a fresh start, even when rotation is due", () => {
  let asked = false;
  assert.deepEqual(planRotation({ ...idle, due: true, pending: true }, () => { asked = true; return true; }), { fresh: false });
  assert.deepEqual(planRotation({ ...idle, pending: true }, allowed), { fresh: false });
  assert.equal(asked, false);
});

test("one rotation in flight: nothing new starts", () => {
  assert.equal(planRotation({ ...idle, inFlight: true, due: true, pending: true }, allowed), null);
});

test("a device without a wrapping key never rotates, even when due and pending", () => {
  assert.equal(planRotation({ ...idle, wrapping: false, due: true, pending: true }, allowed), null);
  assert.equal(planRotation({ ...idle, wrapping: false, due: true }, allowed), null);
});

test("a retry waits until its time: retry_after is honored", () => {
  const retryAt = 1_000 + retryDelayMs(1_000, 120);
  assert.equal(retryAt, 121_000);
  assert.equal(planRotation({ ...idle, pending: true, retryAt, now: 120_999 }, allowed), null);
  assert.deepEqual(planRotation({ ...idle, pending: true, retryAt, now: 121_000 }, allowed), { fresh: false });
});

test("the retry delay is the backoff unless Retry-After is longer", () => {
  assert.equal(retryDelayMs(1_000, null), 1_000);
  assert.equal(retryDelayMs(4_000, 2), 4_000);
  assert.equal(retryDelayMs(1_000, 300), 300_000);
  assert.equal(retryDelayMs(1_000, 0), 1_000);
});

test("the backoff doubles up to the maximum", () => {
  assert.equal(nextBackoffMs(1_000, 60_000), 2_000);
  assert.equal(nextBackoffMs(40_000, 60_000), 60_000);
  assert.equal(nextBackoffMs(60_000, 60_000), 60_000);
});

test("Retry-After parses whole seconds and rejects anything else", () => {
  assert.equal(parseRetryAfter("120"), 120);
  assert.equal(parseRetryAfter(" 5 "), 5);
  assert.equal(parseRetryAfter("0"), 0);
  assert.equal(parseRetryAfter(null), null);
  assert.equal(parseRetryAfter(""), null);
  assert.equal(parseRetryAfter("-1"), null);
  assert.equal(parseRetryAfter("Wed, 21 Oct 2026 07:28:00 GMT"), null);
});
