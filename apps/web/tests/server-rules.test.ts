import { test } from "node:test";
import assert from "node:assert/strict";
import { GIB, HARD_CEILING, canExtend, classifyError, estimatePeak, memoryBudget, startProblem, type ServerState } from "../src/server-rules.ts";

const ready: ServerState = {
  kind: "ready", expiresAt: 0, secondsLeft: 60, warning: null, save: "saved", connection: "online",
  readOnly: false, searchReady: true, lastError: null,
};

test("a session can be extended from ready, and from expired only while unsent edits are held", () => {
  assert.equal(canExtend(ready, true), true);
  assert.equal(canExtend(ready, false), false, "a wiped tab cannot be extended");
  assert.equal(canExtend({ kind: "expired", pending: ["Plain.md"] }, true), true);
  assert.equal(canExtend({ kind: "expired", pending: [] }, true), false, "expiry without edits wipes the tab");
  assert.equal(canExtend({ kind: "expired", pending: ["Plain.md"] }, false), false);
  assert.equal(canExtend({ kind: "removed", pending: ["Plain.md"] }, true), false, "a removed session cannot be extended");
  assert.equal(canExtend({ kind: "extending", pending: [] }, true), false, "an extension is not extended again");
  assert.equal(canExtend({ kind: "logged_out", revoked: true }, true), false);
});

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

test("what went wrong with a link and a code is said in plain words, never in the worker's", () => {
  const raw = ["wrong_code WrongCode", "wrong_code PairingExpired", "No device is waiting to pair. Ask for a new link.",
    "The server address or join link is not valid.", "The sync server could not be reached.", "TypeError: Failed to fetch",
    "The other device declined this one.", "This vault already has a pairing in progress.", "The approval is for a different vault.",
    "The server sent something this app did not understand.", "transport: HTTP 500 internal", ""];
  for (const message of raw) assert.doesNotMatch(startProblem(message), /wrong_code|vault|transport|HTTP|TypeError|fetch|join link/, message);
  assert.match(startProblem("wrong_code WrongCode"), /code is wrong or has expired/);
  assert.match(startProblem("TypeError: Failed to fetch"), /cannot be reached/);
  assert.match(startProblem("The server address or join link is not valid."), /link is not complete/);
});
