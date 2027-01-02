#!/usr/bin/env node
// Settings → Sync in every state, on desktop and phone: the shared parts drawn
// with made-up statuses, devices and codes (no server and no vault). Checks
// what each state says first, that nothing scrolls sideways, and that every
// button on a phone is large enough to tap.
//   node scripts/web_sync_page_probe.mjs [--browser chromium|firefox|webkit] [--shots DIR] [--swap-themes]
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = join(root, "apps/web");
const require = createRequire(join(webRoot, "package.json"));
const playwright = require("playwright");
const { createServer } = require("vite");
const option = (name) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
const shots = option("--shots");
// Desktop is light and the phone dark; the other way round on request.
const swapped = process.argv.includes("--swap-themes");
if (shots) mkdirSync(shots, { recursive: true });

const ui = join(root, "packages/ui/src");
const entry = `
import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
import "${ui}/tokens.css"; import "${ui}/ui.css"; import "${ui}/workspace.css";
import { SettingsProvider, SettingsWorkspace, SetCard, useSettings } from "${ui}/settings.tsx";
import { meshOr, PauseSync, SwitchSync, SyncSetup, ServerDevices, ServerAddDevice, useSetupState } from "${ui}/sync-setup.tsx";
import { AddDevice } from "${ui}/pairing.tsx";
import { SyncStatusCard, SyncWays } from "${ui}/sync-page.tsx";
import { SyncRules } from "${ui}/sync-rules.tsx";
import { OutsideNetwork } from "${ui}/outside-network.tsx";
import { OwnServer } from "${ui}/own-server.tsx";
import { BackgroundSync } from "${ui}/background-sync.tsx";
import { DeviceMapView } from "${ui}/device-map.tsx";
import { offGlance, serverGlance, meshGlance } from "${ui}/sync-view.ts";
import { readyToLeave } from "${ui}/leave-safely.ts";
window.readyToLeave = () => readyToLeave();
const query = new URLSearchParams(location.search), state = query.get("state"), phone = query.has("phone");
const words = Array.from({ length: 24 }, (_, at) => "sample" + (at + 1));
const pair = query.get("pair");
const pairing = pair === "waiting" ? { state: "waiting", code: "123456", join_url: "https://sync.example.com/v1/pairing/made-up", addresses: ["192.0.2.4:5000"], expires_at: Math.floor(Date.now() / 1000) + 280 }
  : pair === "approve" ? { state: "approve", name: "Phone", fingerprint: "0000111122223333" } : null;
// A made-up code: no device waits for it.
const squares = BigInt("0x1fc4b717f82e51b20dd4342976e932c6bb75dfd85d82ad20a0ff55555fc02d8c001a6349576a15f4d724f8c79fbeb7f6915dd669cb3ce91608c643eb04f893142fcb864d2237e01caf8b95bbe5150046b634c98fcd71a178d3206def103eb81d304a4e164ddeff800bbc48aff574bd6209bd9e3974f89dffbaa6053c5d1460e160bd6758bfd7e3db8").toString(2).padStart(33 * 33, "0");
const number = "0000111122223333", show = query.get("show"), home = "192.0.2.7", own = "relay.example.com", publicHost = "relay.frostflake.dev";
const showing = {
  waiting: { state: "waiting", code: "ABC-DEF-GHJ", qr: { size: 33, squares }, expires_at: Math.floor(Date.now() / 1000) + 590, wrong: 0, left: false, relays: [{ host: publicHost, state: "connected" }] },
  wrong: { state: "waiting", code: "ABC-DEF-GHJ", qr: { size: 33, squares }, expires_at: Math.floor(Date.now() / 1000) + 40, wrong: 2, left: true, relays: [{ host: own, state: "unreachable" }] },
  approve: { state: "approve", name: "Phone", fingerprint: number, way: "relay", relay_added: publicHost, confirmed: false, guest: false },
  confirmed: { state: "approve", name: "Phone", fingerprint: number, way: "network", relay_added: null, confirmed: true, guest: false },
  "guest-ask": { state: "approve", name: "Chrome on Windows", fingerprint: number, way: "relay", relay_added: null, confirmed: false, guest: true },
  "guest-added": { state: "added", name: "Chrome on Windows", relay_added: null, guest: true },
  syncing: { state: "syncing", name: "Phone" }, added: { state: "added", name: "Phone", relay_added: null, guest: false },
  preparing: { state: "preparing", relays: [{ host: publicHost, state: "unreachable" }] },
  looking: { state: "searching", seconds: 21 }, "not-found": { state: "not_found", network: "silent", vpn: false, relay: null, kept_off: "off" },
  "host-expired": { state: "failed", problem: "expired" }, guessed: { state: "failed", problem: "too_many_wrong" },
}[show] ?? null;
const lost = (more) => ({ state: "failed", problem: "not_found", network: "silent", vpn: false, relay: null, ...more });
const joinStatus = {
  shown: { state: "waiting", code: "ABC-DEF-GHJ", qr: { size: 33, squares }, expires_at: Math.floor(Date.now() / 1000) + 590, wrong: 0, relays: [{ host: publicHost, state: "connected" }] },
  searching: { state: "searching", seconds: 21 },
  confirm: { state: "confirm", device: "Desk", notebook: "Garden", fingerprint: number, from: "0000111122223333", way: "network", confirmed: false, folder: "/home/me/Documents/Frostflake/Garden" },
  // From an app that does not tell yet which device it is: that comes after joining.
  "confirm-earlier": { state: "confirm", device: "Desk", notebook: "Garden", fingerprint: number, from: null, way: "network", confirmed: false, folder: "/home/me/Documents/Frostflake/Garden" },
  "joined-earlier": { state: "joined", location: "/garden", synced: true, relay: null, unasked: { name: "Desk", fingerprint: "0000111122224444" } },
  copying: { state: "copying" }, joined: { state: "joined", location: null, synced: false, relay: publicHost },
  lost: lost({}), "lost-vpn": lost({ vpn: true, relay: { host: own, state: "unreachable" } }),
  "lost-permission": lost({ network: "blocked", relay: { host: publicHost, state: "connected" } }),
  expired: { state: "failed", problem: "expired" }, "wrong-code": { state: "failed", problem: "wrong_code" }, declined: { state: "failed", problem: "declined" },
}[show] ?? null;
const joining = { deviceName: async () => "Laptop", start: async (code) => { if (code === "ABC-DEF-GHK") throw new Error("That code has a typing mistake. Compare it with the other screen."); window.joined = code; },
  show: async (name) => { window.shownAs = name; }, status: async () => joinStatus, answer: async () => {}, cancel: async () => {}, open: async (location) => { window.openedAt = location; }, pickPlace: phone ? undefined : async () => true,
  // What the camera gave is kept for the check, and a code is "seen" on request.
  readCode: phone ? async (width, grey) => { window.picture = { width, height: grey.length / width, shades: new Set(grey).size };
    return window.see ?? { seen: "nothing" }; } : undefined };
const host = {
  state: async () => ({ mode: "off", can_set_up: true, reason: null, suggested_name: "Laptop", problem: null }),
  discardKit: async () => {}, serverNeedsKit: async () => true, serverNewKit: async () => ({ words, challenge: [3, 9, 20] }),
  newKit: async () => ({ words, challenge: [3, 9, 20] }), addDevice: async () => showing, findDevice: async () => {}, useSharedRelay: async () => { window.sharedRelay = true; }, answerPairing: async (...answer) => { window.answered = answer; },
  pairing: async () => window.takenBack ? null : showing, serverPairing: async () => pairing, serverAddDevice: async () => pairing, serverCancelPairing: async () => {}, cancelPairing: async () => { if (!window.cancelTakes) return; await new Promise((done) => setTimeout(done, window.cancelTakes)); window.takenBack = true; },
  serverDevices: async () => [{ device: "1", name: "Laptop", revoked: false }, { device: "2", name: "Phone", revoked: false }, { device: "3", name: "Old tablet", revoked: true }],
};
const kept = window.kept = {};
const notes = { listPaths: async () => [], readText: async (path) => { if (path in kept) return kept[path]; throw new Error("none"); }, writeConfig: async (path, text) => { kept[path] = text; } };
const base = { state: "idle", pending: false, last_success_seconds_ago: 120, last_error: null, retry_in_seconds: null, rewound: false };
const now = 1000000, key = (c) => c.repeat(16);
const map = { as_of: now, state: "running", this_removed: false, removal_unsaved: false, last_round_at: now, next_round_at: null, writes: 0, devices: [
  { name: "Desktop", fingerprint: key("a"), status: "this", added_by: null, added: [], last_session_at: null, sessions: 0, via: null, active: false },
  { name: "Laptop", fingerprint: key("b"), status: "member", added_by: "Desktop", added: [key("c")], last_session_at: now - 40, sessions: 4, via: "lan", active: true },
  { name: "Phone", fingerprint: key("c"), status: "member", added_by: "Laptop", added: [], last_session_at: null, sessions: 0, via: null, active: false },
  { name: "Old tablet", fingerprint: key("d"), status: "removed", added_by: null, added: [], last_session_at: now - 900000, sessions: 9, via: "lan", active: false }],
  links: [],
  guests: query.has("guests") ? [
    { name: "Chrome on Windows", fingerprint: key("e"), issued: now - 60, expires: now + 7 * 3600, read_only: true, here: true },
    { name: "Firefox on a computer with a rather long name in the library", fingerprint: key("f"), issued: now - 60, expires: now + 59 * 60, read_only: false, here: false }] : [] };
let relay = query.has("relay") ? { host: "relay.example.com", state: query.get("relay") } : null;
const relayHost = { relay: async () => relay, setRelay: async (link) => {
  if (link === "public") { relay = { host: "relay.frostflake.dev", state: "connected" }; return; }
  if (link === "bad") throw new Error("The relay answered but did not accept the link.");
  relay = link === null ? { host: null, state: "off" } : { host: "relay.example.com", state: "connected" };
} };
const box = query.get("box");
let mailbox = box ? { address: "sync.example.com", state: box, last: Math.floor(Date.now() / 1000) - 130, went_back: false, trouble: false, other_version: false, ...JSON.parse(query.get("more") ?? "{}") } : null;
const mailboxHost = { mailbox: async () => mailbox, leaveMailbox: async () => { mailbox = null; }, setMailbox: async (address, code) => {
  if (code === "bad") throw new Error("This code is not right, was used already, or is more than an hour old. Print a new one on the server.");
  mailbox = { address: "sync.example.com", state: "connecting", last: null, went_back: false, trouble: false, other_version: false };
} };
// The Android app's part (docs/background-sync.md): what it keeps, whether Android shows notifications, and a save that fails.
let closed = { on: false, wifiOnly: false, chargingOnly: false, paused: false, ...JSON.parse(query.get("closed") ?? "{}") };
window.whileClosed = () => closed;
window.pauseInNotification = () => { closed = { ...closed, paused: true }; document.dispatchEvent(new Event("visibilitychange")); };
const closedHost = { load: async () => closed, noticed: async (ask) => { if (ask) window.asked = true; return !query.has("unnoticed"); },
  save: async (next) => { if (query.has("fail")) throw new Error("The choice could not be saved."); closed = next; } };
const devices = h(SetCard, { title: "Devices" }, h(ServerDevices, { host, thisDevice: "Laptop" }), h(ServerAddDevice, { host }));
const rules = h(SyncRules, { host: notes });
const between = h(SyncRules, { host: notes, between: true });
// The page of one choice is open at first, as after a click on it; \`top\` stays on the choices.
const start = (way) => query.has("top") ? null : way;
const server = (change, extra = {}) => h(SyncWays, { now: "server", start: start("server"), mesh: { why: "This vault syncs through your server." },
  status: h(SyncStatusCard, { glance: serverGlance({ ...base, ...change }, "sync.example.com"), ...extra }), server: { page: [devices, rules] } });
const meshed = (change, ...page) => h(SyncWays, { now: "mesh", start: start("mesh"), status: h(SyncStatusCard, { glance: meshGlance({ ...map, ...change }) }), server: { page: null }, mesh: { page: [...page, between] } });
function Off({ host }) {
  const setup = useSetupState(host);
  const page = (way) => [h(SyncSetup, { key: way, host, way, setup, onStarted() {} }), rules];
  return h(SyncWays, { ready: !!setup.state || !!setup.failed, now: null, status: (setup.state || setup.failed) && h(SyncStatusCard, { glance: offGlance() }), mesh: meshOr(host, page("mesh")), server: { page: page("server") } });
}
/** A vault that syncs one way, with the other one a press away. */
function Switch({ setUp, start }) {
  const [now, setNow] = useState("server");
  const both = { ...host, use: async (way) => { if (query.has("fail")) throw new Error("Sync could not start."); window.used = way; setNow(way); } };
  const other = (way) => h(SwitchSync, { host: both, way, now, setUp: setUp || way === "server", onChanged() {} });
  const page = (way) => now === way ? [rules, h(PauseSync, { key: "pause", host: both, onChanged() {} })] : other(way);
  return h(SyncWays, { now, start, status: h(SyncStatusCard, { glance: now === "server" ? serverGlance(base, "sync.example.com") : now ? meshGlance(map) : offGlance() }), mesh: { page: page("mesh") }, server: { page: page("server") } });
}
const states = {
  "switch": () => h(Switch, { setUp: true, start: start("mesh") }),
  "switch-new": () => h(Switch, { setUp: false, start: start("mesh") }),
  "off-web": () => h(Off, { host }),
  "off-desktop": () => h(Off, { host: desktop }),
  "off-late": () => h(Off, { host: late }),
  "server-ok": () => server({}),
  "server-offline": () => server({ state: "retrying", retry_in_seconds: 30, last_error: "The server refused the connection." },
    { tooLarge: ["Attachments/A very long video name from the summer.mp4"], restore: { old_sequence: 42, new_sequence: 7 } }),
  mesh: () => meshed({}, h(SetCard, { title: "Devices" }, h(DeviceMapView, { map, onRemove: async (list) => { if (query.has("fail")) throw new Error("Try again."); window.removed = list; }, onEndGuest: async (guest) => { if (query.has("fail")) throw new Error("Try again."); window.ended = guest; } }), h(AddDevice, { host }))),
  outside: () => h(SetCard, { title: "Outside your home network" }, h(OutsideNetwork, { host: relayHost, refresh: 0 })),
  "own-server": () => h(SetCard, { title: "Your own server" }, h(OwnServer, { host: mailboxHost, refresh: 0 })),
  closed: () => meshed({}, h(BackgroundSync, { host: closedHost })),
  "mesh-unsaved": () => meshed({ removal_unsaved: true }, h(SetCard, { title: "Devices" }, h(DeviceMapView, { map: { ...map, removal_unsaved: true }, onRemove: async () => {} }))),
  "mesh-removed": () => meshed({ this_removed: true }, h(SetCard, { title: "Devices" }, h(DeviceMapView, { map: { ...map, this_removed: true }, onRemove: async () => {} }))),
};
const desktop = { ...host, joining };
// Its state comes when the test says so.
const late = { ...desktop, state: () => new Promise((done) => { window.answer = () => done(desktop.state()); }) };
const sections = [{ id: "sync", name: "Sync", icon: "sync", render: () => h("div", { className: "sync-settings-view" }, states[state]()) }];
function Open() { const { open } = useSettings(); return h("button", { onClick: () => open("sync") }, "open"); }
document.documentElement.dataset.theme = query.get("theme") ?? "light";
localStorage.setItem("pkm-settings", JSON.stringify({ mode: query.get("theme") ?? "light" }));
createRoot(document.getElementById("root")).render(h(SettingsProvider, { sections, workspace: !phone },
  phone ? h(Open) : h("div", { style: { height: "100vh", display: "flex" } }, h(SettingsWorkspace, { initial: "sync", extra: sections }))));
`;
const page = { name: "sync-page-probe", resolveId: (id) => id === "/sync-probe.tsx" ? join(webRoot, "sync-probe.tsx") : null,
  load: (id) => id === join(webRoot, "sync-probe.tsx") ? entry : null,
  configureServer(server) { server.middlewares.use("/sync-probe.html", async (request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(await server.transformIndexHtml("/sync-probe.html", '<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script type="module" src="/sync-probe.tsx"></script>'));
  }); } };
