import assert from "node:assert/strict";
import { test } from "node:test";
import { allowDevice, askToBeKnown, deviceCode, deviceId, deviceOf, newDevicePair, refuseDevice, setThisDevice, type Device } from "../src/agent-device.ts";
import { connectCommand, connectInstruction, type ConnectChoice } from "../src/agent-instruction.ts";
import { askAgent, agentsView, askingDevices, cutOff, holdOf, refreshAgents, setHelperPlace, subscribeAgents, switchAgent, type OutsideAgent } from "../src/ai-agents.ts";
import { rowsOf } from "../src/ai-connected-list.ts";
import { eventText, isAiPath, parseCard, parseDevice, parseLive, parseSwitch, signedMessage, signedVouch, type AgentEvent } from "../src/ai-files.ts";
import type { AiFiles, LocalAgentList, NoteHost } from "../src/host.ts";

function vault(files = new Map<string, string>()) {
  const aiFiles = {
    list: async (folder: string) => [...files.keys()].filter((path) => path.startsWith(`${folder}/`)).sort(),
    read: async (paths: string[]) => paths.map((path) => files.has(path) ? { text: files.get(path)!, revision: `r:${files.get(path)}` } : null),
    write: async (path: string, text: string, expected: string | null) => {
      assert.ok(isAiPath(path), path);
      assert.equal(files.has(path) ? `r:${files.get(path)}` : null, expected);
      files.set(path, text);
      return `r:${text}`;
    },
  } as unknown as AiFiles;
  return { host: { aiFiles } as NoteHost, files };
}
const bytes = (text: string) => Uint8Array.from(Buffer.from(text, "base64url"));
const verify = async (key: string, sig: string, what: Uint8Array) => crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" },
  await crypto.subtle.importKey("raw", bytes(key), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]), bytes(sig), what as BufferSource);
const device = async (): Promise<Device> => deviceOf(await newDevicePair());
const card = (more: Record<string, unknown> = {}) => JSON.stringify({ v: 1, label: "Claude Code", place: "NAS", seen: Date.now(), runner: "r1", starts: "on", write: true, ...more });
const agent = (more: Partial<OutsideAgent> = {}): OutsideAgent => ({ name: "claude", label: "Claude Code", place: "NAS", seen: Date.now(), runner: "r1", starts: "on", write: true, off: false,
  closed: false, knows: ["me"], switch: { off: false, manual: false, gone: false }, ...more });

// The same vector as `what_is_signed_is_the_same_in_the_app_and_here` in crates/pkm-core/src/ai_files.rs.
test("what is signed is the same in the app and in the core", () => {
  const event: AgentEvent = { id: "5-m", v: 1, at: 5, from: "user", agent: "claude", to: "r1", text: "Zkra\u0301t\n1:x", note: { path: "A.md", source: "# A\n" } };
  assert.equal(new TextDecoder().decode(signedMessage("c", event)), "frostflake-agent-message-1\n1:c\n3:5-m\n1:5\n6:claude\n2:r1\n11:Zkra\u0301t\n1:x\n4:A.md\n4:# A\n\n");
  assert.ok(new TextDecoder().decode(signedMessage("c", { ...event, note: undefined })).endsWith("-\n-\n"));
});

test("a message names the installation it is for and carries this device's signature", async () => {
  const me = await device();
  setThisDevice(me);
  const { host, files } = vault(new Map([[".frostflake/agents/claude.json", card({ knows: [me.id] })]]));
  const chat = await askAgent(host, "claude", "Build it", { note: { path: "A.md", source: "# A\n" } });
  const { message } = agentsView(host).chats[0];
  assert.deepEqual([message.to, message.key], ["r1", me.key]);
  assert.ok(await verify(me.key, message.sig!, signedMessage(chat, message)));
  assert.equal(await verify(me.key, message.sig!, signedMessage("another", message)), false, "it is no message of another chat");
  assert.ok(files.get(eventFile(files))!.includes(message.sig!));
  assert.equal(eventText(message), files.get(eventFile(files)));
  // The private half cannot be read out of the page.
  await assert.rejects(crypto.subtle.exportKey("pkcs8", (await newDevicePair()).privateKey));
});
const eventFile = (files: Map<string, string>) => [...files.keys()].find((path) => path.startsWith(".frostflake/chats/"))!;

