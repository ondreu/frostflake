import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { DeviceMap } from "../src/devices.ts";

// Two devices in one process: each has its own storage, and `on` makes one of them the one that runs.
type Box = { values: Map<string, string>; secrets: Map<string, unknown> };
let box: Box = { values: new Map(), secrets: new Map() };
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (key: string) => box.values.get(key) ?? null, setItem: (key: string, value: string) => void box.values.set(key, value), removeItem: (key: string) => void box.values.delete(key),
  get length() { return box.values.size; }, key: (index: number) => [...box.values.keys()][index] ?? null,
} });
const config = await import("../src/ai-config.ts");
const connection = await import("../src/ai-connection.ts");
const chats = await import("../src/ai-chat-store.ts");
const own = await import("../src/own-devices.ts");
const { OwnSync } = await import("../src/own-sync.ts");
type Host = import("../src/own-sync.ts").OwnSyncHost;

const DESK = "00000000000000aa", PHONE = "00000000000000bb", GUEST = "00000000000000cc";
const NAMES = { [DESK]: "Desk", [PHONE]: "Phone", [GUEST]: "Guest" };
const URL1 = "https://one.example/v1", URL2 = "https://two.example/v1";

/** What pkm-mesh does between two devices: records go only where both say own. */
class Mesh {
  held = new Map<string, Map<string, string>>();
  own = new Map<string, string[]>();
  inbox = new Map<string, [string, [string, string][]][]>();
  puts = 0;
  members = [DESK, PHONE, GUEST];
  map(me: string): DeviceMap {
    return { as_of: 1, state: "running", this_removed: !this.members.includes(me), removal_unsaved: false, guests: [], links: [], last_round_at: 1, next_round_at: 2, writes: 0,
      devices: Object.entries(NAMES).map(([fingerprint, name]) => ({ name, fingerprint, status: fingerprint === me ? "this" : this.members.includes(fingerprint) ? "member" : "removed",
        added_by: null, added: [], last_session_at: 1, sessions: 1, via: "lan", active: true })) };
  }
  host(me: string): Host {
    return {
      devices: async () => this.map(me),
      put: async (list, changed) => {
        this.puts++;
        this.own.set(me, list);
        const held = this.held.get(me) ?? new Map();
        for (const [name, text] of changed) held.set(name, text);
        this.held.set(me, held);
      },
      take: async () => {
        const records = this.inbox.get(me) ?? [];
        this.inbox.set(me, []);
        const says = Object.fromEntries([...this.own].filter(([from]) => from !== me).map(([from, list]) => [from, list.includes(me)]));
        return { records, says, held: this.held.get(me)?.size ?? 0 };
      },
    };
  }
  meet(a: string, b: string) {
    if (!this.own.get(a)?.includes(b) || !this.own.get(b)?.includes(a)) return;
    const [from, to] = [this.held.get(a)!, this.held.get(b)!];
    const differ = (x: Map<string, string>, y: Map<string, string>) => [...x].filter(([name, text]) => y.get(name) !== text);
    this.inbox.get(b)!.push([a, differ(from, to)]);
    this.inbox.get(a)!.push([b, differ(to, from)]);
  }
}

