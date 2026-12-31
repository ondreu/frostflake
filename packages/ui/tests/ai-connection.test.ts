import { simpleReader } from "./fixtures/simple-reader.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addressOf, agentConfig, agentReady, agentWaits, aiKeyMoved, holdAiKey, loadAiKey, providerPatch, readAgentLink, readAiConfig, readAiKey, setAiVault, setKeyVault, shareModeNow, writeAgentLink, writeAiConfig, writeAiKey, type AiConfig,
} from "../src/ai-config.ts";
import {
  acceptConnection, connectionText, declineConnection, parseConnection, plainAddress, proposalFor, publishConnection, refreshConnections, setConnectionHost, trashConnection,
} from "../src/ai-connection.ts";
import { currentConversation, resetChatStore, sendMessage } from "../src/ai-chat-store.ts";
import { searchWeb } from "../src/ai-research.ts";
import type { NoteHost } from "../src/host.ts";

// The provider, address and model sync; an address is used only after a yes on
// this device, and the key never leaves the device it was typed on.

const HOME = "https://models.home.test/v1", CLOUD = "https://cloud.test/v1";
const MAIN = ".frostflake/connections/main.json", ED = ".frostflake/connections/agent-ed-1.json";
const ED_FILE = { ".frostflake/assistants/ed-1.md": "---\nname: Ed\n---\n\nStrict.\n" };

/** One vault both devices see, and what each keeps for itself. */
function world(files: Record<string, string> = {}) {
  const shared = new Map(Object.entries(files));
  const rev = (text: string) => `r${text}`;
  const host = () => ({ ...simpleReader, aiFiles: {
    list: async (folder: string) => [...shared.keys()].filter((path) => path.startsWith(`${folder}/`)).sort(),
    read: async (paths: string[]) => paths.map((path) => shared.has(path) ? { text: shared.get(path)!, revision: rev(shared.get(path)!) } : null),
    write: async (path: string, text: string, expected: string | null) => {
      const now = shared.has(path) ? rev(shared.get(path)!) : null;
      if (now !== expected) throw { kind: "conflict" };
      shared.set(path, text); return rev(text);
    },
    trash: async (path: string) => { shared.delete(path); return path; },
  } }) as unknown as NoteHost;
  const device = () => ({ storage: new Map<string, string>(), host: host() });
  const on = async (which: ReturnType<typeof device>) => {
    const { storage } = which;
    (globalThis as { localStorage?: unknown }).localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => void storage.set(key, value), removeItem: (key: string) => void storage.delete(key) };
    setConnectionHost(null); setKeyVault(null); setAiVault("v"); resetChatStore();
    setConnectionHost(which.host);
    await refreshConnections();
  };
  return { shared, device, on };
}
const use = (config: Partial<AiConfig>) => writeAiConfig({ provider: "openai", baseUrl: HOME, model: "big", ...config });
const file = (baseUrl: string, model: string, more = {}) => connectionText({ own: true, provider: "openai", baseUrl, model, ...more });