test("a new device asks, a known one allows it by its code, and either can be taken back", async () => {
  const known = await device(), fresh = await device();
  const { host, files } = vault(new Map([[".frostflake/agents/claude.json", card({ knows: [known.id] })]]));
  setThisDevice(fresh);
  await refreshAgents(host);
  assert.equal(holdOf(agentsView(host).cards[0], fresh.id)?.kind, "ask");
  await askAgent(host, "claude", "Hello");
  const path = `.frostflake/devices/${fresh.id}.json`;
  assert.equal(parseDevice(files.get(path)!)?.by, undefined);
  assert.deepEqual(askingDevices(agentsView(host)), [], "a device does not ask itself");
  setThisDevice(known);
  await refreshAgents(host);
  assert.deepEqual(askingDevices(agentsView(host)).map((item) => item.id), [fresh.id]);
  await allowDevice(host, fresh.id);
  const { by, key, name } = parseDevice(files.get(path)!)!;
  assert.ok(await verify(known.key, by!.sig, signedVouch(key, name, by!.at)));
  await refreshAgents(host);
  assert.deepEqual(askingDevices(agentsView(host)), []);
  await refuseDevice(host, fresh.id);
  assert.equal(parseDevice(files.get(path)!)!.off, true);
  await allowDevice(host, fresh.id);
  const later = parseDevice(files.get(path)!)!;
  assert.ok(!later.off && later.by!.at > by!.at, "allowing again is a newer word");
  // Asking again changes nothing that was said.
  setThisDevice(fresh);
  const before = files.get(path);
  await askToBeKnown(host);
  assert.equal(files.get(path), before);
});

test("a request whose key was exchanged is not allowed under the old code", async () => {
  const known = await device(), fresh = await device(), thief = await device();
  const path = `.frostflake/devices/${fresh.id}.json`;
  const { host } = vault(new Map([[path, JSON.stringify({ v: 1, key: thief.key, name: "Phone" })]]));
  setThisDevice(known);
  await assert.rejects(allowDevice(host, fresh.id), /changed/);
  assert.equal(await deviceId(fresh.key), fresh.id);
  assert.match(deviceCode(fresh.id), /^([0-9a-f]{4} ){3}[0-9a-f]{4}$/);
});

test("an agent that is cut off gets no message, from any device", async () => {
  setThisDevice(await device());
  const { host, files } = vault(new Map([[".frostflake/agents/claude.json", card()]]));
  await switchAgent(host, "claude", { off: true });
  await assert.rejects(askAgent(host, "claude", "Hello"), /cut off/);
  assert.ok(![...files.keys()].some((path) => path.includes("/chats/")));
  await switchAgent(host, "claude", { off: false, manual: true });
  assert.deepEqual(parseSwitch(files.get(".frostflake/switches/claude.json")!), { off: false, manual: true, gone: false });
  await switchAgent(host, "claude", { gone: true });
  assert.deepEqual(agentsView(host).cards, [], "a removed agent is gone from the list");
  assert.equal(parseSwitch("{").off, true, "a damaged switch still cuts off");
});

test("a page that keeps no key still sends, and says that nothing starts for it", async () => {
  setThisDevice(null);
  const { host } = vault(new Map([[".frostflake/agents/claude.json", card()]]));
  await askAgent(host, "claude", "Hello");
  assert.equal(agentsView(host).chats[0].message.sig, undefined);
  assert.equal(holdOf(agentsView(host).cards[0], agentsView(host).me)?.kind, "key");
});

test("the chat says what is in the way of an answer, and where", () => {
  const now = Date.now();
  assert.equal(holdOf(agent(), "me"), null);
  assert.equal(holdOf(agent({ starts: "off" }), "me")?.kind, "manual");
  assert.equal(holdOf(agent({ switch: { off: false, manual: true, gone: false } }), "me")?.kind, "manual");
  assert.match(holdOf(agent({ starts: "never" }), "me")!.text, /NAS cannot start Claude Code/);
  assert.equal(holdOf(agent({ closed: true }), "me")?.kind, "away");
  const away = holdOf(agent({ seen: now - 3 * 3600_000 }), "me", 0, now)!;
  assert.equal(away.kind, "away");
  assert.match(away.text, /NAS looks switched off or offline.*3 h ago/);
  assert.equal(holdOf(agent(), "me", 5 * 60_000)?.kind, "slow");
  // In a Flatpak on that computer itself the helper is what is missing.
  setHelperPlace("NAS");
  assert.match(holdOf(agent({ closed: true }), "me")!.text, /helper that starts Claude Code on this computer is not running/);
  assert.equal(holdOf(agent(), "me"), null);
  setHelperPlace("Laptop");
  assert.match(holdOf(agent({ closed: true }), "me")!.text, /closed on NAS/);
  setHelperPlace(null);
  assert.match(holdOf(agent({ knows: [] }), "me")!.text, /Connect Claude Code again/);
  assert.match(cutOff(agent({ off: true }))!, /on NAS/);
  assert.match(cutOff(agent({ starts: "never", write: false }))!, /only read/);
  assert.equal(cutOff(agent()), null);
});