class Device {
  box: Box = { values: new Map(), secrets: new Map() };
  sync: InstanceType<typeof OwnSync>;
  readonly name: string;
  constructor(name: string, mesh: Mesh) { this.name = name; this.sync = new OwnSync(mesh.host(name), "v"); }
  async on<T>(run: () => T | Promise<T>): Promise<T> {
    box = this.box;
    const records = { get: async (id: string) => this.box.secrets.get(id), put: async (id: string, value: unknown) => void this.box.secrets.set(id, value), delete: async (id: string) => void this.box.secrets.delete(id) };
    config.setKeyVault(config.encryptedVault(records), (slot) => config.encryptedVault(records, undefined, slot));
    config.setAiVault("v");
    chats.reloadChatStore();
    chats.setChatVault("v");
    return run();
  }
  round() { return this.on(() => this.sync.round()); }
  config() { return this.on(() => config.readAiConfig()); }
  key(name: Parameters<typeof config.loadAiKey>[0] = "provider") { return this.on(async () => { await config.loadAiKey(name); return config.readAiKey(name); }); }
  setUp(baseUrl: string, key: string, model = "m1") {
    return this.on(async () => { config.writeAiConfig({ provider: "openai", baseUrl, model }); await config.writeAiKey(key); });
  }
  proposal() { return this.on(async () => { await this.sync.round(); return connection.proposalFor(null); }); }
}
let mesh: Mesh, desk: Device, phone: Device;
beforeEach(async () => {
  mesh = new Mesh(); desk = new Device(DESK, mesh); phone = new Device(PHONE, mesh);
  await desk.on(() => own.sayOwn(PHONE, true));
  await phone.on(() => own.sayOwn(DESK, true));
  connection.setOwnProposals([]);
});
/** Until neither has anything new to say. */
async function settle(...pairs: [Device, Device][]) {
  for (let round = 0; round < 4; round++) for (const [a, b] of pairs.length ? pairs : [[desk, phone] as [Device, Device]]) {
    await a.round(); await b.round();
    mesh.meet(a.name, b.name);
    await a.round(); await b.round();
  }
}

test("a new device gets the provider, its key and the search, and asks before everything as if set up by hand", async () => {
  await desk.setUp(URL1, "fake-key-1");
  await desk.on(async () => {
    config.writeAiConfig({ ...config.presetPatch("free", config.readAiConfig()), searcher: "tavily" });
    await config.writeAiKey("fake-search-key", true, "search");
  });
  await settle();
  const here = await phone.config();
  assert.deepEqual([here.baseUrl, here.model, here.searcher], [URL1, "m1", "tavily"]);
  assert.equal(await phone.key(), "fake-key-1");
  assert.equal(await phone.key("search"), "fake-search-key");
  assert.deepEqual([here.shareMode, here.writeMode, here.searchMode], ["each", "confirm", "ask"], "what the desk may do is not what the phone may");
  assert.equal((await desk.config()).writeMode, "auto");
  // Nothing readable is left on either device.
  for (const device of [desk, phone]) for (const [name, value] of device.box.values) assert.ok(!value.includes("fake-"), name);
  const puts = mesh.puts;
  await settle();
  assert.equal(mesh.puts, puts, "and then there is nothing more to say");
});

test("nothing goes to a device that is someone else's, or not called own by both", async () => {
  await desk.setUp(URL1, "fake-key-1");
  await phone.on(() => own.sayOwn(DESK, false));
  await settle();
  assert.equal((await phone.config()).baseUrl, "");
  const guest = new Device(GUEST, mesh);
  await guest.on(() => own.sayOwn(DESK, true));
  await settle([desk, guest]);
  assert.equal((await guest.config()).baseUrl, "");
  assert.ok(!(mesh.own.get(DESK) ?? []).includes(GUEST));
});

test("a removed device is no longer the user's own", async () => {
  await settle();
  assert.deepEqual(mesh.own.get(DESK), [PHONE]);
  mesh.members = [DESK, GUEST];
  await desk.round();
  assert.deepEqual(mesh.own.get(DESK), []);
});

test("one own device vouches for another", async () => {
  const guest = new Device(GUEST, mesh);
  await guest.on(() => own.sayOwn(DESK, true));
  await desk.on(() => own.sayOwn(GUEST, true));
  await settle([desk, phone], [desk, guest]);
  assert.equal(await phone.on(() => own.isOwn(GUEST)), true);
  assert.equal(await guest.on(() => own.isOwn(PHONE)), true);
});

