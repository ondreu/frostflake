import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { DeviceMap } from "../src/devices.ts";

// Several devices in one process: each has its own storage, and `on` makes one of them the one that runs.
let box = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (key: string) => box.get(key) ?? null, setItem: (key: string, value: string) => void box.set(key, value), removeItem: (key: string) => void box.delete(key),
} });
const store = await import("../src/settings-store.ts");
const { OwnSettings } = await import("../src/own-settings.ts");
type Settings = import("../src/settings-store.ts").Settings;

const DESK = "00000000000000aa", PHONE = "00000000000000bb", TABLET = "00000000000000cc";
let clock = 0;
const realNow = Date.now;
beforeEach(() => { clock = 1_800_000_000_000; Date.now = () => clock; });
afterEach(() => { Date.now = realNow; });

/** Who is in the group, and the members that came in through each. */
class Group {
  members: string[];
  readonly over: Record<string, string[]>;
  readonly names: Record<string, string>;
  constructor(members: string[], over: Record<string, string[]>, names: Record<string, string> = {}) { this.members = members; this.over = over; this.names = names; }
  private name = (one: string) => this.names[one] ?? one;
  /** As `pkm_mesh::map` tells it: a device's own `added` is empty, and that of the others has neither this device nor what came in through it. */
  map(me: string): DeviceMap {
    const through = (one: string) => this.over[one] ?? [];
    const letIn = (one: string) => Object.keys(this.over).filter((by) => through(by).includes(one)).sort((a, b) => through(a).length - through(b).length)[0];
    return { as_of: 1, state: "running", this_removed: !this.members.includes(me), removal_unsaved: false, guests: [], links: [], last_round_at: 1, next_round_at: 2, writes: 0,
      devices: [...new Set([me, ...this.members])].map((fingerprint) => ({ name: this.name(fingerprint), fingerprint, status: fingerprint === me ? "this" : "member",
        added_by: letIn(fingerprint) ? this.name(letIn(fingerprint)) : null,
        added: fingerprint === me ? [] : through(fingerprint).filter((one) => one !== me && this.members.includes(one) && !through(me).includes(one)),
        last_session_at: 1, sessions: 1, via: "lan", active: true })) };
  }
}

class Device {
  box = new Map<string, string>();
  private sets = new Map<string, InstanceType<typeof OwnSettings>>();
  private inbox = new Map<string, [string, [string, string][]][]>();
  says = new Map<string, string>();
  readonly name: string;
  constructor(name: string) { this.name = name; }
  on<T>(run: () => T, vault = "v"): T { box = this.box; store.setSettingsVault(vault); return run(); }
  change(change: Parameters<typeof store.changeSettings>[0], vault = "v") { clock += 1000; this.on(() => store.changeSettings(change), vault); }
  now(vault = "v"): Settings & { lineMode: string } { return this.on(() => ({ ...store.readSettings(), lineMode: store.readLineMode() }), vault); }
  round(group: Group, vault = "v") {
    this.on(() => {
      const set = this.sets.get(vault) ?? new OwnSettings(vault);
      this.sets.set(vault, set);
      const own = group.members.includes(this.name) ? group.members.filter((one) => one !== this.name) : [];
      this.says = set.round(group.map(this.name), own, this.inbox.get(vault) ?? []);
      this.inbox.delete(vault);
    }, vault);
    return this.says;
  }
  hear(from: string, texts: Map<string, string>, vault = "v") { this.inbox.set(vault, [...this.inbox.get(vault) ?? [], [from, [...texts]]]); }
  restart() { this.sets.clear(); }
}
/** Until neither has anything new to say. */
function meet(group: Group, a: Device, b: Device, vault = "v") {
  for (let turn = 0; turn < 3; turn++) {
    const [one, other] = [a.round(group, vault), b.round(group, vault)];
    a.hear(b.name, other, vault);
    b.hear(a.name, one, vault);
  }
  a.round(group, vault); b.round(group, vault);
}
let desk: Device, phone: Device, tablet: Device, two: Group;
beforeEach(() => { desk = new Device(DESK); phone = new Device(PHONE); tablet = new Device(TABLET); two = new Group([DESK, PHONE], { [DESK]: [PHONE] }); });