function model() {
  const sent: { url: string; auth: string | null }[] = [];
  const run = (async (url: string, init: RequestInit) => {
    sent.push({ url, auth: (init.headers as Record<string, string>).authorization ?? null });
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\n`, { status: 200 });
  }) as unknown as typeof fetch;
  return { sent, run };
}

test("a new device is asked once, sends nothing before yes, and needs its own key", async () => {
  const { shared, device, on } = world();
  const laptop = device(), phone = device();
  await on(laptop);
  use({}); await writeAiKey("sk-laptop-secret");
  assert.equal(await publishConnection(null), "kept");
  assert.deepEqual(JSON.parse(shared.get(MAIN)!), { v: 1, provider: "openai", baseUrl: HOME, model: "big" });
  assert.doesNotMatch([...shared.values(), ...laptop.storage.values()].join(), /sk-laptop/, "the key is nowhere it could sync from");
  await on(phone);
  const { sent, run } = model();
  assert.equal(readAiConfig().baseUrl, "", "the file changes no setting by itself");
  assert.equal(proposalFor(null)?.connection.baseUrl, HOME);
  await sendMessage({ host: phone.host, text: "hello", fetch: run });
  assert.equal(sent.some((item) => item.url.startsWith(HOME)), false, "nothing goes to an address nobody agreed to");
  await acceptConnection(proposalFor(null)!, "sk-phone");
  assert.equal(proposalFor(null), null);
  assert.equal(readAiConfig().model, "big");
  resetChatStore();
  setAiVault("v");
  sent.length = 0;
  await sendMessage({ host: phone.host, text: "hello", fetch: run });
  assert.deepEqual(sent, [{ url: `${HOME}/chat/completions`, auth: "Bearer sk-phone" }]);
  await on(phone);
  assert.equal(proposalFor(null), null, "asked once");
});

test("a new address asks again and never gets the old key; a model for the same address does not ask", async () => {
  const { shared, device, on } = world({ [MAIN]: file(HOME, "big") });
  const phone = device();
  await on(phone);
  await acceptConnection(proposalFor(null)!, "sk-home");
  writeAiConfig({ shareMode: "never", shareAddress: HOME, writeMode: "read" });
  shared.set(MAIN, file(HOME, "bigger"));
  await refreshConnections();
  assert.equal(proposalFor(null), null);
  assert.equal(readAiConfig().model, "bigger");
  assert.equal(readAiKey(), "sk-home");
  shared.set(MAIN, file(CLOUD, "huge"));
  await refreshConnections();
  assert.equal(readAiConfig().baseUrl, HOME, "until yes it goes on as before");
  assert.deepEqual([proposalFor(null)?.connection.baseUrl, proposalFor(null)?.now], [CLOUD, HOME]);
  await acceptConnection(proposalFor(null)!);
  assert.equal(readAiConfig().baseUrl, CLOUD);
  assert.equal(readAiKey(), "", "the key was given for the other address");
  assert.equal(shareModeNow(readAiConfig()), "each", "sending asks again");
  assert.equal(readAiConfig().writeMode, "read", "what the AI may do does not sync");
});

test("no is remembered for the address, and does not push this device's setup onto the others", async () => {
  const { shared, device, on } = world({ [MAIN]: file(CLOUD, "huge") });
  const phone = device();
  await on(phone);
  use({ model: "mine" });
  await refreshConnections();
  declineConnection(proposalFor(null)!);
  await on(phone);
  assert.equal(proposalFor(null), null);
  shared.set(MAIN, file(CLOUD, "huge-2"));
  await refreshConnections();
  assert.equal(proposalFor(null), null, "the same address with another model");
  assert.equal(readAiConfig().model, "mine");
  await publishConnection(null, true);
  assert.equal(shared.get(MAIN), file(CLOUD, "huge-2"));
  shared.set(MAIN, file("https://third.test/v1", "x"));
  await refreshConnections();
  assert.ok(proposalFor(null), "another address is asked about");
});

test("an agent with an address of its own answers nowhere until the question is answered", async () => {
  const { shared, device, on } = world(ED_FILE);
  const laptop = device(), phone = device();
  await on(laptop);
  use({});
  writeAgentLink("ed-1", { own: true, provider: "openai", baseUrl: CLOUD, model: "small" });
  await writeAiKey("sk-ed", true, "agent:ed-1");
  await publishConnection("ed-1");
  assert.doesNotMatch(shared.get(ED)!, /sk-ed/);
  await on(phone);
  use({ model: "phone-model" });
  assert.equal(agentWaits("ed-1"), true);
  assert.equal(agentReady("ed-1"), false);
  const { sent, run } = model();
  await sendMessage({ host: phone.host, text: "private", agent: "ed-1", fetch: run });
  assert.deepEqual(sent, [], "not to its address, nor to the one in Settings instead");
  assert.match(JSON.stringify(currentConversation()!.entries.at(-1)), /set up on another device/);
  await acceptConnection(proposalFor("ed-1")!);
  assert.deepEqual([agentConfig("ed-1").baseUrl, agentConfig("ed-1").model, readAgentLink("ed-1").own], [CLOUD, "small", true]);
  assert.equal(agentConfig("frosty").baseUrl, HOME);
  shared.delete(ED);
  shared.set(ED, file(CLOUD, "", { own: false }));
  await refreshConnections();
  assert.equal(proposalFor("ed-1")?.connection.own, false, "leaving its own address for another is asked about too");
  await trashConnection("ed-1");
  assert.equal(shared.has(ED), false);
  assert.equal(agentWaits("ed-1"), false);
});

test("a no lets the agent answer with the provider in Settings", async () => {
  const { device, on } = world({ ...ED_FILE, [ED]: file(CLOUD, "small") });
  const phone = device();
  await on(phone);
  use({});
  declineConnection(proposalFor("ed-1")!);
  assert.equal(agentReady("ed-1"), true);
  assert.equal(agentConfig("ed-1").baseUrl, HOME);
});

test("another model for the shared provider syncs, and counts only where the address is the same", async () => {
  const { device, on } = world({ ...ED_FILE, [ED]: file(HOME, "small", { own: false }) });
  const phone = device();
  await on(phone);
  use({ baseUrl: CLOUD, model: "huge" });
  assert.equal(proposalFor("ed-1"), null);
  assert.equal(agentConfig("ed-1").model, "huge");
  use({});
  assert.equal(agentConfig("ed-1").model, "small");
});

test("an address that may hold a secret is never written; one that is no address is not proposed", async () => {
  for (const bad of ["https://me:pass@a.test/v1", "https://a.test/v1?key=abc", "https://a.test/v1#k", "javascript:alert(1)", "file:///etc", "a.test", ""]) assert.equal(plainAddress(bad), null, bad);
  assert.equal(plainAddress("https://аpple.test/v1/"), "https://xn--pple-43d.test/v1", "a look-alike shows its real letters");
  const { shared, device, on } = world();
  await on(device());
  use({ baseUrl: "https://me:pass@a.test/v1" });
  assert.equal(await publishConnection(null), "secret");
  use({ baseUrl: "https://a.test/v1?api_key=abc" });
  assert.equal(await publishConnection(null), "secret");
  assert.equal(shared.size, 0);
  for (const text of ["{", "[]", '{"v":2}', '{"v":1,"provider":"mcp","baseUrl":"https://a.test","model":"m"}', '{"v":1,"provider":"openai","baseUrl":"https://u:p@a.test","model":"m"}', '{"v":1,"provider":"openai","baseUrl":"https://a.test","model":"a\\nb"}']) assert.equal(parseConnection(text), null, text);
  assert.equal(addressOf(HOME), HOME);
});

test("a device that uses its own AI app is left alone", async () => {
  const { device, on } = world({ [MAIN]: file(HOME, "big") });
  const desk = device();
  await on(desk);
  writeAiConfig({ provider: "mcp" });
  await refreshConnections();
  assert.equal(proposalFor(null), null);
});

test("the key in Settings goes only to the address it was saved for", async () => {
  const phone = world().device();
  await world().on(phone);
  await writeAiKey("sk-first");
  use({});
  assert.equal(readAiKey(), "sk-first", "typed before the address");
  holdAiKey();
  // Every letter typed is an address of its own.
  for (const baseUrl of [`${HOME}x`, "h", CLOUD]) {
    writeAiConfig({ baseUrl });
    assert.equal(readAiKey(), "", baseUrl);
  }
  assert.equal(aiKeyMoved(), true);
  const { sent, run } = model();
  await sendMessage({ host: phone.host, text: "hello", fetch: run });
  assert.equal(sent.at(-1)!.auth, null, "a message to the new address has no key");
  writeAiConfig({ baseUrl: `${HOME}/` });
  assert.equal(readAiKey(), "sk-first", "a slip that was put right loses nothing");
  writeAiConfig(providerPatch("mcp", readAiConfig()));
  writeAiConfig(providerPatch("openai", readAiConfig()));
  assert.equal(readAiKey(), "sk-first", "the user's own AI app in between");
  writeAiConfig({ provider: "anthropic" });
  assert.equal(readAiKey(), "", "another provider at the same address");
  await writeAiKey("sk-second");
  assert.deepEqual([readAiKey(), aiKeyMoved()], ["sk-second", false]);
});

test("an address that comes back from another device asks again before it sends", async () => {
  const { shared, device, on } = world({ [MAIN]: file(HOME, "big") });
  const phone = device();
  await on(phone);
  // Never asked for HOME once; the device has moved on since.
  use({ baseUrl: CLOUD, shareMode: "never", shareAddress: HOME });
  await refreshConnections();
  await acceptConnection(proposalFor(null)!);
  assert.equal(readAiConfig().baseUrl, HOME);
  assert.equal(shareModeNow(readAiConfig()), "each");
  shared.set(MAIN, connectionText({ own: false, provider: "openai", baseUrl: CLOUD, model: "" }));
  await refreshConnections();
  assert.equal(proposalFor(null), null, "only an agent can follow Settings");
});

test("the card shows no secret of the address in use", async () => {
  const phone = world().device();
  const { on } = world({ [MAIN]: file(HOME, "big") });
  await on(phone);
  use({ baseUrl: "https://user:pw-secret@cloud.test/v1?key=sk-query" });
  setConnectionHost(null); setConnectionHost(world({ [MAIN]: file(HOME, "big") }).device().host);
  await refreshConnections();
  assert.equal(proposalFor(null)?.now, "cloud.test");
});

test("a request that began before the address changed back has no key of the other address", async () => {
  await world().on(world().device());
  use({ provider: "anthropic", searcher: "anthropic" });
  await writeAiKey("sk-home");
  holdAiKey();
  writeAiConfig({ baseUrl: CLOUD });
  const begun = readAiConfig();
  writeAiConfig({ baseUrl: HOME });
  const sent: string[] = [];
  const run = (async (url: string, init: RequestInit) => {
    sent.push(`${new URL(url).host} ${(init.headers as Record<string, string>)["x-api-key"]}`);
    return new Response(JSON.stringify({ content: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  await searchWeb("x", begun, { fetch: run }).catch(() => {});
  await searchWeb("x", readAiConfig(), { fetch: run }).catch(() => {});
  assert.deepEqual([...new Set(sent)], ["cloud.test ", "models.home.test sk-home"]);
});

test("the same address written another way keeps its key, also when it comes from another device", async () => {
  const { device, on } = world({ [MAIN]: file(HOME, "big") });
  const phone = device();
  await on(phone);
  await writeAiKey("sk-home");
  writeAiConfig({ baseUrl: HOME });
  holdAiKey();
  writeAiConfig({ baseUrl: "https://MODELS.home.test:443/v1/" });
  assert.equal(readAiKey(), "sk-home");
  writeAiConfig({ baseUrl: HOME, model: "" });
  await refreshConnections();
  await acceptConnection(proposalFor(null)!);
  assert.deepEqual([readAiKey(), readAiConfig().model], ["sk-home", "big"]);
});

test("while a new address is accepted its key is never paired with the old one", async () => {
  const { device, on } = world({ [MAIN]: file(CLOUD, "huge") });
  await on(device());
  const pairs = new Set<string>();
  const look = () => { if (readAiKey()) pairs.add(`${readAiKey()} ${readAiConfig().baseUrl}`); };
  setKeyVault({ load: async () => { look(); return null; }, save: async () => { look(); }, clear: async () => { look(); } });
  use({}); await writeAiKey("sk-home");
  await refreshConnections();
  await acceptConnection(proposalFor(null)!, "sk-cloud");
  look();
  assert.deepEqual([...pairs], [`sk-home ${HOME}`, `sk-cloud ${CLOUD}`]);
});

test("accepting the address a held key belongs to keeps the key", async () => {
  const { device, on } = world({ [MAIN]: file(HOME, "big") });
  await on(device());
  let disk: string | null = null;
  setKeyVault({ load: async () => disk, save: async (key) => { disk = key; }, clear: async () => { disk = null; } });
  use({}); await writeAiKey("sk-home");
  holdAiKey();
  writeAiConfig({ baseUrl: CLOUD });
  await refreshConnections();
  await acceptConnection(proposalFor(null)!);
  assert.deepEqual([readAiKey(), disk, readAiConfig().baseUrl], ["sk-home", "sk-home", HOME]);
});

test("a key typed for the new address never stands beside the old one, also when the app ends in between", async () => {
  await world().on(world().device());
  let disk: string | null = null;
  const old = use({}) ?? readAiConfig();
  // What a start at this very moment would send to the old address.
  const seen = new Set<string>();
  const look = () => { seen.add(readAiKey("provider", old)); if (disk && readAiConfig().heldAddress) seen.add(disk); };
  setKeyVault({ load: async () => disk, save: async (key) => { look(); disk = key; look(); }, clear: async () => { look(); disk = null; look(); } });
  await writeAiKey("sk-home");
  holdAiKey();
  writeAiConfig({ baseUrl: CLOUD });
  await writeAiKey("sk-cloud");
  look();
  assert.ok(!seen.has("sk-cloud"), [...seen].join());
  assert.deepEqual([readAiKey(), disk], ["sk-cloud", "sk-cloud"]);
  // A disk that does not let the old key go: the new one is not taken, rather than one of them sent astray.
  setKeyVault({ load: async () => "sk-cloud", save: async () => {}, clear: async () => { throw new Error("busy"); } });
  holdAiKey();
  writeAiConfig({ baseUrl: "https://third.test/v1" });
  await writeAiKey("sk-third");
  assert.deepEqual([readAiKey(), aiKeyMoved()], ["", true]);
});

test("where the disk will not let an old key go, a new address is not taken", async () => {
  const { device, on } = world({ ...ED_FILE, [MAIN]: file(CLOUD, "huge"), [ED]: file(CLOUD, "huge") });
  await on(device());
  const disk = new Map<string, string>();
  const vault = (slot: string) => ({ load: async () => disk.get(slot) ?? null, save: async (key: string) => { disk.set(slot, key); }, clear: async () => { if (disk.has(slot)) throw new Error("busy"); } });
  const start = () => setKeyVault(vault("provider"), vault);
  start();
  use({}); await writeAiKey("sk-home");
  writeAgentLink("ed-1", { own: true, provider: "openai", baseUrl: HOME, model: "small" });
  await writeAiKey("sk-ed", true, "agent:ed-1");
  await refreshConnections();
  await assert.rejects(acceptConnection(proposalFor(null)!, "sk-new"), /nothing was changed/);
  await assert.rejects(acceptConnection(proposalFor("ed-1")!, "sk-new"), /nothing was changed/);
  assert.ok(proposalFor(null) && proposalFor("ed-1"), "the questions stay");
  start();
  await loadAiKey(); await loadAiKey("agent:ed-1");
  assert.deepEqual([readAiConfig().baseUrl, readAiKey(), readAgentLink("ed-1").baseUrl, readAiKey("agent:ed-1")], [HOME, "sk-home", HOME, "sk-ed"]);
});