test("an address changed later is asked about, and its key waits with it", async () => {
  await desk.setUp(URL1, "fake-key-1");
  await settle();
  await desk.setUp(URL2, "fake-key-2");
  await settle();
  assert.equal((await phone.config()).baseUrl, URL1, "nothing changed by itself");
  assert.equal(await phone.key(), "fake-key-1");
  const proposal = await phone.proposal();
  assert.deepEqual([proposal?.connection.baseUrl, proposal?.now, proposal?.from, proposal?.withKey], [URL2, URL1, "Desk", true]);
  assert.ok(!JSON.stringify(proposal).includes("fake-key"), "the card has no key to show");
  await phone.on(() => connection.acceptConnection(proposal!));
  assert.equal((await phone.config()).baseUrl, URL2);
  assert.equal(await phone.key(), "fake-key-2");
  await settle();
  assert.equal(await phone.proposal(), null);
  assert.equal((await desk.config()).baseUrl, URL2);
});

test("a no is kept, and the desk keeps its own setup", async () => {
  await desk.setUp(URL1, "fake-key-1");
  await settle();
  await desk.setUp(URL2, "fake-key-2");
  await settle();
  const proposal = await phone.proposal();
  await phone.on(() => connection.declineConnection(proposal!));
  await settle();
  assert.equal(await phone.proposal(), null);
  phone.sync = new OwnSync(mesh.host(PHONE), "v");
  assert.equal(await phone.proposal(), null, "also after a restart");
  assert.equal((await phone.config()).baseUrl, URL1);
  assert.equal((await desk.config()).baseUrl, URL2);
});

test("two devices that were both set up before they met keep their own address until someone says yes", async () => {
  await desk.setUp(URL1, "fake-key-1");
  await phone.setUp(URL2, "fake-key-2");
  await settle();
  assert.equal((await desk.config()).baseUrl, URL1);
  assert.equal((await phone.config()).baseUrl, URL2);
  assert.equal(await desk.key(), "fake-key-1");
  assert.equal(await phone.key(), "fake-key-2");
  assert.equal([await desk.proposal(), await phone.proposal()].filter(Boolean).length, 1, "one of them is asked");
});

test("a new key for the same address replaces the old one, and a removed one goes everywhere", async () => {
  await desk.setUp(URL1, "fake-key-1");
  await settle();
  await phone.on(() => config.writeAiKey("fake-key-new"));
  await settle();
  assert.equal(await desk.key(), "fake-key-new");
  await desk.on(() => config.dropAiKey("provider"));
  await settle();
  assert.equal(await phone.key(), "");
  assert.equal((await phone.config()).baseUrl, URL1);
});

test("a device that lost its key, or keeps it for one tab, takes none away", async () => {
  await desk.setUp(URL1, "fake-key-1");
  await settle();
  desk.box.secrets.delete("provider-key");
  await desk.on(() => config.writeAiConfig({ model: "m2" }));
  await settle();
  assert.equal(await phone.key(), "fake-key-1");
  assert.equal((await phone.config()).model, "m2");
  // The device without a key never had one: it gets the one there is.
  const third = new Device(GUEST, mesh);
  await third.on(() => { config.writeAiConfig({ baseUrl: URL1, model: "m2" }); own.sayOwn(PHONE, true); });
  await phone.on(() => own.sayOwn(GUEST, true));
  await settle([phone, third]);
  assert.equal(await phone.key(), "fake-key-1");
  assert.equal(await third.key(), "fake-key-1");
});

test("half an address is told to nobody", async () => {
  await desk.setUp(URL1, "fake-key-1");
  await settle();
  await desk.on(async () => {
    config.editAi(true);
    config.holdAiKey();
    config.writeAiConfig({ baseUrl: "https://tw" });
    await desk.sync.round();
    assert.ok(![...mesh.held.get(DESK)!.values()].some((text) => text.includes("https://tw")));
    config.writeAiConfig({ baseUrl: URL2 });
    config.editAi(false);
    await desk.sync.round();
  });
  const said = JSON.parse(mesh.held.get(DESK)!.get("ai:main")!).v;
  assert.equal(said.baseUrl, URL2);
  assert.equal(said.key, "", "the key of the old address does not go along");
});

