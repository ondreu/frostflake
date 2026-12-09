import { test } from "node:test";
import assert from "node:assert/strict";
import { GIB, HARD_CEILING, classifyError, estimatePeak, memoryBudget } from "../src/server-rules.ts";

test("the memory budget is 1.5 GiB or half the device memory, never above 2 GiB, and a hook only lowers it", () => {
  assert.equal(memoryBudget(undefined), 1.5 * GIB);
  assert.equal(memoryBudget(8), 1.5 * GIB);
  assert.equal(memoryBudget(2), 1 * GIB);
  assert.equal(memoryBudget(64, 100), 100);
  assert.equal(memoryBudget(8, 10 * GIB), 1.5 * GIB);
  assert.ok(memoryBudget(1000) <= HARD_CEILING);
});

test("the peak estimate grows with note and attachment bytes", () => {
  const empty = { files: 0, notes: 0, note_bytes: 0, attachments: 0, attachment_bytes: 0, largest: 0 };
  const notes = { ...empty, files: 1000, notes: 1000, note_bytes: 2_000_000 };
  const attachments = { ...notes, attachments: 10, attachment_bytes: 100_000_000 };
  assert.ok(estimatePeak(notes) > estimatePeak(empty));
  assert.ok(estimatePeak(attachments) >= estimatePeak(notes) + 2 * 100_000_000);
  // The design's 20,000-note full-text vault fits the default budget.
  assert.ok(estimatePeak({ ...empty, files: 20_000, notes: 20_000, note_bytes: 40_000_000 }) < 1.5 * GIB);
});

test("sync errors map to session states", () => {
  assert.equal(classifyError(null), null);
  assert.equal(classifyError("transport: HTTP 401 session_expired"), "expired");
  assert.equal(classifyError("transport: HTTP 404 not_found"), "removed");
  assert.equal(classifyError("transport: HTTP 401 unauthorized"), "removed");
  assert.equal(classifyError("transport: TypeError: Failed to fetch"), "disconnected");
  assert.equal(classifyError("transport: HTTP 502"), "disconnected");
});