test("a new device takes over what is there, and its defaults change nothing", () => {
  desk.change({ mode: "dark", noteFont: "serif", tasksView: "board", canvasWheel: "zoom", loadRemote: false });
  desk.change({ attachmentFolder: "Files", dailyFolder: "Journal", lineMode: "full" });
  const before = desk.now();
  phone.on(() => store.saveSettings({}));
  meet(two, phone, desk);
  assert.deepEqual(phone.now(), before);
  assert.deepEqual(desk.now(), before);
});

test("a new phone that makes the group never puts its defaults over the settings of the device that joins", () => {
  desk.change({ mode: "dark", noteFont: "serif", bodySize: 18, attachmentFolder: "Files", lineMode: "full" });
  const before = desk.now();
  phone.on(() => store.saveSettings({}));
  meet(new Group([PHONE, DESK], { [PHONE]: [DESK] }), phone, desk);
  assert.deepEqual(desk.now(), before);
  assert.deepEqual(phone.now(), before);
});

test("nor when a few things were already chosen on it", () => {
  desk.change({ mode: "dark", noteFont: "serif", bodySize: 18, attachmentFolder: "Files" });
  const before = desk.now();
  phone.change({ accent: "teal", noteFont: "mono", dailyFolder: "Journal" });
  meet(new Group([PHONE, DESK], { [PHONE]: [DESK] }), phone, desk);
  for (const device of [desk, phone]) assert.deepEqual(device.now(), { ...before, accent: "teal", noteFont: "mono", dailyFolder: "Journal" });
});

test("nor does the one of two waiting devices that has none", () => {
  const all = new Group([DESK, PHONE, TABLET], { [DESK]: [PHONE, TABLET], [PHONE]: [TABLET] });
  tablet.change({ mode: "dark", dailyFolder: "Journal" });
  meet(all, tablet, phone);
  clock += 61_000;
  meet(all, tablet, phone);
  for (const device of [tablet, phone]) assert.deepEqual([device.now().mode, device.now().dailyFolder], ["dark", "Journal"]);
});

test("a value nested without end is left out", () => {
  meet(two, desk, phone);
  const deep = "[".repeat(20_000) + "]".repeat(20_000);
  phone.hear(DESK, new Map([["settings", `{"recs":{"snowDepth":[${deep},5],"mode":["dark",${clock + 5}]}}`]]));
  phone.round(two);
  assert.equal(phone.now().mode, "dark");
  assert.ok(!phone.says.get("settings")!.includes("snowDepth"));
});

test("what a new device had chosen before gives way, also to a default", () => {
  desk.change({ noteFont: "serif", bodySize: 16, density: "comfortable" });
  phone.change({ noteFont: "mono", mode: "dark" });
  meet(two, phone, desk);
  for (const device of [desk, phone]) assert.deepEqual([device.now().noteFont, device.now().mode], ["serif", "system"]);
});

test("choices from before they were noted are taken over as well", () => {
  desk.box.set("pkm-settings", JSON.stringify({ density: "comfortable", attachmentFolder: "Old files" }));
  meet(two, desk, phone);
  assert.deepEqual([phone.now().density, phone.now().attachmentFolder], ["comfortable", "Old files"]);
});

test("a new device says nothing of its settings until it has heard the others", () => {
  desk.change({ noteFont: "serif", density: "comfortable", canvasWheel: "zoom" });
  phone.change({ mode: "dark" });
  const said = [...phone.round(two).values()].join();
  assert.match(said, /"waits"/);
  assert.doesNotMatch(said, /"mode"/);
  assert.equal(phone.now().mode, "dark", "and keeps its look meanwhile");
  phone.change({ bodySize: 18 });
  meet(two, phone, desk);
  assert.deepEqual([desk.now().bodySize, phone.now().bodySize, phone.now().mode], [18, 18, "system"], "what was changed after joining is a change like any other");
});

test("a later change on either device follows, a default included", () => {
  meet(two, desk, phone);
  phone.change({ accent: "teal" });
  meet(two, desk, phone);
  assert.equal(desk.now().accent, "teal");
  desk.change({ accent: "frost" });
  meet(two, desk, phone);
  assert.equal(phone.now().accent, "frost");
  const said = [...desk.says.values()].join();
  meet(two, desk, phone);
  assert.equal([...desk.says.values()].join(), said, "and then there is nothing more to say");
  assert.equal([...phone.says.values()].join(), said, "both hold the same");
});

