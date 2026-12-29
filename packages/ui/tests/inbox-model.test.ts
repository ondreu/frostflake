import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Json } from "../src/host.ts";
import {
  DEFAULT_INBOX_SETTINGS,
  inboxGroups,
  inboxSourceOf,
  isInboxNote,
  appendCaptureBody,
  captureBody,
  captureFileName,
  capturePath,
  captureTitle,
  finishedPath,
  hasCaptureName,
  numberedTitle,
  titleFileName,
  moveTarget,
  renderCapture,
  byDay,
  capturedWhen,
  captureExcerpt,
  inboxNotes,
  previewLine,
  toInboxNote,
  type InboxCandidate,
} from "../src/inbox-model.ts";

const candidate = (path: string, properties: InboxCandidate["properties"], source = ""): InboxCandidate =>
  ({ path, properties, source });

test("a note is in the inbox by its inbox property, unless processed", () => {
  for (const source of ["agent", "mobile", "webclip", "anything-else"]) {
    assert.equal(inboxSourceOf([["inbox", source]]), source);
    assert.equal(isInboxNote([["inbox", source]]), true);
  }
  // The processed marker: the source itself, or the flag.
  assert.equal(isInboxNote([["inbox", "processed"]]), false);
  assert.equal(isInboxNote([["inbox", "agent"], ["processed", true]]), false);
  assert.equal(isInboxNote([["inbox", "agent"], ["processed", "true"]]), false);
  assert.equal(isInboxNote([["inbox", "agent"], ["processed", false]]), true);
  assert.equal(isInboxNote([["inbox", "agent"], ["processed", "false"]]), true);
  // No usable source: not a capture.
  assert.equal(isInboxNote([["title", "x"]]), false);
  assert.equal(isInboxNote([["inbox", ""]]), false);
  assert.equal(isInboxNote([["inbox", "  "]]), false);
  assert.equal(isInboxNote([["inbox", null]]), false);
  assert.equal(isInboxNote([["inbox", ["agent"]]]), false);
  // Non-string scalars still name a source.
  assert.equal(inboxSourceOf([["inbox", 42]]), "42");
  assert.equal(inboxSourceOf([["inbox", " agent "]]), "agent");
});

test("groups are by source, newest first by created, then by path", () => {
  const groups = inboxGroups([
    candidate("Inbox/old-agent.md", [["inbox", "agent"], ["created", "2026-12-01"]]),
    candidate("Inbox/new-mobile.md", [["inbox", "mobile"], ["created", "2026-12-09"]]),
    candidate("Inbox/new-agent.md", [["inbox", "agent"], ["created", "2026-12-08"]]),
    candidate("Inbox/undated-a.md", [["inbox", "webclip"]]),
    candidate("Inbox/undated-b.md", [["inbox", "webclip"]]),
    candidate("Done.md", [["inbox", "agent"], ["processed", true]]),
    candidate("Plain.md", [["title", "Plain"]]),
  ]);
  // The newest group first (mobile's only note is the newest of all).
  assert.deepEqual(groups.map((group) => group.source), ["mobile", "agent", "webclip"]);
  assert.deepEqual(groups[0].notes.map((note) => note.path), ["Inbox/new-mobile.md"]);
  assert.deepEqual(groups[1].notes.map((note) => note.path),
    ["Inbox/new-agent.md", "Inbox/old-agent.md"]);
  // Undated notes fall back to the path, newest (last) first.
  assert.deepEqual(groups[2].notes.map((note) => note.path),
    ["Inbox/undated-b.md", "Inbox/undated-a.md"]);
  assert.equal(groups.reduce((sum, group) => sum + group.notes.length, 0), 5);
});

test("a note carries its title, source, created, and a preview line", () => {
  const note = toInboxNote(candidate("Inbox/Phone capture.md", [
    ["inbox", "mobile"], ["created", "2026-12-07"],
  ], "---\ninbox: mobile\ncreated: 2026-12-07\n---\n\n# Phone capture\n\nPhotograph   the nameplate.\nMore.\n"));
  assert.deepEqual(note && { title: note.title, source: note.source, created: note.created, preview: note.preview },
    { title: "Phone capture", source: "mobile", created: "2026-12-07", preview: "Photograph the nameplate." });
  assert.equal(toInboxNote(candidate("Plain.md", [["title", "x"]])), null);
  // A numeric created reads as its digits; a missing one stays empty.
  const undated = toInboxNote(candidate("Inbox/x.md", [["inbox", "agent"], ["created", 20261209]]));
  assert.equal(undated?.created, "20261209");
  assert.equal(toInboxNote(candidate("Inbox/y.md", [["inbox", "agent"]]))?.created, "");
});

