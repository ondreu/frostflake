import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeviceMap, MapDevice } from "../src/devices.ts";
import { browserGlance, browserSummary, meshGlance, serverGlance, serverHost, type ServerSyncView } from "../src/sync-view.ts";

const status = (change: Partial<ServerSyncView> = {}): ServerSyncView => ({
  state: "idle", pending: false, last_success_seconds_ago: 120, last_error: null, retry_in_seconds: null, rewound: false, ...change,
});

test("the sync card says everything is synced only when nothing waits and nothing failed", () => {
  const ok = serverGlance(status(), "sync.example.com");
  assert.deepEqual([ok.tone, ok.title, ok.lines], ["ok", "Everything is synced", ["Last synced 2 min ago · through sync.example.com"]]);
  assert.deepEqual([serverGlance(status({ pending: true })).tone, serverGlance(status({ pending: true })).title], ["busy", "Changes waiting to sync"]);
  for (const state of ["starting", "syncing"] as const) assert.equal(serverGlance(status({ state })).tone, "busy");
  for (const change of [{ state: "retrying" }, { state: "stopped" }, { removed: true }] as const) {
    assert.equal(serverGlance(status(change)).tone, "trouble", JSON.stringify(change));
  }
  assert.equal(serverGlance(status({ other_tab: true })).title, "Another tab is syncing this vault");
});

test("a failed sync says when it tries again, that changes are safe, and why", () => {
  const offline = serverGlance(status({ state: "retrying", retry_in_seconds: 30, last_error: "connection refused", last_success_seconds_ago: null }));
  assert.equal(offline.title, "Offline, trying again in 30 s");
  assert.ok(offline.lines.includes("Your changes are saved on this device."));
  assert.equal(offline.problem, "connection refused");
  assert.match(serverGlance(status({ rewound: true })).lines.join(" "), /older backup/);
  assert.match(serverGlance(status({ state: "stopped", last_error: "bad key" })).lines[0]!, /restart the app/);
});

const device = (change: Partial<MapDevice>): MapDevice => ({ name: "Laptop", fingerprint: "a", status: "member", added_by: "Desk", added: [],
  last_session_at: 940, sessions: 1, via: "lan", active: true, ...change });
const map = (devices: MapDevice[], state: DeviceMap["state"] = "running"): DeviceMap => ({ as_of: 1000, state, this_removed: false, removal_unsaved: false, devices, last_round_at: 990, next_round_at: null, writes: 0 });
const me = device({ name: "Desk", status: "this", last_session_at: null, via: null, active: false });

test("device-to-device sync names the state of the other devices", () => {
  assert.equal(meshGlance(map([me])).title, "Only this device so far");
  assert.deepEqual([meshGlance(map([me, device({})])).tone, meshGlance(map([me, device({})])).lines[0]], ["ok", "Last synced 1 min ago · directly between your devices"]);
  assert.equal(meshGlance(map([me, device({}), device({ active: false })])).title, "Synced with 1 of 2 devices");
  assert.equal(meshGlance(map([me, device({ via: "relay" })])).lines[0], "Last synced 1 min ago · through your relay");
  assert.equal(meshGlance(map([me, device({ active: false })])).title, "Waiting for your other devices");
  assert.equal(meshGlance(map([me, device({})], "error")).tone, "trouble");
  assert.equal(meshGlance({ ...map([me, device({})]), this_removed: true }).title, "This device was removed");
  // Shown for as long as it is not saved, whatever the last round did.
  for (const state of ["running", "error"] as const) {
    const unsaved = meshGlance({ ...map([me, device({})], state), removal_unsaved: true });
    assert.deepEqual([unsaved.tone, unsaved.title], ["trouble", "The removal is not saved yet"]);
  }
});

test("only the host name of the server is shown", () => {
  assert.equal(serverHost("https://sync.example.com/v1/pairing/x"), "sync.example.com");
  assert.equal(serverHost("not an address"), null);
  assert.equal(serverHost(null), null);
});

test("a browser says that both must be online, and when its relay is away", () => {
  const relay = (state: "connected" | "unreachable" | "refused") => ({ host: "relay.example.com", state });
  const synced = browserGlance(map([me, device({ via: "relay" })]), relay("connected"));
  assert.equal(synced.tone, "ok");
  assert.equal(browserSummary(map([me, device({ via: "relay" })]), relay("connected")).label, "Synced");
  assert.match(synced.lines.join(" "), /only while this tab and another device with the app open are online at the same time/);
  const group = map([me, device({ via: "relay" })]);
  for (const [standing, title, label] of [
    [relay("unreachable"), "The relay cannot be reached", "Relay not reached"],
    [relay("refused"), "The relay does not let this browser in", "Relay refused"],
    [null, "No relay is set in this browser", "No relay"],
  ] as const) {
    const away = browserGlance(group, standing);
    assert.deepEqual([away.tone, away.title], ["trouble", title]);
    assert.deepEqual(browserSummary(group, standing), { tone: "trouble", label });
  }
  assert.match(browserGlance(group, relay("refused")).lines[0], /does not accept the saved link/);
  const full = browserGlance(group, { host: "relay.frostflake.dev", state: "refused" });
  assert.match(full.lines[0], /may be full/);
  assert.doesNotMatch(full.lines.join(" "), /link|server/, "the shared relay has no link");
  assert.equal(browserGlance({ ...group, state: "starting" }, null).tone, "busy");
  assert.doesNotMatch(browserGlance(map([me]), relay("connected")).lines.join(" "), /removed/, "a group that was just made");
  assert.equal(browserGlance(map([me, device({ status: "removed", active: false })]), relay("connected")).lines[0], "Your other devices were removed from the group.");
});