test("after both were offline the newest change of each setting wins", () => {
  meet(two, desk, phone);
  desk.change({ mode: "dark", bodySize: 16 });
  phone.change({ bodySize: 18 });
  desk.change({ density: "comfortable" });
  phone.change({ dailyFolder: "Days" });
  desk.change({ dailyFolder: "Journal" });
  phone.restart();
  meet(two, desk, phone);
  for (const device of [desk, phone]) {
    const { mode, bodySize, density, dailyFolder } = device.now();
    assert.deepEqual([mode, bodySize, density, dailyFolder], ["dark", 18, "comfortable", "Journal"]);
  }
});

test("a change counts after one from a clock that is ahead, and two at once end the same everywhere", () => {
  meet(two, desk, phone);
  clock += 86_400_000;
  phone.change({ mode: "dark" });
  meet(two, desk, phone);
  clock -= 86_400_000;
  desk.change({ mode: "light" });
  meet(two, desk, phone);
  assert.equal(phone.now().mode, "light");
  desk.on(() => store.changeSettings({ noteFont: "serif" }));
  phone.on(() => store.changeSettings({ noteFont: "mono" }));
  meet(two, desk, phone);
  assert.equal(desk.now().noteFont, phone.now().noteFont);
});

test("a removed device gets and gives nothing, and keeps what it has", () => {
  desk.change({ mode: "dark", density: "comfortable", canvasWheel: "zoom" });
  meet(two, desk, phone);
  two.members = [DESK];
  desk.change({ mode: "light" });
  phone.change({ noteFont: "mono" });
  assert.equal(desk.round(two).size, 0);
  assert.equal(phone.round(two).size, 0);
  assert.deepEqual([phone.now().mode, desk.now().noteFont], ["dark", "sans"]);
  assert.equal(phone.on(store.hasOwnDevices), false, "Settings no longer say that they are shared");
  // Let in again, it is a new device.
  two.members = [DESK, PHONE];
  meet(two, phone, desk);
  for (const device of [desk, phone]) assert.deepEqual([device.now().mode, device.now().noteFont], ["light", "sans"]);
});

test("a start in which the members are not known yet changes nothing", () => {
  meet(two, desk, phone);
  phone.change({ mode: "dark" });
  phone.on(() => new OwnSettings("v").round({ ...two.map(PHONE), state: "starting" }, [], []));
  meet(two, desk, phone);
  assert.equal(desk.now().mode, "dark");
});

test("folders stay within their notebook, and the rest goes through any", () => {
  desk.box.set("pkm-settings", JSON.stringify({}));
  meet(two, desk, phone, "garden");
  desk.change({ attachmentFolder: "Pictures", excalidrawFolder: "Sketches", mode: "dark" }, "garden");
  assert.ok(![...desk.round(two, "garden")].some(([name, text]) => name === "settings" && text.includes("Pictures")));
  meet(two, desk, phone, "garden");
  assert.deepEqual([phone.now("garden").attachmentFolder, phone.now("garden").mode], ["Pictures", "dark"]);
  for (const device of [desk, phone]) assert.deepEqual([device.now("work").attachmentFolder, device.now("work").excalidrawFolder, device.now("work").mode], ["", "Excalidraw", "dark"]);
  const other = new Group([PHONE, TABLET], { [PHONE]: [TABLET] });
  meet(other, phone, tablet, "work");
  assert.equal(tablet.now("work").mode, "dark");
  assert.ok(![...tablet.box.values()].some((text) => text.includes("Pictures") || text.includes("Sketches")));
});

test("what stays on each device is never sent", () => {
  desk.change({ uiSize: 17, reduceMotion: true, mode: "dark" });
  meet(two, desk, phone);
  assert.deepEqual([phone.now().uiSize, phone.now().reduceMotion, phone.now().mode], [13, false, "dark"]);
  // Also when a device sends it.
  phone.hear(DESK, new Map([["settings", JSON.stringify({ recs: { uiSize: [17, clock + 5], reduceMotion: [true, clock + 5] } })]]));
  phone.round(two);
  assert.deepEqual([phone.now().uiSize, phone.now().reduceMotion], [13, false]);
});

test("the start page goes to phone and window, and nobody's default does", () => {
  meet(two, desk, phone);
  assert.deepEqual([desk.now().home, phone.on(() => store.readPhoneHome())], ["hearth", "quick"], "each its own default");
  desk.change({ home: "quick" });
  meet(two, desk, phone);
  phone.on(() => { clock += 1000; store.writePhoneHome("hearth"); });
  meet(two, desk, phone);
  assert.equal(desk.now().home, "hearth");
  desk.change({ home: "quick" });
  meet(two, desk, phone);
  assert.equal(phone.on(() => store.readPhoneHome()), "quick");
});

