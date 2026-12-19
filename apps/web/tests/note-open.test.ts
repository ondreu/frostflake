import assert from "node:assert/strict";
import test from "node:test";
import { describeHostError, readFileOrMissing, visibleFiles } from "../src/note-open.ts";

const rawBrowserText = "A requested file or directory could not be found at the time an operation was processed.";
const missing = () => new DOMException(rawBrowserText, "NotFoundError");
const fileHandle = (name: string, text: string | null) => ({
  kind: "file",
  name,
  getFile: async () => {
    if (text === null) throw missing();
    return new File([text], name);
  },
});
const rootHandle = (entries: [string, unknown][]) => ({
  kind: "directory",
  name: "notes-test",
  entries: async function* () { yield* entries; },
} as unknown as FileSystemDirectoryHandle);

test("opening a note with no stored file gives a stable not_found state, not browser text", async () => {
  const result = await readFileOrMissing(async () => { throw missing(); }, "Gone.md")
    .then(() => ({ code: "ok", message: "ok" }), (error) => ({
      code: (error as { code?: string }).code,
      message: (error as { message?: string }).message ?? "",
    }));
  assert.equal(result.code, "not_found");
  assert.doesNotMatch(result.message, /requested file or directory/);
});

test("a file that vanishes while the vault is enumerated does not block the other notes", async () => {
  const rows = await visibleFiles(rootHandle([
    ["Gone.md", fileHandle("Gone.md", null)],
    ["Here.md", fileHandle("Here.md", "hello")],
  ])).then((found) => found.map((row) => row.path), () => ["ENUMERATION_FAILED"]);
  assert.deepEqual(rows, ["Here.md"]);
});

test("the stable missing-file failure keeps the NotFoundError name for callers", async () => {
  const name = await readFileOrMissing(async () => { throw missing(); }, "Gone.md")
    .then(() => "resolved", (error) => (error as Error).name);
  assert.equal(name, "NotFoundError");
});

test("the host description never shows the raw browser NotFoundError text", () => {
  const shown = describeHostError(missing());
  assert.doesNotMatch(shown, /requested file or directory/);
  assert.doesNotMatch(shown, /NotFoundError/);
});

test("a quota refusal keeps its refusal name in front of the plain sentence", () => {
  const shown = describeHostError(new DOMException("write failed", "QuotaExceededError"));
  assert.match(shown, /^QuotaExceededError\. /);
  assert.doesNotMatch(shown, /write failed|requested file or directory/);
  assert.match(shown, /file/i);
});

test("a browser storage error is described in plain English with the next step", () => {
  const shown = describeHostError(missing());
  assert.doesNotMatch(shown, /NotFoundError|DOMException|requested file or directory|not_found/);
  assert.match(shown, /file/i);
  assert.match(shown, /refresh|reload/i);
});