test("an agent's own provider goes along; forgetting it goes along, too", async () => {
  await desk.setUp(URL1, "fake-key-1");
  await desk.on(async () => { config.writeAgentLink("editor", { own: true, provider: "anthropic", baseUrl: "https://api.anthropic.com", model: "big" }); await config.writeAiKey("fake-agent-key", true, "agent:editor"); });
  await settle();
  assert.deepEqual(await phone.on(() => { const { own: mine, baseUrl, model, shareMode } = config.readAgentLink("editor"); return [mine, baseUrl, model, shareMode]; }), [true, "https://api.anthropic.com", "big", "each"]);
  assert.equal(await phone.key("agent:editor"), "fake-agent-key");
  await desk.on(() => config.forgetAgentLink("editor"));
  await settle();
  assert.equal(await phone.on(() => config.hasAgentLink("editor")), false);
  assert.equal(await phone.key("agent:editor"), "");
});

const searches = (device: Device) => device.on(async () => {
  await device.sync.round();
  const { searcher, searchUrl, searchMode } = config.readAiConfig();
  await config.loadAiKey("search");
  return { searcher, searchUrl, searchMode, key: config.readAiKey("search"), ask: connection.searchProposal() };
});
const setSearch = (device: Device, searcher: "basic" | "tavily" | "exa" | "searxng", key = "", searchUrl = "") => device.on(async () => {
  config.writeAiConfig({ searcher, searchUrl });
  if (key) await config.writeAiKey(key, true, "search");
});

test("another search service is asked about, and the one here stays with its key until the yes", async () => {
  await setSearch(desk, "tavily", "fake-tavily");
  await settle();
  assert.deepEqual((({ searcher, key, ask }) => [searcher, key, ask])(await searches(phone)), ["tavily", "fake-tavily", null], "nothing was set up here: no question");
  await phone.on(() => config.writeAiConfig({ searchMode: "never" }));
  await setSearch(desk, "exa", "fake-exa");
  await settle();
  const asked = await searches(phone);
  assert.deepEqual([asked.searcher, asked.searchMode, asked.key], ["tavily", "never", "fake-tavily"]);
  assert.deepEqual(asked.ask, { searcher: "exa", searchUrl: "", now: { searcher: "tavily", searchUrl: "" }, from: "Desk", withKey: true }, "and the key is not in what the views get");
  assert.equal((await searches(desk)).searcher, "exa", "what the phone still uses is no newer choice");
  await phone.on(async () => { await phone.sync.round(); await connection.acceptSearch(connection.searchProposal()!); });
  const after = await searches(phone);
  assert.deepEqual([after.searcher, after.searchMode, after.key, after.ask], ["exa", "ask", "fake-exa", null], "never asking was agreed to for the other service");
  await settle();
  assert.equal((await searches(desk)).key, "fake-exa");
});

test("a search service turned down here is not asked about again, and the next one is", async () => {
  await setSearch(desk, "tavily", "fake-tavily");
  await settle();
  await setSearch(desk, "exa", "fake-exa");
  await settle();
  await phone.on(async () => { await phone.sync.round(); connection.declineSearch(connection.searchProposal()!); });
  await desk.on(() => config.writeAiKey("fake-exa-2", true, "search"));
  await settle();
  const kept = await searches(phone);
  assert.deepEqual([kept.searcher, kept.key, kept.ask], ["tavily", "fake-tavily", null]);
  await setSearch(desk, "searxng", "", "http://localhost:8888");
  await settle();
  assert.equal((await searches(phone)).ask?.searchUrl, "http://localhost:8888");
  await phone.on(async () => { await phone.sync.round(); await connection.acceptSearch(connection.searchProposal()!); });
  assert.equal((await searches(phone)).key, "", "SearXNG never gets Tavily's key");
  assert.equal(await phone.on(() => config.searchElsewhere()), "Desk");
  assert.equal(await desk.on(() => config.searchElsewhere()), null);
});

