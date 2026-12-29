import assert from "node:assert/strict";
import { test } from "node:test";
import { t } from "../src/i18n.ts";
import { errorSentence } from "../src/error-sentence.ts";
import { WORKER_FAILED_KEY, workerFailedMessage } from "../src/worker-failed.ts";

const errorMessage = (error: unknown) => errorSentence(error, workerFailedMessage(t));

test("worker failures use a stable i18n key and an English default", () => {
  assert.equal(WORKER_FAILED_KEY, "error.workerFailed");
  assert.equal(
    workerFailedMessage(t, "create_seed"),
    "The app could not finish that step. A log was written.",
  );
});

test("worker failures point to the written log without naming the step", () => {
  const message = workerFailedMessage(t, "switch_stop_sync");
  assert.doesNotMatch(message, /switch_stop_sync/, "step codes are internal vocabulary");
  assert.match(message, /log/i, "the user learns that a log was written");
  assert.doesNotMatch(message, /panicked|JoinError|task /i, "no runtime dump reaches the user");
});

test("an unknown worker step still yields the generic sentence", () => {
  assert.match(workerFailedMessage(t), /could not finish that step/);
  assert.match(workerFailedMessage(t), /log/i);
});

const failed = (code: string, message: string) => ({ kind: "failed", code, message });

test("a read-only refusal says what to do next, in words", () => {
  const text = errorMessage(failed("read_only", "This vault is read-only."));
  assert.match(text, /read-only/);
  assert.match(text, /allow editing|Settings/i, "the next step is named");
  assert.doesNotMatch(text, /"read_only"|\{[^}]*\}/, "no raw code or object reaches the user");
});

test("a note that changed elsewhere asks for a reload, not a dump", () => {
  const text = errorMessage({ kind: "conflict", current_revision: "ab12cd34" });
  assert.match(text, /changed somewhere else/i);
  assert.match(text, /reload/i);
  assert.doesNotMatch(text, /ab12cd34|current_revision/, "the revision id stays out of the sentence");
});

test("name collisions explain the choice instead of echoing a code", () => {
  assert.match(errorMessage(failed("exists", "Links/Target note.md already exists")), /this folder already/i);
  assert.match(errorMessage(failed("exists", "Links/Target note.md already exists")), /different name, or another folder/i);
  assert.match(errorMessage(failed("case_collision", "target note differs only by case")), /this folder already/i);
  assert.match(errorMessage(failed("invalid_title", "The new title is not a valid note name.")),
    /cannot be used as a note name/i);
});

test("a missing note is named, never a bare code", () => {
  const text = errorMessage(failed("not_found", "Links/Gone.md is not in this vault."));
  assert.match(text, /Links\/Gone\.md/);
  assert.doesNotMatch(text, /not_found/, "the code itself is not shown");
});

test("pin and cursor refusals are sentences a person can act on", () => {
  assert.match(errorMessage(failed("already_pinned", "already pinned")), /already pinned/i);
  assert.match(errorMessage(failed("not_pinned", "not pinned")), /not pinned/i);
  assert.match(errorMessage(failed("invalid_cursor", "cursor expired")), /changed.*try again|search again/i);
});

test("damaged saved state never tells a new user to run a command", () => {
  const text = errorMessage(failed("damaged_state", "Recovery file is damaged."));
  assert.doesNotMatch(text, /pkm-mcp|--check/, "no CLI instruction reaches the user");
  assert.match(text, /nothing was changed/i);
});

test("worker failures through errorMessage do not name the internal step", () => {
  const text = errorMessage({ kind: "worker_failed", code: "worker_failed", step: "create_seed", message: "panicked" });
  assert.match(text, /could not finish/i);
  assert.doesNotMatch(text, /create_seed|panicked/, "step codes and runtime dumps stay out");
  assert.match(text, /log/i, "the user still learns a log was written");
});

test("unknown codes keep their own readable message", () => {
  assert.equal(errorMessage(failed("storage_failed", "The disk is full.")), "The disk is full.");
  assert.equal(errorMessage(new Error("boom")), "boom");
  assert.equal(errorMessage(undefined), "Something went wrong. Try again.");
});
