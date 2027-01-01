import { test } from "node:test";
import assert from "node:assert/strict";
import { addedDevices, addedLine, contactLine, mapLayout, meshSummary, seenAgo, type DeviceMap, type MapDevice } from "../src/devices.ts";

const device = (name: string, status: MapDevice["status"], extra: Partial<MapDevice> = {}): MapDevice => ({
  name, fingerprint: "0123456789abcdef", status, added_by: null, added: [], last_session_at: null, sessions: 0, via: null, active: false, ...extra,
});
const map = (devices: MapDevice[], state: DeviceMap["state"] = "running"): DeviceMap => ({
  as_of: 10_000, state, this_removed: false, removal_unsaved: false, guests: [], links: [], devices, last_round_at: 9_990, next_round_at: 10_020, writes: 0,
});

test("the device map says how each device is reached and who added it", () => {
  const now = 10_000;
  const laptop = device("Laptop", "member", { added_by: "Desktop", last_session_at: now - 20, via: "lan", active: true });
  const phone = device("Phone", "member", { added_by: "Laptop", last_session_at: now - 7_300, via: "relay", sessions: 3 });
  const tablet = device("Tablet", "member", { added_by: "Phone" });
  assert.equal(contactLine(laptop, now), "Synced just now over the local network");
  assert.equal(contactLine(phone, now), "Synced 2 h ago through your relay");
  assert.equal(contactLine({ ...phone, via: "internet" }, now), "Synced 2 h ago over the internet");
  assert.equal(contactLine(tablet, now), "Not seen from this device yet");
  assert.equal(addedLine(phone), "Added by Laptop");
  assert.equal(addedLine(device("Desktop", "this")), "First device, set up with the recovery kit");
  assert.equal(addedLine(device("Old phone", "removed")), "Removed; this device no longer syncs with it");
  assert.deepEqual([30, 90, 7_200, 86_400, 200_000].map(seenAgo), ["just now", "1 min ago", "2 h ago", "1 day ago", "2 days ago"]);
});

test("the pill is ok only when sync works and another device synced recently", () => {
  const me = device("Desktop", "this");
  const active = device("Laptop", "member", { active: true, last_session_at: 1, via: "lan" });
  const idle = device("Phone", "member", { last_session_at: 1, via: "lan" });
  assert.deepEqual(meshSummary(map([me, active, idle])), { tone: "ok", label: "Synced" });
  assert.deepEqual(meshSummary(map([me, idle])), { tone: "busy", label: "Waiting for your other devices" });
  assert.deepEqual(meshSummary(map([me, device("Gone", "removed")])), { tone: "ok", label: "Only this device" });
  assert.deepEqual(meshSummary(map([me, active], "error")), { tone: "trouble", label: "Sync problem" });
  assert.deepEqual(meshSummary(map([me], "starting")), { tone: "busy", label: "Connecting" });
});

test("a removed device says so instead of waiting, and removal offers what a device added", () => {
  const phone = device("Phone", "member", { fingerprint: "b".repeat(16) });
  const gone = device("Gone", "removed", { fingerprint: "c".repeat(16) });
  const laptop = device("Laptop", "member", { added: [phone.fingerprint, gone.fingerprint] });
  const all = map([device("Desktop", "this"), laptop, phone, gone]);
  assert.deepEqual(addedDevices(all, laptop).map((one) => one.name), ["Phone"]);
  assert.deepEqual(addedDevices(all, phone), []);
  assert.deepEqual(meshSummary({ ...all, this_removed: true }), { tone: "trouble", label: "This device was removed" });
});

test("this device sits in the middle and the others around it; removed ones are not placed", () => {
  const devices = [device("Desktop", "this"), device("A", "member"), device("B", "member"), device("C", "member"), device("X", "removed")];
  const { center, members } = mapLayout(devices, 400);
  assert.deepEqual([center?.x, center?.y], [200, 200]);
  assert.deepEqual(members.map((placed) => placed.device.name), ["A", "B", "C"]);
  assert.deepEqual([members[0].x, members[0].y], [200, 64]);
  for (const placed of members) {
    assert.ok(Math.abs(Math.hypot(placed.x - 200, placed.y - 200) - 136) < 0.2);
  }
  assert.deepEqual(mapLayout([device("Desktop", "this")], 400).members, []);
});
