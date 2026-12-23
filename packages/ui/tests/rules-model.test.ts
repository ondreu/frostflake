import assert from "node:assert/strict";
import { test } from "node:test";
import { doneWords, draftRule, getsWords, matchWords, previewNotes, removeRow, ruleDraft, standardDaily, standardInbox, unfinished } from "../src/rules-model.ts";

test("a rule is the same after it was in the form", () => {
  for (const rule of [
    { match: "any" as const, conditions: [{ tag: "inbox" }, { folder: "Inbox" }, { property: "status", value: "new" }], new: 1 },
    { match: "all" as const, conditions: [{ folder: "" }, { property: "inbox" }] },
    standardInbox(true), standardInbox(false), standardDaily({ folder: "/Journal/", format: "YYYY-MM-DD" }).rule,
  ]) assert.deepEqual(draftRule(ruleDraft(rule)), rule);
  assert.deepEqual(draftRule({ match: "all", fresh: 0, rows: [{ kind: "tag", value: " #day ", to: "" }, { kind: "folder", value: "/A/B/", to: "" }] }),
    { match: "all", conditions: [{ tag: "day" }, { folder: "A/B" }] });
});

test("the condition for new notes follows its row", () => {
  const draft = ruleDraft({ match: "any", conditions: [{ tag: "a" }, { tag: "b" }, { tag: "c" }], new: 2 });
  assert.equal(draftRule(removeRow(draft, 0)).new, 1);
  assert.equal(draftRule(removeRow(draft, 2)).new, 0);
  assert.equal(removeRow(removeRow(draft, 0), 0).fresh, 0);
});

test("a row without a word is not asked about", () => {
  assert.equal(unfinished({ match: "all", fresh: 0, rows: [{ kind: "tag", value: "#", to: "" }] }), true);
  assert.equal(unfinished({ match: "all", fresh: 0, rows: [{ kind: "folder", value: "", to: "" }] }), false);
});

test("what matches and what a check does is said in words", () => {
  assert.equal(matchWords(31, 23), "31 notes match, 8 more than now.");
  assert.equal(matchWords(1, 4), "1 note matches, 3 fewer than now.");
  assert.equal(matchWords(2, 2), "2 notes match.");
  assert.deepEqual(previewNotes({ count: 1, finished: 1, undated: 2, paths: [], next: null }).length, 2);
  assert.equal(getsWords({ match: "any", conditions: [{ folder: "A" }, { tag: "day" }], new: 1 }), "the tag #day");
  assert.equal(getsWords({ match: "all", conditions: [{ property: "kind", value: "day" }, { tag: "day" }] }), "kind set to day and the tag #day");
  assert.equal(doneWords({ to: "trash" }), "Moves to Trash");
  assert.equal(doneWords({ to: "folder", folder: "Archive", set: { property: "processed", value: "true" } }), "Moves to Archive, marked as processed");
  assert.equal(doneWords({ to: "stay", set: { property: "state", value: "read" } }), "Stays where it is, state set to read");
});