test("cards, live answers and devices of a stranger are read with care", () => {
  assert.equal(parseCard(".frostflake/agents/claude.json", "{"), null);
  const odd = parseCard(".frostflake/agents/claude.json", JSON.stringify({ v: 1, label: 5, starts: "always", knows: ["x", "0123456789abcdef"], write: "yes", program: "rm" }))!;
  assert.deepEqual([odd.label, odd.starts, odd.knows, odd.write, "program" in odd], ["", "never", ["0123456789abcdef"], false, false]);
  assert.equal(parseLive('{"v":1,"chat":"c","re":"r","text":""}'), null);
  assert.equal(parseDevice('{"v":1}'), null);
});

test("this computer's agents and the others make one list, and a taken name is told apart", () => {
  const local: LocalAgentList = { place: "Desktop", runner: "r2", starts: true, devices: {}, agents: [{ name: "claude", label: "Claude Code", program: "claude", args: [], folder: "/x", on: true, auto: true, write: true, seen: 9 },
    { name: "codex", label: "Codex", program: "codex", args: [], folder: "/x", on: true, auto: true, write: false, seen: 9 }] };
  const rows = rowsOf([agent({ runner: "r1" }), agent({ name: "codex", runner: "r2", place: "Desktop" })], local);
  assert.deepEqual(rows.map((row) => [row.name, !!row.mine, row.taken, row.place]), [["claude", true, true, "Desktop"], ["codex", true, false, "Desktop"], ["claude", false, false, "NAS"]]);
  assert.equal(rowsOf([agent()], null).length, 1);
});

test("one instruction connects an agent, without sudo and without a word the shell could take apart", () => {
  const choice: ConnectChoice = { kind: "claude", write: true, here: { folder: "/home/me/My 'notes'; ls", command: ["/home/me/Apps/Frostflake.AppImage", "mcp"], keeps: false }, vault: "My notes", device: "KEY" };
  assert.equal(connectCommand(choice), "/home/me/Apps/Frostflake.AppImage mcp connect claude '/home/me/My '\\''notes'\\''; ls' --for KEY");
  assert.equal(connectCommand({ ...choice, here: { folder: "/v", command: ["/f/pkm-mcp"], keeps: true }, instead: "r1", write: false }), "/f/pkm-mcp connect claude /v --read-only --for KEY --keep-running --instead r1");
  const there = { ...choice, here: null };
  assert.equal(connectCommand(there), "pkm-mcp connect claude VAULT_FOLDER --for KEY --keep-running");
  assert.equal(connectCommand({ ...there, kind: "other", name: "My $agent", command: "my-agent --quiet", device: null }), "pkm-mcp connect 'My $agent' VAULT_FOLDER --keep-running -- my-agent --quiet");
  for (const item of [choice, there]) {
    const text = connectInstruction(item);
    assert.ok(text.includes(connectCommand(item)));
    assert.match(text, /no administrator rights/);
    assert.doesNotMatch(text, /sudo/);
  }
  assert.match(connectInstruction(there), /vault "My notes"/);
});

test("after a message the answer is looked for soon, also when nothing was awaited before", async () => {
  setThisDevice(null);
  const { host, files } = vault(new Map([[".frostflake/agents/claude.json", card()]]));
  const stop = subscribeAgents(host, () => {});
  try {
    await refreshAgents(host);
    const chat = await askAgent(host, "claude", "Hello");
    const { message } = agentsView(host).chats[0];
    files.set(`.frostflake/chats/${chat}/9999999999999-x.json`, JSON.stringify({ v: 1, at: Date.now(), from: "agent", agent: "claude", re: message.id, state: "done", text: "Hi" }));
    for (let turn = 0; turn < 40 && agentsView(host).chats[0].state !== "done"; turn += 1) await new Promise((done) => setTimeout(done, 100));
    assert.equal(agentsView(host).chats[0].state, "done");
  } finally { stop(); }
});

test("no key is made without an agent, nor where the browser is to keep nothing", async () => {
  let opened = 0;
  const scope = globalThis as { indexedDB?: unknown; frostflakeStorageGuard?: unknown };
  const before = scope.indexedDB;
  scope.indexedDB = { open: () => { opened += 1; throw new Error("refused"); } };
  try {
    setThisDevice(undefined);
    await refreshAgents(vault().host);
    assert.equal(opened, 0, "a vault without agents");
    scope.frostflakeStorageGuard = { violations: [] };
    const { host } = vault(new Map([[".frostflake/agents/claude.json", card()]]));
    await refreshAgents(host);
    assert.equal(opened, 0, "a vault that stays on the server");
    assert.equal(holdOf(agentsView(host).cards[0], agentsView(host).me)?.kind, "key");
    setThisDevice(undefined);
    delete scope.frostflakeStorageGuard;
    await refreshAgents(host);
    assert.equal(opened, 1, "any other page looks for its key");
  } finally { scope.indexedDB = before; delete scope.frostflakeStorageGuard; setThisDevice(null); }
});
