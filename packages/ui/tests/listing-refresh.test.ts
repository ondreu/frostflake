import assert from "node:assert/strict";
import { test } from "node:test";
import * as model from "../src/explorer-model.ts";

const page = { entries: [{ path: "Start.md", kind: "note" as const }], next: null };

test("a failed Explorer refresh keeps the last good listing and offers a retry", () => {
  assert.equal(typeof model.failedListing, "function");
  const kept = model.failedListing(page, new DOMException("handle busy", "NotReadableError"), "host.listFolder");
  assert.deepEqual(kept.entries, page.entries);
  assert.match(kept.error ?? "", /Try again/);
  assert.equal(kept.detail, "NotReadableError at host.listFolder");
  assert.doesNotMatch(kept.error ?? "", /NotReadableError|handle busy/);
  assert.equal(kept.next, null);
});

test("a first refresh that fails stays empty but still names the next step", () => {
  assert.equal(typeof model.failedListing, "function");
  const failed = model.failedListing(undefined, new DOMException("busy", "InvalidStateError"), "host.listFolder");
  assert.deepEqual(failed.entries, []);
  assert.match(failed.error ?? "", /Try again/);
});

test("a successful refresh replaces the kept listing and a paged load appends", () => {
  assert.equal(typeof model.nextListing, "function");
  const stale = { ...page, error: "Could not refresh the file list. Try again.", detail: "x" };
  assert.deepEqual(model.nextListing(stale, { entries: [{ path: "New.md", kind: "note" }], next: null }).entries,
    [{ path: "New.md", kind: "note" }]);
  assert.equal(model.nextListing(stale, { entries: [], next: null }).error, undefined);
  const more = { entries: [{ path: "Second.md", kind: "note" }], next: "cursor-2" };
  assert.deepEqual(model.nextListing(stale, more, "cursor-1").entries.map((item) => item.path),
    ["Start.md", "Second.md"]);
});

test("only transient browser conflicts are retryable", () => {
  assert.equal(typeof model.isRetryableBrowserError, "function");
  for (const name of ["NotReadableError", "InvalidStateError", "NoModificationAllowedError"]) {
    assert.equal(model.isRetryableBrowserError(new DOMException("x", name)), true, name);
  }
  for (const name of ["QuotaExceededError", "AbortError", "TypeMismatchError", "NotFoundError"]) {
    assert.equal(model.isRetryableBrowserError(new DOMException("x", name)), false, name);
  }
  assert.equal(model.isRetryableBrowserError({ kind: "failed", code: "host_unavailable" }), false);
  assert.equal(model.isRetryableBrowserError(new Error("NoModificationAllowedError: nope")), false);
});

test("bounded retry gives up after the retryable attempts and never retries a refusal", async () => {
  assert.equal(typeof model.retryBrowserCall, "function");
  const waits: number[] = [];
  const sleep = async (ms: number) => { waits.push(ms); };
  let calls = 0;
  const flaky = async () => {
    calls += 1;
    if (calls < 3) throw new DOMException("busy", "NotReadableError");
    return "ok";
  };
  assert.equal(await model.retryBrowserCall(flaky, { attempts: 4, baseMs: 10, maxMs: 30, sleep }), "ok");
  assert.equal(calls, 3);
  assert.deepEqual(waits, [10, 20]);

  let refusals = 0;
  const quota = async () => { refusals += 1; throw new DOMException("full", "QuotaExceededError"); };
  await assert.rejects(model.retryBrowserCall(quota, { attempts: 4, baseMs: 10, maxMs: 30, sleep }),
    (error: unknown) => (error as DOMException).name === "QuotaExceededError");
  assert.equal(refusals, 1);
});

test("a browser name is used as a diagnostic, never the message or a note path", () => {
  assert.equal(typeof model.browserErrorName, "function");
  const detail = model.browserErrorName(new DOMException("open failed for Private/Notes/secret.md", "NotReadableError"));
  assert.equal(detail, "NotReadableError");
  assert.doesNotMatch(detail, /Private|Notes|secret|open failed/);
  assert.equal(model.browserErrorName({ kind: "failed", code: "x" }), "Error");
});
