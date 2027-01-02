// A task's words on a card, over the real core: what is a link, what it says and where it leads.
import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";

const { createArtifactBridge } = await import("../../../../packages/ui/src/artifact-bridge.ts");

test("a task shows its links by name, and a press opens the note", async () => {
  const { host } = await realVault({
    "Plan.md": "# Plan\n\n- [ ] Ask [[People/Eva Nová|Eva]] about [[Roof]] and **[the budget](Money/Budget%202027.md)** #task\n- [ ] Plain words #task\n- [ ] [[Missing]] #task\n",
    "People/Eva Nová.md": "# Eva\n", "Roof.md": "# Roof\n", "Money/Budget 2027.md": "# Budget\n",
  });
  const opened: string[] = [];
  let may = new Set(["vault:query:tasks", "vault:query:note-preview", "vault:query:checkboxes", "vault:action:open-note"]);
  const bridge = createArtifactBridge({ host, artifactId: "a", contentHash: "h", vaultKey: "v", canWrite: () => false, selectedNotePath: "Plan.md",
    hasPermission: (capability: string) => may.has(capability), approveAction: async () => false, openNote: async (path: string) => { opened.push(path); } } as never);
  const ask = async (type: string, name: string, args: object, press = false) => bridge.dispatch({ type, name, args } as never, { trustedGesture: press }) as Promise<{ ok: boolean; data?: any; error?: unknown }>;
  const answer = await ask("query", "tasks", { query: "not done" });
  assert.ok(answer.ok, JSON.stringify(answer));
  const rows = answer.data as { text: string; words?: { text: string; token?: string }[] }[];
  const first = rows.find(({ text }) => text.startsWith("Ask"))!;
  assert.deepEqual(first.words!.map(({ text, token }) => [text, Boolean(token)]), [["Ask ", false], ["Eva", true], [" about ", false], ["Roof", true], [" and ", false], ["the budget", true]]);
  assert.equal(rows.find(({ text }) => text === "Plain words")!.words, undefined);
  assert.doesNotMatch(JSON.stringify(first.words), /People|Money|\.md/, "no path is told");
  const links = first.words!.filter(({ token }) => token);
  for (const { token } of links) assert.equal((await ask("action", "open-note", { token }, true)).ok, true);
  assert.deepEqual(opened, ["People/Eva Nová.md", "Roof.md", "Money/Budget 2027.md"]);
  assert.equal((await ask("action", "open-note", { token: links[0]!.token }, false)).ok, false, "only a press opens it");
  assert.equal((await ask("query", "note-preview", { token: links[0]!.token })).ok, false, "and it is no way to read the note");
  const missing = rows.find(({ text }) => text.includes("Missing"))!.words![0]!;
  assert.equal(missing.text, "Missing");
  assert.equal((await ask("action", "open-note", { token: missing.token }, true)).ok, false);
  const list = await ask("query", "checkboxes", {});
  assert.deepEqual(list.data.items[0].words.map(({ text }: { text: string }) => text).join(""), "Ask Eva about Roof and the budget");
  may = new Set(["vault:action:open-note"]);
  assert.equal((await ask("action", "open-note", { token: links[1]!.token }, true)).ok, false, "it ends with the permission it came from");
  assert.equal(opened.length, 3);
});

test("tasks full of links still come, and the links of the first ones all work", async () => {
  const line = (at: number) => `- [ ] ${at} ${Array.from({ length: 30 }, (_, link) => `[[N${link}|${"ž".repeat(8)}]]`).join(" ").slice(0, 490)} #task\n`;
  const { host } = await realVault({ "Plan.md": Array.from({ length: 50 }, (_, at) => line(at)).join(""), "N0.md": "# N0\n" });
  const opened: string[] = [];
  const bridge = createArtifactBridge({ host, artifactId: "a", contentHash: "h", vaultKey: "v", canWrite: () => false, hasPermission: () => true, approveAction: async () => false, openNote: async (path: string) => { opened.push(path); } } as never);
  const answer = await bridge.dispatch({ type: "query", name: "tasks", args: { query: "not done" } } as never, { trustedGesture: false });
  assert.ok(answer.ok, JSON.stringify(answer));
  const rows = answer.data as { words?: { text: string; token?: string }[] }[];
  assert.equal(rows.length, 50);
  assert.ok(rows[0]!.words!.length <= 20 && rows.slice(0, 8).every(({ words }) => words), "the rows a card shows have their links");
  assert.equal((await bridge.dispatch({ type: "action", name: "open-note", args: { token: rows[0]!.words!.find(({ token }) => token)!.token } } as never, { trustedGesture: true })).ok, true);
  assert.deepEqual(opened, ["N0.md"]);
});
