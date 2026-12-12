import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_INBOX_SETTINGS,
  inboxGroups,
  inboxSourceOf,
  isInboxNote,
  moveTarget,
  planProcess,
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

test("processing follows the mode: flag by default, replace, or move", () => {
  const note = { path: "Inbox/Capture.md" };
  assert.deepEqual(planProcess(note, "flag", "Inbox/Processed"),
    { kind: "edit", edit: { set: { processed: true } } });
  assert.deepEqual(planProcess(note, "replace", "Inbox/Processed"),
    { kind: "edit", edit: { set: { inbox: "processed" } } });
  assert.deepEqual(planProcess(note, "move", "Inbox/Processed"),
    { kind: "move", newPath: "Inbox/Processed/Capture.md" });
  assert.deepEqual(planProcess(note, "move", "Archive/Done/"),
    { kind: "move", newPath: "Archive/Done/Capture.md" });
  // An empty or unsafe folder falls back to the default folder.
  assert.equal(moveTarget("Inbox/Capture.md", ""), "Inbox/Processed/Capture.md");
  assert.equal(moveTarget("Inbox/Capture.md", "  "), "Inbox/Processed/Capture.md");
  assert.equal(moveTarget("deep/nested/Capture.md", "/Inbox//Processed/"), "Inbox/Processed/Capture.md");
  assert.equal(moveTarget("Capture.md", "../Inbox/Processed"), "Inbox/Processed/Capture.md");
});

test("the inbox defaults are on, flag processing, into Inbox/Processed", () => {
  assert.deepEqual(DEFAULT_INBOX_SETTINGS, { enabled: true, processing: "flag", folder: "Inbox/Processed" });
});
