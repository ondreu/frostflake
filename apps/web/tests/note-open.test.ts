import assert from "node:assert/strict";
import test from "node:test";
import * as noteOpenModule from "../src/note-open.ts";
import { breather, describeHostError, HOST_UNAVAILABLE_MESSAGE, readFileOrMissing, visibleFiles, visiblePaths } from "../src/note-open.ts";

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

// Chromium stages a write in `<name>.crswap` beside the note; while it is
// open, reading the swap file throws NotReadableError (user report December
// 19: "A browser file is temporarily unavailable" at host.listFolder).
const busy = (name: string) => ({
  kind: "file",
  name,
  getFile: async () => { throw new DOMException("busy", "NotReadableError"); },
});

test("a write in progress does not fail the vault walk: the swap file is skipped", async () => {
  const rows = await visibleFiles(rootHandle([
    ["Here.md", fileHandle("Here.md", "hello")],
    ["Here.md.crswap", busy("Here.md.crswap")],
  ])).then((found) => found.map((row) => row.path), (error) => [`FAILED ${(error as Error).name}`]);
  assert.deepEqual(rows, ["Here.md"]);
});

test("the listing names every file without reading it, and never the swap file", async () => {
  const folder = {
    kind: "directory",
    name: "Projects",
    entries: async function* () { yield* [["Busy.md", busy("Busy.md")], ["Busy.md.crswap", busy("Busy.md.crswap")]]; },
  };
  const paths = await visiblePaths(rootHandle([
    ["Projects", folder],
    ["Root.md", busy("Root.md")],
  ])).catch((error) => [`FAILED ${(error as Error).name}`]);
  assert.deepEqual(paths, ["Projects/Busy.md", "Root.md"]);
});

test("the stable missing-file failure keeps the NotFoundError name for callers", async () => {
  const name = await readFileOrMissing(async () => { throw missing(); }, "Gone.md")
    .then(() => "resolved", (error) => (error as Error).name);
  assert.equal(name, "NotFoundError");
});

test("a base view reads attachment bytes without requiring them to be notes", () => {
  const helper = (noteOpenModule as unknown as { baseViewRow?: unknown }).baseViewRow;
  assert.equal(typeof helper, "function", "note-open exports baseViewRow");
  const make = (helper as (path: string, bytes: Uint8Array) => unknown);
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255]);
  assert.deepEqual(make("Attachments/pixel.png", png), {
    path: "Attachments/pixel.png", size: png.length, mtime_ms: null, ctime_ms: null, text: "",
  });
  assert.equal((make("Notes/Bad.md", png) as { text: string } | null), null);
  const note = make("Notes/One.md", new TextEncoder().encode("# One\n")) as { text: string };
  assert.equal(note.text, "# One\n");
});

test("a browser detail keeps the plain sentence but carries name, operation and elapsed time", () => {
  const mod = noteOpenModule as unknown as {
    elapsedLabel: unknown; formatBrowserDetail: unknown; isStaleHandleError: unknown; noteReadFailure: typeof noteOpenModule.noteReadFailure;
  };
  assert.equal(typeof mod.elapsedLabel, "function", "note-open exports elapsedLabel");
  assert.equal(typeof mod.isStaleHandleError, "function", "note-open exports isStaleHandleError");
  const label = mod.elapsedLabel as (ms: number) => string;
  assert.equal(label(1_513_000), "25m 13s");
  const format = mod.formatBrowserDetail as (error: unknown, site: string, elapsed: number) => string;
  const detail = format(new DOMException("busy", "NotReadableError"), "host.readNote", 1_513_000);
  assert.equal(detail, "NotReadableError at host.readNote · 25m 13s");
  const failure = mod.noteReadFailure("Notes/One.md", true, new DOMException("busy", "NotReadableError"), "host.readNote", true, 1_513_000);
  assert.equal(failure.code, "host_unavailable");
  assert.equal(failure.message, HOST_UNAVAILABLE_MESSAGE);
  assert.equal(failure.detail, detail);
  const stale = mod.isStaleHandleError as (error: unknown) => boolean;
  assert.equal(stale(new DOMException("gone", "InvalidStateError")), true);
  assert.equal(stale(new DOMException("busy", "NotReadableError")), false);
  assert.equal(stale(new DOMException("full", "QuotaExceededError")), false);
});

test("an absent path is never a stale OPFS handle", () => {
  const stale = (noteOpenModule as unknown as { isStaleHandleError: (error: unknown) => boolean }).isStaleHandleError;
  assert.equal(typeof stale, "function", "note-open exports isStaleHandleError");
  // A missing folder/file is an expected NotFoundError from a speculative
  // read. Re-acquiring the root for it changes the store mid-plan and makes
  // an occupied-drop refusal read as a no-op move.
  assert.equal(stale(new DOMException("absent", "NotFoundError")), false);
  assert.equal(stale(new DOMException("busy", "NotReadableError")), false);
  assert.equal(stale(new DOMException("invalid", "InvalidStateError")), true);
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

test("long work lets the page go on every 30 ms and not at each step", async () => {
  let now = 0;
  const breathe = breather(() => now);
  assert.equal(breathe(), undefined);
  now = 29;
  assert.equal(breathe(), undefined);
  now = 31;
  const pause = breathe();
  assert.ok(pause instanceof Promise);
  await pause;
  assert.equal(breathe(), undefined);
});