test("a setting and a value this version does not know are kept and passed on", () => {
  meet(two, desk, phone);
  desk.change({ mode: "dark" });
  desk.round(two);
  const news = { recs: { mode: ["sepia", clock + 50], snowDepth: [{ cm: 12 }, clock], constructor: [1, clock], accent: ["red;}", clock + 50] } };
  desk.hear(PHONE, new Map([["settings", JSON.stringify(news)]]));
  desk.round(two);
  assert.deepEqual([desk.now().mode, desk.now().accent], ["dark", "frost"], "what it cannot use changes nothing here");
  assert.ok(!("snowDepth" in desk.now()));
  desk.restart();
  const passed = new Group([DESK, TABLET], { [DESK]: [TABLET] });
  meet(passed, desk, tablet);
  const { recs } = JSON.parse(tablet.says.get("settings")!);
  assert.deepEqual([recs.snowDepth, recs.mode], [[{ cm: 12 }, clock], ["sepia", clock + 50]]);
  desk.change({ mode: "light" });
  meet(passed, desk, tablet);
  assert.equal(tablet.now().mode, "light", "and a later choice replaces it");
});

test("damaged records are left out and the others count", () => {
  meet(two, desk, phone);
  for (const text of ["", "null", "[]", "{", '{"recs":[]}', '{"waits":1}', JSON.stringify({ recs: { mode: ["dark", "soon"], density: ["comfortable", clock + 5], bodySize: [400, clock + 5], "a b": [1, 1], attachmentFolder: ["X", clock + 5] } })]) phone.hear(DESK, new Map([["settings", text]]));
  phone.round(two);
  assert.deepEqual([phone.now().mode, phone.now().density, phone.now().bodySize, phone.now().attachmentFolder], ["system", "comfortable", 15, ""], "a folder counts only in its notebook's record");
});

test("a device with its own settings sends and takes nothing, passes the others' on, and can go back", () => {
  meet(two, desk, phone);
  phone.on(() => store.setOwnSettingsHere(true));
  phone.change({ mode: "dark" });
  desk.change({ noteFont: "serif", dailyFolder: "Days" });
  meet(two, desk, phone);
  assert.deepEqual([desk.now().mode, phone.now().mode, phone.now().noteFont, phone.now().dailyFolder], ["system", "dark", "sans", "Daily"]);
  meet(new Group([PHONE, TABLET], { [PHONE]: [TABLET] }), phone, tablet);
  assert.deepEqual([tablet.now().noteFont, tablet.now().mode], ["serif", "system"]);
  phone.on(() => store.setOwnSettingsHere(false));
  meet(two, desk, phone);
  assert.deepEqual([phone.now().mode, phone.now().noteFont, phone.now().dailyFolder], ["system", "serif", "Days"]);
});

test("with the first device away for good, the one of the others that came earlier starts", () => {
  const all = new Group([DESK, PHONE, TABLET], { [DESK]: [PHONE, TABLET], [PHONE]: [TABLET] });
  phone.change({ mode: "dark" });
  meet(all, tablet, phone);
  assert.equal(tablet.now().mode, "system", "at first both wait for it");
  clock += 61_000;
  meet(all, tablet, phone);
  assert.equal(tablet.now().mode, "dark");
});

test("devices of one name are told apart, and the first of them is still the one that starts", () => {
  desk.change({ noteFont: "serif" });
  phone.change({ noteFont: "mono", density: "comfortable", canvasWheel: "zoom" });
  const names = { [DESK]: "Laptop", [PHONE]: "Laptop", [TABLET]: "Laptop" };
  // The first is not the one with the lowest fingerprint.
  meet(new Group([DESK, PHONE], { [PHONE]: [DESK] }, names), phone, desk);
  assert.deepEqual([desk.now().noteFont, phone.now().noteFont], ["mono", "mono"]);
  const all = new Group([DESK, PHONE, TABLET], { [PHONE]: [DESK, TABLET], [DESK]: [TABLET] }, names);
  tablet.change({ noteFont: "sans", mode: "dark" });
  meet(all, tablet, desk);
  assert.deepEqual([tablet.now().noteFont, tablet.now().mode], ["mono", "system"]);
});