test("two devices that searched with different services before they met both keep theirs", async () => {
  await setSearch(desk, "tavily", "fake-tavily");
  await setSearch(phone, "exa", "fake-exa");
  await settle();
  const [a, b] = [await searches(desk), await searches(phone)];
  assert.deepEqual([a.searcher, a.key, b.searcher, b.key], ["tavily", "fake-tavily", "exa", "fake-exa"]);
  assert.equal([a.ask, b.ask].filter(Boolean).length, 1, "one of the two is asked");
});

test("going back to the search without a key is a choice too: another service is asked about", async () => {
  await setSearch(desk, "tavily", "fake-tavily");
  await settle();
  await setSearch(phone, "basic");
  await settle();
  const back = await searches(desk);
  assert.deepEqual([back.searcher, back.key, back.ask?.searcher], ["tavily", "fake-tavily", "basic"], "and so it is on the other device");
  await setSearch(desk, "exa", "fake-exa");
  await settle();
  const here = await searches(phone);
  assert.deepEqual([here.searcher, here.ask?.searcher], ["basic", "exa"]);
});

test("a new key for the search service in use needs no question", async () => {
  await setSearch(desk, "tavily", "fake-tavily");
  await settle();
  await desk.on(() => config.writeAiKey("fake-tavily-2", true, "search"));
  await settle();
  const here = await searches(phone);
  assert.deepEqual([here.key, here.ask], ["fake-tavily-2", null]);
});

test("SearXNG without an address yet is told to nobody", async () => {
  await setSearch(desk, "tavily", "fake-tavily");
  await settle();
  await setSearch(desk, "searxng");
  await settle();
  const here = await searches(phone);
  assert.deepEqual([here.searcher, here.key, here.ask], ["tavily", "fake-tavily", null]);
  assert.ok(!mesh.held.get(DESK)!.get("ai:search")!.includes("searxng"));
  await setSearch(desk, "searxng", "", "https://search.example");
  await settle();
  assert.equal((await searches(phone)).ask?.searchUrl, "https://search.example");
  const { readAiRecord } = await import("../src/own-ai.ts");
  for (const searchUrl of ["", "search", "file:///etc"]) assert.equal(readAiRecord("ai:search", JSON.stringify({ v: { searcher: "searxng", searchUrl, key: "" }, at: 5, from: DESK })), null, searchUrl);
});

test("a chat that cannot be taken does not hold up what comes with it", async () => {
  await desk.setUp(URL1, "fake-key-1");
  await settle();
  const chat = (id: string) => JSON.stringify({ v: 1, chat: { id, title: id, updated: 1_800_000_000_001, address: URL1,
    entries: [{ kind: "user", id: "u-1-0-1", text: "hello" }], turns: [{ role: "user", at: 1_800_000_000_000, text: "hello" }] } });
  // One that is damaged on this device: nothing can be added to it.
  phone.box.values.set("pkm-ai-chats:v", JSON.stringify({ currentId: null, conversations: [{ ...JSON.parse(chat("bad")).chat, shared: 5 }] }));
  mesh.inbox.set(PHONE, [[DESK, [["chat:none", "null"], ["chat:bad", chat("bad")], ["chat:good", chat("good")]]]]);
  await phone.round();
  assert.deepEqual(await phone.on(() => chats.chatState("v").conversations.map((item) => item.id).sort()), ["bad", "good"]);
});

test("localhost of another device is named as such, and as nothing special where it was set up", async () => {
  await desk.setUp("http://localhost:11434/v1", "");
  await settle();
  assert.equal(await phone.on(() => config.localElsewhere(null)), "Desk");
  assert.equal(await desk.on(() => config.localElsewhere(null)), null);
  await phone.on(() => config.writeAiConfig({ baseUrl: "http://192.168.1.5:11434/v1" }));
  assert.equal(await phone.on(() => config.localElsewhere(null)), null);
});

test("a vault with a provider of its own does not become the setup of every vault elsewhere", async () => {
  await desk.on(async () => { await config.shareAi(false); config.writeAiConfig({ baseUrl: URL1, model: "m1" }); await config.writeAiKey("fake-key-1"); });
  await settle();
  assert.equal(await phone.key(), "fake-key-1");
  assert.equal(phone.box.values.has("pkm-ai"), false);
  assert.ok(phone.box.values.get("pkm-ai:v")?.includes(URL1));
});

