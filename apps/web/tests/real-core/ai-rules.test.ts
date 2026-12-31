// Where a new rule goes in AGENTS.md, over the real core: the same cases as in crates/pkm-core.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { realVault } from "./host.ts";

const { addRule, proposeRule, ruleLine, rulesText } = await (import(`../../../../packages/ui/src/${"ai-rules"}.ts`) as Promise<typeof import("../../../../packages/ui/src/ai-rules.ts")>);
const cases = JSON.parse(readFileSync(new URL("../../../../crates/pkm-core/tests/fixtures/agent-rules.json", import.meta.url), "utf8"));

test("a rule goes where the core puts it", async () => {
  const { host } = await realVault({});
  for (const { name, source, rule, after } of cases.add) {
    const put = await addRule(host, source, ruleLine(rule)!), was = Buffer.from(source);
    assert.equal(put && Buffer.concat([was.subarray(0, put.at), Buffer.from(put.text), was.subarray(put.at)]).toString(), after, name);
  }
});

test("a rule joins the user's own, once, and Undo takes it back", async () => {
  const was = "\uFEFF# Mine\r\n\r\n## Rules\r\n\r\n- Žádné podsložky\r\n\r\n## Other\r\n";
  const { host, text } = await realVault({ "AGENTS.md": was });
  const call = (rule: string) => ({ id: "c", name: "add_rule", args: { text: rule } });
  const undo = await (await proposeRule(call("Name meetings by date"), host)).apply();
  assert.equal(await text("AGENTS.md"), was.replace("podsložky\r\n", "podsložky\r\n- Name meetings by date\r\n"));
  assert.match(await rulesText(host), /- Name meetings by date/);
  await assert.rejects(proposeRule(call("name meetings by DATE"), host), /there already/);
  await undo!();
  assert.equal(await text("AGENTS.md"), was);
});
