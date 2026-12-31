import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { addRule, newRulesFile, proposeRule, ruleLine, rulesPrompt, rulesText, startRules } from "../src/ai-rules.ts";
import type { NoteHost } from "../src/host.ts";

const cases = JSON.parse(readFileSync(new URL("../../../crates/pkm-core/tests/fixtures/agent-rules.json", import.meta.url), "utf8"));

test("a rule goes where the core puts it", () => {
  for (const { name, source, rule, after } of cases.add) {
    const put = addRule(source, ruleLine(rule)!);
    assert.equal(put && source.slice(0, put.at) + put.text + source.slice(put.at), after, name);
  }
  assert.equal(newRulesFile("- One"), cases.new);
  for (const bad of ["", "  ", "- ", "x".repeat(501)]) assert.equal(ruleLine(bad), null, bad);
});

function vault(files: Map<string, string>) {
  return { files, host: {
    readNote: async (path: string) => { if (!files.has(path)) throw { kind: "failed", code: "note_not_found" }; return { path, source: files.get(path)!, revision: `r:${files.get(path)}` }; },
    editNote: async ({ path, revision, patches: [patch] }: any) => {
      assert.equal(revision, `r:${files.get(path)}`);
      const was = Buffer.from(files.get(path)!);
      files.set(path, Buffer.concat([was.subarray(0, patch.startByte), Buffer.from(patch.replacement), was.subarray(patch.endByte)]).toString());
      return { source: files.get(path), revision: `r:${files.get(path)}` };
    },
    deleteNote: async ({ path }: any) => { files.delete(path); return {}; },
    aiFiles: { write: async (path: string, text: string, expected: string | null) => { assert.equal(expected, null); assert.ok(!files.has(path)); files.set(path, text); return `r:${text}`; } },
  } as unknown as NoteHost };
}
const call = (text: string) => ({ id: "c", name: "add_rule", args: { text } });

test("the first rule makes the file, the next joins it, and Undo takes each back", async () => {
  const { host, files } = vault(new Map());
  assert.equal(await rulesText(host), "");
  const undo = await (await proposeRule(call("Žádné podsložky"), host)).apply();
  assert.match(files.get("AGENTS.md")!, /## Rules\n\n- Žádné podsložky\n$/);
  const second = await (await proposeRule(call("Name meetings by date"), host)).apply();
  assert.match(await rulesText(host), /- Žádné podsložky\n- Name meetings by date$/);
  await assert.rejects(proposeRule(call("name meetings by DATE"), host), /there already/);
  await second!();
  assert.match(files.get("AGENTS.md")!, /- Žádné podsložky\n$/);
  await undo!();
  assert.equal(files.size, 0);
});

test("opening the rules makes the file once and never over the user's own", async () => {
  const { host, files } = vault(new Map([["AGENTS.md", "mine"]]));
  await startRules(host);
  assert.equal(files.get("AGENTS.md"), "mine");
  files.clear();
  await startRules(host);
  assert.match(files.get("AGENTS.md")!, /## Rules\n$/);
});

test("the model is told the rules, and how to keep one only where it may write", () => {
  assert.equal(rulesPrompt("", false), "");
  assert.match(rulesPrompt("- One", false), /<rules>\n- One\n<\/rules>/);
  assert.doesNotMatch(rulesPrompt("- One", false), /add_rule/);
  assert.match(rulesPrompt("", true), /add_rule/);
});