test("chats written on both devices at once lose nothing, and a deletion goes along", async () => {
  const chat = (id: string, texts: string[]) => ({ id, title: id, updated: 1_800_000_000_000 + texts.length, address: URL1,
    entries: texts.map((text, index) => ({ kind: "user", id: `u-${(1_800_000_000_000 + index).toString(36)}-0-${text}`, text })), turns: texts.map((text, index) => ({ role: "user", at: 1_800_000_000_000 + index, text })) });
  const keep = (device: Device, ...list: unknown[]) => device.box.values.set("pkm-ai-chats:v", JSON.stringify({ conversations: list, currentId: null }));
  const read = (device: Device) => device.on(() => chats.chatState("v").conversations.map((item) => [item.id, item.entries.map((entry) => entry.kind === "user" && entry.text)]));
  keep(desk, chat("c1", ["hello", "desk"]), chat("c2", ["old"]));
  keep(phone, chat("c1", ["hello", "phone"]));
  await settle();
  const both = [["c1", ["hello", "desk", "phone"]], ["c2", ["old"]]];
  assert.deepEqual((await read(desk)).sort(), both);
  assert.deepEqual((await read(phone)).sort(), both);
  await phone.on(() => chats.deleteChat("c2"));
  await settle();
  assert.deepEqual((await read(desk)).map(([id]) => id), ["c1"]);
});

test("a mesh that started again is told everything once more", async () => {
  await desk.setUp(URL1, "fake-key-1");
  await settle();
  const before = mesh.held.get(DESK)!.size;
  mesh.held.set(DESK, new Map());
  await desk.round();
  assert.equal(mesh.held.get(DESK)!.size, before);
});

test("after a yes or a no the address the vault's file still holds is not asked about", async () => {
  await desk.setUp(URL1, "fake-key-1");
  await settle();
  const files = new Map<string, string>();
  const host = { aiFiles: { list: async () => [...files.keys()], read: async (paths: string[]) => paths.map((path) => files.has(path) ? { text: files.get(path)!, revision: "1" } : null),
    write: async (path: string, text: string) => { files.set(path, text); return "1"; }, trash: async (path: string) => void files.delete(path) } } as never;
  await phone.on(async () => { connection.setConnectionHost(host); await connection.refreshConnections(); await connection.publishConnection(null, true); });
  assert.equal(files.size, 1);
  for (const [url, answer] of [[URL2, connection.acceptConnection], ["https://three.example/v1", connection.declineConnection]] as const) {
    await desk.setUp(url, "fake-key-2");
    await settle();
    const proposal = await phone.proposal();
    assert.equal(proposal?.connection.baseUrl, url);
    await phone.on(() => answer(proposal!));
    await phone.on(() => connection.refreshConnections());
    assert.equal(await phone.proposal(), null, url);
  }
  connection.setConnectionHost(null);
});

test("a no said here stays, however far ahead another device's clock is", async () => {
  const says = (own: boolean, at: number) => JSON.stringify({ [GUEST]: [own, at] });
  const now = Date.now();
  await phone.on(() => {
    const map = mesh.map(PHONE);
    own.hearOwn(map, says(false, now));
    own.hearOwn(map, says(true, now + 1));
    assert.equal(own.isOwn(GUEST), true, "of what others say the later one counts");
    own.sayOwn(GUEST, false);
    own.hearOwn(map, says(true, now + 9e9));
    assert.equal(own.isOwn(GUEST), false);
    own.sayOwn(GUEST, true);
    assert.equal(own.isOwn(GUEST), true, "it is changed where it was said");
    own.hearOwn(map, says(false, now + 9e9));
    assert.equal(own.isOwn(GUEST), false);
    own.sayOwn(GUEST, false);
    assert.equal(JSON.parse(own.ownText(map))[GUEST].length, 2, "where it was said is this device's matter");
  });
});
