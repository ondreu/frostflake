import assert from "node:assert/strict";
import { test } from "node:test";
import { inboxCandidates, mayMatch, ruledDaily, type RuleCall } from "../src/vault-rules.ts";

test("a note that could match is never left out before the core looks", () => {
  const tag = { match: "all" as const, conditions: [{ tag: "inbox" }] };
  assert.equal(mayMatch(tag, { path: "A.md", source: "---\ntags: [INBOX/home]\n---\n" }), true);
  assert.equal(mayMatch(tag, { path: "A.md", source: "---\ntags: [\"in\\u0062ox\"]\n---\n" }), true, "an escape may spell anything");
  assert.equal(mayMatch(tag, { path: "A.md", source: "nothing" }), false);
  assert.equal(mayMatch({ match: "all", conditions: [{ tag: "příjem" }] }, { path: "A.md", source: "x" }), true, "letters with several spellings");
  const any = { match: "any" as const, conditions: [{ folder: "In" }, { property: "state", value: "new" }] };
  assert.deepEqual([["In/A.md", ""], ["Inn/A.md", ""], ["B.md", "State: new"]].map(([path, source]) => mayMatch(any, { path, source })), [true, false, true]);
  assert.equal(mayMatch({ match: "all", conditions: [{ folder: "" }] }, { path: "A.md", source: "" }), true);
});

test("without a rule the usual captures are looked at", () => {
  const notes = [{ path: "Inbox/A.md", source: "" }, { path: "B.md", source: "---\nINBOX: app\n---\n" }, { path: "C.md", source: "x" }];
  assert.deepEqual(inboxCandidates({ version: 1 }, notes).map(({ path }) => path), ["Inbox/A.md", "B.md"]);
});

test("a vault without rules asks the core nothing about its days, and one with them reads only notes named after a day", async () => {
  const asked: unknown[] = [], reads: string[] = [];
  const call: RuleCall = async (_text, request) => {
    asked.push(request.op);
    if (request.op === "daily_settings") return { settings: { folder: "J" }, ruled: true, reads: true };
    if (request.op === "daily_days") return [{ date: "2026-12-22", path: "a.md" }, { date: "2026-12-23", path: "b.md" }, { date: "2026-12-23", path: "c.md" }];
    return ["a.md", "c.md"];
  };
  const vault = { paths: async () => ["a.md", "b.md", "c.md", "other.md"], templates: async () => "Templates", read: async (path: string) => { reads.push(path); return ""; } };
  assert.equal(await ruledDaily(call, null, {}, vault), null);
  assert.deepEqual(asked, []);
  const own = await ruledDaily(call, "{}", {}, vault);
  assert.deepEqual(own?.settings, { folder: "J" });
  assert.deepEqual((await own!.days()).map(({ path }) => path), ["c.md", "a.md"]);
  reads.length = 0;
  assert.deepEqual((await own!.days((date) => date === "2026-12-22")).map(({ path }) => path), ["a.md"]);
  assert.deepEqual(reads, ["a.md"]);
});

test("rules nobody can read leave the days to the settings", async () => {
  const vault = { paths: async () => [], templates: async () => "", read: async () => "" };
  const refuse = (code: string): RuleCall => async () => { throw { code }; };
  assert.equal(await ruledDaily(refuse("invalid_rules"), "", {}, vault), null);
  await assert.rejects(ruledDaily(refuse("storage_failed"), "", {}, vault));
});
