import assert from "node:assert/strict";
import test from "node:test";
import * as noteOpen from "../src/note-open.ts";

const raw = "getFile failed for Private/Notes/Start.md (handle 9f)";
const busy = () => new DOMException(raw, "NotReadableError");
const mod = noteOpen as unknown as {
  browserFailureDetail?: (error: unknown, site: string) => { name: string; site: string };
  formatBrowserDetail?: (error: unknown, site: string) => string;
  describeHostError?: (error: unknown, site?: string) => string;
  noteReadFailure?: (path: string, exists: boolean, error: unknown, site?: string) => { code: string; message: string; detail?: string };
};

test("the browser failure diagnostic carries the real error name and call site only", () => {
  assert.equal(typeof mod.browserFailureDetail, "function");
  assert.deepEqual(mod.browserFailureDetail!(busy(), "host.listFolder"),
    { name: "NotReadableError", site: "host.listFolder" });
  const shown = mod.formatBrowserDetail!(busy(), "store.list");
  assert.equal(shown, "NotReadableError at store.list");
  assert.doesNotMatch(shown, /Private|Notes|Start\.md|handle|getFile|failed/i);
});

test("an unrecognised failure never leaks a message-shaped name", () => {
  assert.equal(typeof mod.browserFailureDetail, "function");
  const crafted = { name: "Private/Notes/secret.md", message: "anything" };
  assert.deepEqual(mod.browserFailureDetail!(crafted, "store.list"), { name: "Error", site: "store.list" });
});

test("the plain user sentence is unchanged; the safe detail is opt-in via a call site", () => {
  assert.equal(typeof mod.describeHostError, "function");
  const plain = mod.describeHostError!(busy());
  assert.doesNotMatch(plain, /NotReadableError|Private|getFile/);
  assert.match(plain, /refresh/i);
  const withSite = mod.describeHostError!(busy(), "host.readNote");
  assert.equal(withSite, plain);
  assert.equal(mod.formatBrowserDetail!(busy(), "host.readNote"), "NotReadableError at host.readNote");
  assert.doesNotMatch(withSite, /Private|Notes|Start\.md|getFile/);
});

test("a failed read of an existing note keeps its code and gains a safe detail", () => {
  assert.equal(typeof mod.noteReadFailure, "function");
  const failure = mod.noteReadFailure!("Private/Notes/Start.md", true, busy(), "host.readNote");
  assert.equal(failure.code, "host_unavailable");
  assert.equal(failure.detail, "NotReadableError at host.readNote");
  assert.match(failure.message, /Try again|Refresh/i);
  assert.doesNotMatch(`${failure.message} ${failure.detail}`, /Private|Notes\.md|handle 9f|getFile/);
});
