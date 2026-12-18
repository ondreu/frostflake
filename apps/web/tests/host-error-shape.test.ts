import assert from "node:assert/strict";
import test from "node:test";
import * as noteOpen from "../src/note-open.ts";

const raw = "A requested file or directory could not be found at the time an operation was processed.";
const browserError = () => new DOMException(raw, "NotFoundError");
const module = noteOpen as unknown as {
  noteReadFailure?: (path: string, exists: boolean, error: unknown) => { code: string; message: string };
  isShapedHostError?: (error: unknown) => boolean;
};
const helper = module.noteReadFailure;

test("a failed read of a note that still exists is not called missing", () => {
  assert.equal(typeof helper, "function");
  const failure = helper!("Start here.md", true, browserError());
  assert.equal(failure.code, "host_unavailable");
  assert.doesNotMatch(failure.message, /no longer exists|moved or deleted|NotFoundError|requested file or directory/);
  assert.match(failure.message, /file/i);
});

test("a core failure with a code but no kind keeps its own code", () => {
  assert.equal(typeof module.isShapedHostError, "function");
  assert.equal(module.isShapedHostError!({ code: "invalid_search_criteria", message: "no" }), true);
  assert.equal(module.isShapedHostError!({ kind: "conflict", current_revision: "x" }), true);
  assert.equal(module.isShapedHostError!({ error: "comment_invalid_range", message: "no" }), true);
  assert.equal(module.isShapedHostError!(browserError()), false);
});

test("a read of a vanished note uses the plain refresh sentence", () => {
  assert.equal(typeof helper, "function");
  const failure = helper!("Gone.md", false, browserError());
  assert.equal(failure.code, "note_missing");
  assert.equal(failure.message, "This note was moved or deleted. Refresh the file list.");
});