test("the preview skips frontmatter, blanks, and headings", () => {
  assert.equal(previewLine("---\ninbox: agent\n---\n# Title\n\nFirst body line.\nSecond."), "First body line.");
  assert.equal(previewLine("# Only a heading\n"), "Only a heading");
  assert.equal(previewLine("---\ninbox: agent\n---\n\n"), "");
  assert.equal(previewLine("Plain opening line.\n\n# Later"), "Plain opening line.");
  assert.equal(previewLine("\uFEFF---\r\ninbox: agent\r\n---\r\n\r\nBody after CRLF.\r\n"), "Body after CRLF.");
});

test("a capture that is moved keeps its file name", () => {
  // An empty or unsafe folder falls back to the default folder.
  assert.equal(moveTarget("Inbox/Capture.md", ""), "Inbox/Processed/Capture.md");
  assert.equal(moveTarget("Inbox/Capture.md", "  "), "Inbox/Processed/Capture.md");
  assert.equal(moveTarget("deep/nested/Capture.md", "/Inbox//Processed/"), "Inbox/Processed/Capture.md");
  assert.equal(moveTarget("Capture.md", "../Inbox/Processed"), "Inbox/Processed/Capture.md");
});

test("the inbox defaults are on, flag processing, into Inbox/Processed", () => {
  assert.deepEqual(DEFAULT_INBOX_SETTINGS, { enabled: true, processing: "flag", folder: "Inbox/Processed" });
});

test("capture bytes match the Rust bytes exactly", () => {
  assert.equal(
    renderCapture("Pump check", "Photograph the nameplate.\n", "mobile", "2026-12-09T08:15:00Z", ["idea"]),
    "---\ntitle: Pump check\ninbox: mobile\ncreated: 2026-12-09T08:15:00Z\ntags:\n  - idea\n---\n\nPhotograph the nameplate.\n");
  assert.equal(
    renderCapture("Idea", "", "agent", "2026-12-09T08:15:00Z", []),
    "---\ntitle: Idea\ninbox: agent\ncreated: 2026-12-09T08:15:00Z\n---\n");
  // A title with a colon and quotes round-trips.
  assert.ok(renderCapture('Pump: "check"', "Body", "agent", "2026-12-09T08:15:00Z", [])
    .startsWith('---\ntitle: "Pump: \\"check\\""\n'));
  assert.equal(capturePath("Inbox", "Pump check", 1), "Inbox/Pump check.md");
  assert.equal(capturePath("Inbox", "Pump check", 2), "Inbox/Pump check 2.md");
  assert.equal(capturePath("", "Idea", 1), "Idea.md");
});

test("the body strips frontmatter and appends with one blank line", () => {
  const capture = "---\ntitle: Idea\ninbox: agent\n---\n\nIdea body.\n";
  assert.equal(captureBody(capture), "Idea body.\n");
  assert.equal(appendCaptureBody("# Notes\n\nFirst.\n", capture), "\nIdea body.\n");
  assert.equal(appendCaptureBody("# Notes", capture), "\n\nIdea body.\n");
  assert.equal(appendCaptureBody("# Notes\r\n", capture), "\r\nIdea body.\n");
  assert.equal(captureBody("# No frontmatter\n"), "# No frontmatter\n");
});

test("an object notebook's unprocessed Inbox item counts as a capture by its source; a processed one does not", () => {
  // Object captures carry `type: Inbox item` and `source:` instead of `inbox:`.
  assert.equal(inboxSourceOf([["type", "Inbox item"], ["processed", false], ["processed_to", null], ["source", "web"]]), "web");
  assert.equal(inboxSourceOf([["type", "Inbox item"], ["processed", false]]), "capture");
  assert.equal(inboxSourceOf([["type", "Inbox item"], ["processed", true], ["source", "web"]]), null);
  assert.equal(inboxGroups([
    { path: "Inbox/A.md", properties: [["type", "Inbox item"], ["processed", false], ["source", "web"]] },
    { path: "Inbox/B.md", properties: [["type", "Inbox item"], ["processed", true], ["source", "web"]] },
  ]).reduce((sum, group) => sum + group.notes.length, 0), 1);
});

test("the Inbox item template is not counted as a capture", () => {
  const item: [string, Json][] = [["type", "Inbox item"], ["processed", false], ["processed_to", null]];
  assert.equal(inboxGroups([
    { path: "Templates/Inbox item.md", properties: item },
    { path: "Inbox/Welcome capture.md", properties: [...item, ["source", "welcome"]] },
  ]).reduce((sum, group) => sum + group.notes.length, 0), 1);
});

test("the excerpt is what stands under the title, in plain words", () => {
  const source = "---\ninbox: app\n---\n\nCall Eva\n- [ ] about **the** [[Plan|plan]]\n\nand [the site](https://example.com)\n";
  assert.equal(captureExcerpt(source, "Call Eva"), "about the Plan and the site");
  assert.equal(captureExcerpt("---\ninbox: app\n---\n\nOnly a title\n", "Only a title"), "");
  assert.equal(captureExcerpt("# Heading\n\nBody", "Other"), "Heading Body");
});