const server = await createServer({ root: webRoot, configFile: join(webRoot, "vite.config.ts"), plugins: [page],
  server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const chromium = (option("--browser") ?? "chromium") === "chromium";
// Chromium says that it has a camera, and refuses it when asked; without one nothing offers to scan.
const browser = await playwright[option("--browser") ?? "chromium"].launch((option("--browser") ?? "chromium") === "chromium" ? { args: ["--use-fake-device-for-media-stream"] } : {});
let checked = 0;
try {
  for (const [shell, viewport, theme] of [["desktop", { width: 1160, height: 900 }, swapped ? "dark" : "light"], ["phone", { width: 390, height: 844 }, swapped ? "light" : "dark"]]) {
    const phone = shell === "phone";
    const context = await browser.newContext({ viewport, deviceScaleFactor: 2 });
    const visit = async (state, more = "", where = context) => {
      const tab = await where.newPage();
      tab.errors = [];
      tab.on("pageerror", (error) => tab.errors.push(error.message));
      await tab.goto(`${origin}/sync-probe.html?state=${state}&theme=${theme}${phone ? "&phone" : ""}${more}`);
      if (phone) await tab.getByRole("button", { name: "open" }).click();
      await tab.locator(".sync-settings-view > *").first().waitFor();
      return tab;
    };
    const look = async (tab, name) => {
      await tab.waitForTimeout(150);
      const report = await tab.evaluate(() => {
        const body = document.querySelector(".set-scroll");
        const small = [...body.querySelectorAll("button, summary")].filter((one) => one.checkVisibility() && !one.closest(".sync-options, .set-control"))
          .filter((one) => one.getBoundingClientRect().height < 43.5).map((one) => one.textContent);
        const bare = [...document.querySelector(".sync-settings-view").children].map((one) => one.querySelector(".set-card-body") ?? one)
          .filter((one) => one && !one.matches(".set-ways, .set-way-head") && getComputedStyle(one).borderTopWidth !== "1px").map((one) => one.getAttribute("aria-label") ?? one.className);
        return { bare, wide: body.scrollWidth - body.clientWidth, small };
      });
      assert.ok(report.wide <= 0, `${shell} ${name}: scrolls sideways by ${report.wide}px`);
      assert.deepEqual(report.bare, [], `${shell} ${name}: drawn without a card`);
      if (phone) assert.deepEqual(report.small, [], `${name}: targets too small to tap`);
      assert.deepEqual(tab.errors, [], `${shell} ${name}: page errors`);
      if (shots) await tab.screenshot({ path: join(shots, `${shell}-${name}.png`) });
      checked += 1;
    };
    const choose = (tab, name) => tab.getByRole("button", { name, exact: true }).click();

    // The choices wait for the state card above them: coming later, it would push them away from under the pointer.
    {
      const slow = await context.newPage();
      await slow.goto(`${origin}/sync-probe.html?state=off-late&theme=${theme}${phone ? "&phone" : ""}`);
      if (phone) await slow.getByRole("button", { name: "open" }).click();
      await slow.waitForFunction(() => window.answer && document.querySelector(".sync-settings-view"));
      assert.equal(await slow.locator(".set-ways").count(), 0, "no choice before the state is known");
      await slow.evaluate(() => window.answer());
      await slow.locator(".set-ways").waitFor();
      assert.equal(await slow.locator(".sync-glance").count(), 1, "the card and the choices come together");
      await slow.close();
    }

    // Only the Android app has this card: off by default, and nothing is asked before it is switched on.
    if (phone) {
      const toggle = (name) => slept.getByRole("switch", { name });
      let slept = await visit("closed");
      await toggle("Sync while the app is closed").waitFor();
      assert.equal(await slept.evaluate(() => window.asked), undefined, "nothing is asked before");
      assert.equal(await toggle("Only on Wi-Fi").count(), 0, "no options while it is off");
      await slept.getByText("While the app is closed", { exact: true }).scrollIntoViewIfNeeded();
      await look(slept, "closed-off");
      await toggle("Sync while the app is closed").click();
      await toggle("Only on Wi-Fi").click();
      await toggle("Only while charging").scrollIntoViewIfNeeded();
      await slept.waitForFunction(() => window.asked && window.whileClosed().wifiOnly);
      assert.deepEqual(await slept.evaluate(() => window.whileClosed()), { on: true, wifiOnly: true, chargingOnly: false, paused: false });
      await slept.waitForTimeout(400); // The switch has come to rest.
      await look(slept, "closed-on");
      await slept.evaluate(() => window.pauseInNotification());
      await slept.getByText("Paused in the notification").waitFor();
      await look(slept, "closed-paused");
      await choose(slept, "Resume");
      await slept.waitForFunction(() => !window.whileClosed().paused);
      await slept.close();
      slept = await visit("closed", "&unnoticed&fail");
      await toggle("Sync while the app is closed").click();
      await slept.getByRole("alert").filter({ hasText: "The choice could not be saved." }).waitFor();
      assert.equal(await toggle("Sync while the app is closed").getAttribute("aria-checked"), "false", "what was not saved is not shown as on");
      await slept.close();
      slept = await visit("closed", `&unnoticed&closed=${encodeURIComponent('{"on":true}')}`);
      await slept.getByRole("status").filter({ hasText: "Android hides the notification" }).scrollIntoViewIfNeeded();
      await look(slept, "closed-hidden");
      await slept.close();
    }

    // Through the server now: the other way is one press away, and so is the way back.
    let tab = await visit("switch");
    await tab.getByText("This vault now syncs through your server.").waitFor();
    await look(tab, "switch");
    await choose(tab, "Sync through Mesh sync");
    await tab.getByRole("button", { name: "Turn off sync on this device" }).waitFor();
    assert.equal(await tab.evaluate(() => window.used), "mesh");
    await look(tab, "switched");
    await choose(tab, "Back to Sync");
    assert.deepEqual(await tab.locator(".set-ways button").evaluateAll((all) => all.map((one) => one.disabled)), [true, false, false], "both ways stay open");
    await choose(tab, "Self-hosted");
    await choose(tab, "Sync through your sync server");
    await tab.getByRole("button", { name: "Turn off sync on this device" }).waitFor();
    assert.equal(await tab.evaluate(() => window.used), "server");
    await choose(tab, "Turn off sync on this device");
    await tab.getByRole("button", { name: "Sync through your sync server" }).waitFor();
    assert.equal(await tab.evaluate(() => window.used), null);
    await tab.close();
    tab = await visit("switch-new", "&fail");
    await choose(tab, "Change to Mesh sync");
    await tab.getByRole("alert").filter({ hasText: "Sync could not start." }).waitFor();
    await look(tab, "switch-new");
    await tab.close();

    // Off: the state, then three ways to sync and nothing to type yet.
    tab = await visit("off-web");
    const ways = tab.locator(".set-ways button");
    assert.deepEqual(await ways.allTextContents(), ["Frostflake sync", "Mesh sync", "Self-hosted"]);
    assert.deepEqual(await ways.evaluateAll((all) => all.map((one) => one.disabled)), [true, true, false], "a browser has only its own server");
    assert.equal(await tab.locator(".sync-glance h3").textContent(), "Sync is off for this vault");
    assert.equal(await tab.locator("[data-way=frostflake] .set-tag").textContent(), "Planned");
    assert.equal(await tab.locator(".set-page :is(input, textarea)").count(), 0, "no fields before a choice");
    await look(tab, "ways-web");
    await choose(tab, "Self-hosted");
    assert.equal(await tab.locator(".sync-glance").count(), 0, "only its own settings");
    assert.deepEqual(await tab.locator(".sync-options button").allTextContents(), ["Set up sync on this device", "Join a synced notebook", "Restore from recovery kit"]);
    assert.equal(await tab.locator(".sync-setup input").count(), 0, "no fields before a choice");
    await look(tab, "off");
    await choose(tab, "Set up sync on this device");
    await tab.locator("form[aria-label='Set up this server'] [aria-current=step]").filter({ hasText: "Server" }).waitFor();
    await look(tab, "server-form");
    assert.equal(await tab.locator("button.primary").textContent(), "Set up", "one main action");
    await tab.getByLabel("Server address").fill("https://sync.example.com");
    await tab.getByLabel("Setup code").fill("made-up");
    await choose(tab, "Set up");
    await tab.locator(".sync-steps [aria-current=step]").filter({ hasText: "Recovery kit" }).waitFor();
    assert.equal(await tab.locator(".kit-words li").count(), 24);
    await look(tab, "kit");
    await tab.close();
    // The desktop app has both ways; each opens only its own, and Back leads out again.
    tab = await visit("off-desktop");
    assert.deepEqual(await tab.locator(".set-ways button").evaluateAll((all) => all.map((one) => one.disabled)), [true, false, false]);
    await look(tab, "ways");
    await choose(tab, "Mesh sync");
    assert.deepEqual(await tab.locator(".sync-options button").allTextContents(), ["Set up sync on this device", "Join a synced notebook"]);
    await look(tab, "mesh-off");
    await choose(tab, "Back to Sync");
    await tab.locator(".set-ways").waitFor();
    if (phone) {
      // The phone's own Back (Escape here) leaves the choice, then the page.
      await choose(tab, "Mesh sync");
      await tab.keyboard.press("Escape");
      await tab.locator(".set-ways").waitFor();
    }
    await tab.close();

    // Joining asks for the code and nothing about how to connect.
    tab = await visit("off-desktop", "&show=searching");
    await choose(tab, "Mesh sync"); await choose(tab, "Join a synced notebook");
    const code = tab.locator(".pair-input");
    await code.fill("abc def ghk");
    assert.equal(await code.inputValue(), "ABC-DEF-GHK", "typed as it is written");
    assert.equal(await tab.getByLabel("Name of this device").inputValue(), "Laptop");
    // The browser tells a moment later that it has a camera.
    if (phone && chromium) await tab.getByRole("button", { name: "Scan the code" }).waitFor();
    else assert.equal(await tab.getByRole("button", { name: "Scan the code" }).count(), 0);
    await choose(tab, "Continue");
    await tab.getByRole("alert").filter({ hasText: "typing mistake" }).waitFor();
    await look(tab, "join");
    await code.fill("ABCDEFGHJ");
    await choose(tab, "Continue");
    await tab.getByText("Looking for your other device…").waitFor();
    assert.equal(await tab.evaluate(() => window.joined), "ABC-DEF-GHJ");
    await look(tab, "join-searching");
    await choose(tab, "Cancel");
    await code.waitFor();
    await tab.close();
    // Or this one shows the code, and says what to do on the other.
    tab = await visit("off-desktop", "&show=shown");
    await choose(tab, "Mesh sync"); await choose(tab, "Join a synced notebook");
    await choose(tab, "Show a code");
    await tab.locator(".pairing-code").waitFor();
    assert.equal(await tab.evaluate(() => window.shownAs), "Laptop");
    assert.equal(await tab.locator(".pair-guide li").count(), 2);
    await look(tab, "join-shown");
    await tab.close();
    if (phone && chromium) {
      // No camera: it says so and typing still works.
      tab = await visit("off-desktop", "&show=searching");
      await choose(tab, "Mesh sync"); await choose(tab, "Join a synced notebook");
      await choose(tab, "Scan the code");
      await tab.getByText("The camera cannot be used.").waitFor();
      assert.equal(await tab.locator(".pair-scan video").isVisible(), false, "no empty picture");
      await look(tab, "scan-refused");
      await choose(tab, "Type the code instead");
      await tab.locator(".pair-input").waitFor();
      await tab.close();
      // Chromium's made-up camera: a picture is read, another code is named,
      // and the right one starts the search.
      const camera = await playwright.chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
      tab = await visit("off-desktop", "&show=searching", await camera.newContext({ viewport, deviceScaleFactor: 2 }));
      await choose(tab, "Mesh sync"); await choose(tab, "Join a synced notebook");
      await choose(tab, "Scan the code");
      await tab.waitForFunction(() => window.picture?.shades > 8);
      const picture = await tab.evaluate(() => window.picture);
      assert.ok(Math.max(picture.width, picture.height) <= 640 && Number.isInteger(picture.height), `a whole picture, made small: ${JSON.stringify(picture)}`);
      await tab.evaluate(() => { window.see = { seen: "other" }; });
      await tab.getByText("That is another QR code.").waitFor();
      await look(tab, "scan");
      await tab.evaluate(() => { window.track = document.querySelector("video").srcObject.getTracks()[0]; window.see = { seen: "code", text: "made-up QR text" }; });
      await tab.getByText("Looking for your other device…").waitFor();
      assert.deepEqual(await tab.evaluate(() => [window.joined, window.track.readyState]), ["made-up QR text", "ended"], "the search starts and the camera is off");
      await camera.close();
    }
    for (const [show, step, text] of [
      ["confirm", "Confirm", "Join Garden from Desk?"], ["confirm-earlier", "Confirm", "Join Garden from Desk?"], ["joined-earlier", null, "Whose device is Desk?"],
      ["copying", "Copy notes", "Copying your notes…"], ["joined", null, "The rest comes by itself"],
      ["lost", "Find it", "Put both devices on the same Wi-Fi."], ["lost-vpn", "Find it", "A VPN is on here"],
      ["lost-permission", "Find it", "does not let Frostflake use the local network"], ["expired", "Find it", "This code has expired."],
      ["wrong-code", "Find it", "the code does not match"], ["declined", "Confirm", "This was declined on your other device."],
    ]) {
      tab = await visit("off-desktop", `&show=${show}`);
      await choose(tab, "Mesh sync"); await choose(tab, "Join a synced notebook");
      await tab.locator(".pair-input").fill("ABCDEFGHJ");
      await choose(tab, "Continue");
      await tab.getByText(text).first().waitFor();
      if (step) assert.equal(await tab.locator(".sync-steps [aria-current=step]").textContent().then((shown) => shown.includes(step)), true, `${show}: the step that failed is marked`);
      // A restart for a new version waits while the notes come, and only then.
      if (["confirm", "copying"].includes(show)) assert.match(await tab.evaluate(() => window.readyToLeave()) ?? "", /joining your notebook/, `${show}: a restart waits`);
      if (["expired", "declined"].includes(show)) assert.doesNotMatch(await tab.evaluate(() => window.readyToLeave()) ?? "", /joining/, `${show}: nothing to wait for`);
      if (show === "confirm") {
        // Whose device it is comes first, and nothing is chosen beforehand.
        assert.equal(await tab.getByRole("radio", { checked: true }).count(), 0);
        assert.equal(await tab.getByRole("button", { name: "Join", exact: true }).isEnabled(), false);
        await tab.getByRole("radio", { name: /^Someone else's/ }).check();
        assert.equal(await tab.getByRole("button", { name: "Join", exact: true }).isEnabled(), true);
      }
      if (show === "confirm-earlier") {
        assert.equal(await tab.getByRole("radio").count(), 0, "which device it is, is not known yet");
        assert.equal(await tab.getByRole("button", { name: "Join", exact: true }).isEnabled(), true);
      }
      if (show === "joined-earlier") {
        await tab.waitForTimeout(1500);
        const open = tab.getByRole("button", { name: "Open the notebook" });
        assert.equal(await tab.evaluate(() => window.openedAt), undefined, "the question stays until it is answered");
        assert.equal(await tab.getByRole("radio", { checked: true }).count(), 0);
        assert.equal(await open.isEnabled(), false);
        await look(tab, `join-${show}`);
        await tab.getByRole("radio", { name: /^Mine/ }).check();
        await open.click();
        assert.deepEqual(await tab.evaluate(() => [window.openedAt, JSON.parse(localStorage.getItem("pkm-own-devices"))["0000111122224444"][0]]), ["/garden", true]);
        await tab.evaluate(() => localStorage.removeItem("pkm-own-devices"));
        await tab.close();
        continue;
      }
      await look(tab, `join-${show}`);
      await tab.close();
    }
    // The recovery kit needs a server.
    tab = await visit("off-desktop");
    await choose(tab, "Self-hosted");
    await choose(tab, "Restore from recovery kit");
    const kitForm = tab.locator("form[aria-label='Restore from recovery kit']");
    await kitForm.getByLabel("Sync server address").fill("https://sync.example.com");
    assert.equal(await kitForm.getByRole("button", { name: "Restore this vault" }).isEnabled(), false);
    await look(tab, "restore");
    await kitForm.getByLabel("Or your recovery passphrase").fill("made up for this check");
    assert.equal(await kitForm.getByRole("button", { name: "Restore this vault" }).isEnabled(), true, "the passphrase alone is enough");
    await tab.close();
    // The device that shows the code.
    for (const [show, text] of [["waiting", "Works for 10 more minutes."], ["wrong", "typed 2 times"], ["approve", "Add Phone to your devices?"],
      ["confirmed", "Now confirm on Phone, too."], ["preparing", "The Frostflake relay does not answer."], ["looking", "Looking for"], ["not-found", "relays are off here"], ["syncing", "Sending it your notes…"], ["added", "It now syncs with your devices."],
      ["guest-ask", "Open your notes on Chrome on Windows?"], ["guest-added", "Your notes are open on Chrome on Windows now."],
      ["host-expired", "The code expired before a device used it."], ["guessed", "typed wrong five times"]]) {
      tab = await visit("mesh", `&show=${show}`);
      await tab.getByText(text).first().waitFor();
      await tab.locator(".add-device").scrollIntoViewIfNeeded();
      await look(tab, `add-${show}`);
      if (show === "not-found") {
        await choose(tab, "Use the Frostflake relay");
        assert.equal(await tab.evaluate(() => window.sharedRelay), true, "the way out is one press");
      }
      if (show === "guest-ask") {
        assert.equal(await tab.locator(".private-terms [aria-pressed=true]").textContent(), "8 hours", "the usual time");
        assert.equal(await tab.locator(".add-device").getByRole("radio").count(), 0, "a session belongs to nobody's devices");
        await choose(tab, "1 hour");
        await tab.getByRole("checkbox", { name: "Only read, change nothing" }).check();
        await choose(tab, "Allow");
        assert.deepEqual(await tab.evaluate(() => window.answered), [true, { lasts: 3600, readOnly: true }]);
      }
      await tab.close();
    }

    // Private sessions: apart from the devices, and ended with one press.
    tab = await visit("mesh", "&guests");
    await tab.locator(".device-guests:not(.share-links)").scrollIntoViewIfNeeded();
    assert.deepEqual(await tab.locator(".device-guests:not(.share-links) .device-contact").allTextContents(),
      ["Open now · ends in 7 h · only reads", "Not connected to this device · ends in 59 min"]);
    assert.equal(await tab.locator(".sync-glance h3").textContent(), "Synced with 1 of 2 devices", "they are not counted as devices");
    await look(tab, "guests");
    await tab.getByRole("button", { name: "End the session on Chrome on Windows now" }).click();
    await tab.waitForFunction(() => window.ended);
    assert.equal(await tab.evaluate(() => window.ended), "e".repeat(16));
    await tab.close();
    tab = await visit("mesh", "&guests&fail");
    await tab.getByRole("button", { name: /^End the session on Chrome/ }).click();
    await tab.locator(".device-guests:not(.share-links) [role=alert]").filter({ hasText: "Try again." }).waitFor();
    await tab.close();

    // With sync on, the choice in use is marked and opens what belongs to it.
    for (const [state, on] of [["server-ok", "Self-hosted"], ["mesh", "Mesh sync"]]) {
      tab = await visit(state, "&top");
      assert.equal(await tab.locator(".set-ways [data-on] button").textContent(), on);
      assert.equal(await tab.locator(".server-devices, .device-list").count(), 0, "devices are behind the choice");
      await look(tab, `top-${state}`);
      await choose(tab, on);
      await tab.getByRole("heading", { name: "Devices" }).waitFor();
      await tab.close();
    }
    tab = await visit("server-ok");
    assert.equal(await tab.locator(".sync-glance h3").textContent(), "Everything is synced");
    await tab.locator(".server-devices li").nth(2).waitFor();
    assert.equal(await tab.getByRole("button", { name: "Remove", exact: true }).count(), 2, "a removed device has nothing to remove");
    await look(tab, "synced");
    await tab.getByRole("button", { name: "Remove", exact: true }).nth(1).click();
    await tab.getByText("your other devices switch to a new vault key").waitFor();
    await look(tab, "remove");
    await tab.close();
    tab = await visit("server-offline");
    assert.equal(await tab.locator(".sync-glance").getAttribute("data-tone"), "trouble");
    assert.equal(await tab.locator(".sync-glance h3").textContent(), "Offline, trying again in 30 s");
    await tab.getByText("1 file is too large to sync and stays on this device").click();
    await look(tab, "offline");
    await tab.close();
    tab = await visit("server-ok", "&pair=waiting");
    assert.equal(await tab.locator(".pairing-code").textContent(), "123 456");
    await tab.locator(".pairing-code").scrollIntoViewIfNeeded();
    await look(tab, "pairing");
    await tab.close();
    tab = await visit("server-ok", "&pair=approve");
    await tab.getByRole("button", { name: "Add Phone" }).scrollIntoViewIfNeeded();
    await look(tab, "approve");
    await tab.close();

    // Taking the code back takes a moment, in which the host still tells of it.
    tab = await visit("mesh", "&show=waiting");
    await tab.locator(".pairing-code").waitFor();
    await tab.evaluate(() => {
      window.cancelTakes = 1800;
      window.seenAgain = 0;
      new MutationObserver(() => { if (document.querySelector(".add-device-start")) window.gone = true;
        if (window.gone && document.querySelector(".pairing-code")) window.seenAgain += 1; }).observe(document.body, { childList: true, subtree: true });
    });
    await choose(tab, "Cancel");
    await tab.locator(".add-device-start:enabled").waitFor({ timeout: 5000 }).catch(() => undefined);
    await tab.waitForTimeout(900);
    assert.equal(await tab.evaluate(() => window.seenAgain), 0, `${shell}: a code taken back is not shown again`);
    assert.equal(await tab.getByText("Adding the device was interrupted.").count(), 0, `${shell}: taking a code back is no failure`);
    await tab.close();

    tab = await visit("mesh");
    assert.equal(await tab.locator(".sync-glance h3").textContent(), "Synced with 1 of 2 devices");
    assert.equal(await tab.locator(".map-picture").isVisible(), false, "the map is folded at first");
    await look(tab, "mesh");
    await tab.getByText("Device map and key fingerprints").click();
    await tab.locator(".map-picture").waitFor();
    assert.equal(await tab.locator(".device-keys .device-fingerprint").count(), 4);
    await look(tab, "mesh-map");
    // Removing a device names what it does and offers the devices it added.
    const removal = await visit("mesh");
    assert.equal(await removal.getByRole("button", { name: /^Remove / }).count(), 2, "only other members can be removed");
    await removal.getByRole("button", { name: "Remove Laptop" }).click();
    const question = removal.getByRole("group", { name: "Remove Laptop?" });
    await question.getByText("stay only there").waitFor();
    assert.equal(await question.getByRole("checkbox", { name: "Remove Phone too" }).isChecked(), true);
    const box = await question.getByRole("checkbox").boundingBox(), row = await question.locator(".sync-setup-choice").boundingBox();
    assert.ok(box.width <= 24 && box.height <= 24 && box.x - row.x < 8 && row.height >= (phone ? 44 : 32), `${shell}: the checkbox sits in its row`);
    await question.getByRole("button", { name: "Keep" }).scrollIntoViewIfNeeded();
    await look(removal, "mesh-remove");
    await question.getByRole("button", { name: "Remove device" }).click();
    await question.waitFor({ state: "detached" });
    assert.deepEqual(await removal.evaluate(() => window.removed), ["b".repeat(16), "c".repeat(16)]);
    await removal.getByRole("button", { name: "Remove Laptop" }).click();
    await question.getByRole("checkbox", { name: "Remove Phone too" }).uncheck();
    await question.getByRole("button", { name: "Remove device" }).click();
    await question.waitFor({ state: "detached" });
    assert.deepEqual(await removal.evaluate(() => window.removed), ["b".repeat(16)], "an unticked device stays");
    await removal.close();
    const failing = await visit("mesh", "&fail");
    await failing.getByRole("button", { name: "Remove Phone" }).click();
    await failing.getByRole("button", { name: "Remove device" }).click();
    await failing.getByRole("alert").filter({ hasText: "Try again." }).waitFor();
    await failing.close();
    // Beyond the home network: nothing is marked until the user chooses, so
    // that Off can be chosen; the wizard ends with a tested link.
    const outside = await visit("outside");
    await outside.getByText("Not chosen yet.").waitFor();
    assert.equal(await outside.locator("input[type=radio]:checked").count(), 0, "nothing was chosen");
    await look(outside, "outside-unset");
    await outside.getByRole("radio", { name: /^Off/ }).click();
    await outside.getByText("Not chosen yet.").waitFor({ state: "detached" });
    assert.equal(await outside.getByRole("radio").count(), 3, "off, the shared relay and an own one");
    await look(outside, "outside-off");
    await outside.getByRole("radio", { name: /^Own relay/ }).click();
    await choose(outside, "Cancel");
    assert.equal(await outside.getByRole("radio", { name: /^Off/ }).isChecked(), true, "cancelling leaves it off");
    assert.equal(await outside.locator(".relay-state").count(), 0, "off has no relay to report on");
    await outside.getByRole("radio", { name: /^Own relay/ }).click();
    await outside.getByLabel("Domain for the relay").fill("relay");
    await choose(outside, "Continue");
    await outside.getByRole("alert").filter({ hasText: "Enter a public name" }).waitFor();
    await outside.getByLabel("Domain for the relay").fill("relay.example.com");
    const tick = await outside.getByRole("checkbox", { name: "The Frostflake sync server already runs there" }).boundingBox();
    assert.ok(tick.width <= 24 && tick.height <= 24, `${shell}: the checkbox keeps its size`);
    await look(outside, "outside-server");
    await choose(outside, "Continue");
    assert.match(await outside.locator("pre").first().textContent(), /"serve", "relay\.example\.com"/);
    await look(outside, "outside-start");
    await outside.getByRole("button", { name: "I have the link" }).click();
    const link = outside.getByLabel("Relay link");
    assert.equal(await link.getAttribute("type"), "password", "the link is not shown");
    await link.fill("bad");
    await choose(outside, "Test and turn on");
    await outside.getByRole("alert").filter({ hasText: "did not accept" }).waitFor();
    await look(outside, "outside-link");
    await link.fill("good");
    await choose(outside, "Test and turn on");
    await outside.getByText("Connected to relay.example.com").waitFor();
    await look(outside, "outside-on");
    await outside.getByRole("radio", { name: /^Off/ }).click();
    await outside.getByText("Connected to relay.example.com").waitFor({ state: "detached" });
    // The shared relay: one click, nothing to paste.
    await outside.getByRole("radio", { name: /^Frostflake relay/ }).click();
    await outside.getByText("Connected to relay.frostflake.dev").waitFor();
    assert.equal(await outside.getByRole("button", { name: "Change link" }).count(), 0, "it has no link");
    await look(outside, "outside-shared");
    await outside.getByRole("radio", { name: /^Off/ }).click();
    await outside.getByText("Connected to relay.frostflake.dev").waitFor({ state: "detached" });
    await outside.close();
    // The user's own server beside the devices: one step, one line, and off again.
    const mine = await visit("own-server");
    await mine.getByText("With your own sync server, your devices also sync when they are never on at the same time.").waitFor();
    assert.equal(await mine.locator(".own-server input").count(), 0, "no fields before a choice");
    await look(mine, "own-server-off");
    await choose(mine, "Also use my server");
    await mine.getByLabel("Server address").fill("https://sync.example.com");
    await mine.getByLabel("Code from the server").fill("bad");
    await choose(mine, "Connect");
    await mine.getByRole("alert").filter({ hasText: "This code is not right" }).waitFor();
    assert.equal(await mine.getByLabel("Server address").inputValue(), "https://sync.example.com", "nothing has to be typed again");
    await look(mine, "own-server-wrong");
    await mine.getByLabel("Code from the server").fill("");
    await choose(mine, "Connect");
    await mine.getByText("Connecting to sync.example.com…").waitFor();
    await look(mine, "own-server-connecting");
    await choose(mine, "Turn off");
    await mine.getByRole("button", { name: "Also use my server" }).waitFor();
    await mine.close();
    for (const [box, more, words, again] of [["on", "{}", "Last synced 2 min ago", 0], ["offline", "{}", "does not answer", 0], ["gone", "{}", "no longer knows", 1],
      ["refused", "{}", "does not let this device in", 1], ["full", "{}", "no room left", 0], ["on", '{"trouble":true}', "was left out", 0]]) {
      const state = await visit("own-server", `&box=${box}&more=${encodeURIComponent(more)}`);
      await state.getByText(words).waitFor();
      assert.equal(await state.getByRole("button", { name: "Connect again" }).count(), again, box);
      await look(state, `own-server-${more === "{}" ? box : "trouble"}`);
      await state.close();
    }
    const trouble = await visit("outside", "&relay=unreachable");
    await trouble.getByText("does not answer").waitFor();
    await look(trouble, "outside-trouble");
    await trouble.close();
    const removedSelf = await visit("mesh-removed");
    assert.equal(await removedSelf.locator(".sync-glance h3").textContent(), "This device was removed");
    assert.equal(await removedSelf.getByRole("button", { name: /^Remove / }).count(), 0);
    await look(removedSelf, "mesh-removed");
    await removedSelf.close();
    const unsaved = await visit("mesh-unsaved");
    assert.equal(await unsaved.locator(".sync-glance h3").textContent(), "The removal is not saved yet");
    await look(unsaved, "mesh-unsaved");
    await unsaved.close();
    // Each of several devices may leave something out for itself, and a server's page does not offer it.
    const own = await visit("mesh");
    await own.getByText("Your own file rules").click();
    const wishes = own.getByRole("textbox", { name: "Not on this device" });
    await wishes.fill("Medical/\n\n #medical ");
    await wishes.blur();
    await own.waitForFunction(() => window.kept[".frostflake/this-device.json"]);
    assert.deepEqual(JSON.parse(await own.evaluate(() => window.kept[".frostflake/this-device.json"])), { away: true, hide: ["Medical/", "#medical"] });
    assert.equal(await own.evaluate(() => ".frostflake/sync.json" in window.kept), false, "the rule of the vault is not touched");
    await look(own, "mesh-not-here");
    await own.close();
    // Search opens a folded rule.
    if (phone) await tab.getByRole("button", { name: "Back to settings sections" }).click();
    await tab.getByRole("searchbox", { name: "Search settings" }).fill("exclude");
    await tab.getByRole("searchbox", { name: "Search settings" }).press("Enter");
    await tab.getByRole("textbox", { name: "Extra exclude patterns" }).waitFor();
    await tab.close();
    await context.close();
  }
  console.log(`web sync page: ${checked} views on desktop and phone say the right thing first and fit`);
} finally {
  await browser.close();
  await server.close();
}