test("captures stand by day, in the order given", () => {
  const now = new Date(2026, 11, 22, 9);
  const items = ["2026-12-23", "2026-12-22", "2026-12-21", "2026-12-17", "2026-12-15", "", "soon"].map((created) => ({ created }));
  assert.deepEqual(byDay(items, now).map(({ day, items: found }) => [day, found.map(({ created }) => created)]), [
    ["today", ["2026-12-23", "2026-12-22"]], ["yesterday", ["2026-12-21"]], ["week", ["2026-12-17"]],
    ["earlier", ["2026-12-15"]], ["undated", ["", "soon"]]]);
  // A moment in UTC belongs to the day it was here.
  const late = new Date(2026, 11, 21, 23, 30).toISOString();
  assert.equal(byDay([{ created: late }], now)[0].day, "yesterday");
  assert.match(capturedWhen(late, "yesterday"), /11:30/);
  assert.equal(capturedWhen("2026-12-22", "today"), "");
  assert.equal(capturedWhen("2026-12-15", "earlier"), "Dec 15, 2026");
});

test("one list, newest first, whatever the source", () => {
  const groups = inboxGroups([["a", "agent", "2026-12-01"], ["b", "mobile", "2026-12-03"], ["c", "agent", "2026-12-05"]]
    .map(([name, inbox, created]) => ({ path: `Inbox/${name}.md`, properties: [["inbox", inbox], ["created", created]] as [string, string][] })));
  assert.deepEqual(inboxNotes(groups).map(({ title }) => title), ["c", "b", "a"]);
});

test("what the host's own list has is a capture, whatever its properties", () => {
  const note = toInboxNote({ path: "Notes/Idea 2.md", properties: [["title", "Idea"], ["tags", ["inbox"]]], source: "---\ntags: [inbox]\n---\nMore\n", listed: { source: "capture", created: "2026-12-22" } });
  assert.deepEqual(note && [note.title, note.source, note.created, note.excerpt], ["Idea", "capture", "2026-12-22", "More"]);
  assert.equal(toInboxNote({ path: "Notes/Idea.md", properties: [["tags", ["inbox"]]] }), null);
});

test("the title is shown as it was written until the file gets another name", () => {
  const titled = (path: string) => toInboxNote(candidate(path, [["inbox", "app"], ["title", "Pump: check?"]]))?.title;
  assert.equal(titled("Inbox/Pump- check-.md"), "Pump: check?");
  assert.equal(titled("Inbox/Pump- check- 2.md"), "Pump: check?");
  assert.equal(titled("Inbox/The pump.md"), "The pump");
});

/** The core's own test reads the same file. */
test("names are the ones the core gives", () => {
  const cases = JSON.parse(readFileSync(new URL("../../../crates/pkm-inbox/tests/names.json", import.meta.url), "utf8"));
  const check = (name: string, run: (...input: any[]) => unknown) => {
    assert.ok(cases[name].length > 2, name);
    for (const row of cases[name]) assert.deepEqual(run(...row.slice(0, -1)), row.at(-1), `${name} ${JSON.stringify(row)}`);
  };
  check("capture_file_name", captureFileName);
  check("capture_path", capturePath);
  check("has_capture_name", hasCaptureName);
  check("title_file_name", titleFileName);
  check("capture_title", captureTitle);
});

test("a capture named by its time is shown by its title, whatever the title is", () => {
  const shown = (path: string, title: Json) => toInboxNote({ path, properties: [["inbox", "app"], ["title", title]] })?.title;
  const long = "A title far longer than any file name could ever be, ".repeat(4).trim();
  assert.equal(shown("Inbox/202612240905.md", long), long);
  assert.equal(shown("Inbox/202612240905 2.md", "???"), "???");
  assert.equal(shown("Inbox/202612240905.md", ""), "202612240905");
  // A name the user gave the file is what it is called.
  assert.equal(shown("Inbox/Mine.md", "Else"), "Mine");
  assert.equal(shown("Inbox/a-b 2.md", "a/b"), "a/b");
});

test("a finished capture is numbered only while its folder has that name", () => {
  const at = "Inbox/202612240905.md";
  assert.equal(finishedPath(at, "Žluť", null, [at, "A/Žluť.md", "Inbox/žluť.md", "B/Žluť 2.md"]), "Inbox/Žluť 2.md");
  assert.equal(finishedPath(at, "Idea", "Filed/", [at, "Inbox/Idea.txt"]), "Filed/Idea.md");
  assert.equal(finishedPath("Inbox/Idea.md", "Else", "Filed", []), "Filed/Idea.md");
  const long = numberedTitle("x".repeat(300), 12);
  assert.ok(titleFileName(long)?.endsWith("x 12"), long);
});
