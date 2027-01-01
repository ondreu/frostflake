import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeviceMap, MapDevice } from "../src/devices.ts";
import { meshSummary } from "../src/devices.ts";
import { mailboxLine, mailboxProblem, needsCode, type MailboxView } from "../src/mailbox-view.ts";
import { relayLine } from "../src/relay-setup.ts";
import { browserGlance, browserSummary, meshGlance } from "../src/sync-view.ts";

const view = (change: Partial<MailboxView> = {}): MailboxView => ({
  address: "sync.example.com", state: "on", last: 880, went_back: false, trouble: false, other_version: false, ...change,
});
const device = (change: Partial<MapDevice>): MapDevice => ({ name: "Laptop", fingerprint: "a", status: "member", added_by: "Desk", added: [],
  last_session_at: 940, sessions: 1, via: "lan", active: false, ...change });
const me = device({ name: "Desk", status: "this", last_session_at: null, via: null });
const map: DeviceMap = { as_of: 1000, state: "running", this_removed: false, removal_unsaved: false, guests: [], links: [], devices: [me, device({})], last_round_at: 990, next_round_at: null, writes: 0 };

test("the server's state is one line, green only when it works", () => {
  assert.deepEqual(mailboxLine(view(), 1000), { tone: "ok", text: "On, through sync.example.com. Last synced 2 min ago." });
  assert.equal(mailboxLine(view({ state: "connecting" }), 1000).tone, "busy");
  const troubles = ["offline", "refused", "gone", "full", "not_a_server", "server_error", "too_many", "not_a_member", "save", "too_long", "unreadable"];
  const lines = troubles.map((state) => mailboxLine(view({ state }), 1000));
  assert.ok(lines.every((line) => line.tone === "trouble" && line.text));
  for (const change of [{ trouble: true }, { other_version: true }]) assert.equal(mailboxLine(view(change), 1000).tone, "trouble");
  assert.match(mailboxLine(view({ went_back: true }), 1000).text, /lost something/);
  assert.deepEqual(troubles.filter((state) => needsCode(view({ state }))), ["refused", "gone", "unreadable"]);
});

test("every reason a server could not be set has words", () => {
  const codes = ["address", "offline", "not_a_server", "gone", "refused", "wrong_code", "too_many", "full", "not_a_member", "save", "busy", "server_error"];
  for (const code of codes) assert.notEqual(mailboxProblem(code), code);
  assert.match(mailboxProblem("offline", true), /SYNC_WEB_ORIGINS/);
  assert.doesNotMatch(mailboxProblem("offline"), /SYNC_WEB_ORIGINS/);
});

test("with a server that works nobody waits for the other devices", () => {
  assert.equal(meshGlance(map).title, "Waiting for your other devices");
  const glance = meshGlance(map, view());
  assert.deepEqual([glance.tone, glance.title, glance.lines[0]], ["ok", "Synced with your server", "Last synced 2 min ago · through sync.example.com"]);
  assert.equal(meshSummary(map, true).label, "Synced");
  // A server that does not work changes nothing.
  assert.deepEqual(meshGlance(map, view({ state: "offline" })), meshGlance(map));
  // Nor does one that works hide what is wrong here.
  assert.equal(meshGlance({ ...map, this_removed: true }, view()).tone, "trouble");
  assert.equal(meshGlance({ ...map, devices: [me] }, view()).title, "Only this device so far");
});

test("a browser with a server does not depend on its relay", () => {
  const relay = { host: "relay.example.com", state: "unreachable" } as const;
  assert.equal(browserGlance(map, relay).tone, "trouble");
  assert.equal(browserGlance(map, relay, view()).title, "Synced with your server");
  assert.equal(browserGlance(map, null, view()).tone, "ok");
  assert.equal(browserSummary(map, relay, view()).label, "Synced");
  assert.equal(browserSummary(map, relay, view({ state: "offline" })).label, "Relay not reached");
  assert.match(relayLine(relay, true).text, /nothing syncs here/);
  assert.match(relayLine(relay, true, true).text, /syncs through your own server/);
  assert.doesNotMatch(browserGlance(map, null, view()).lines.join(" "), /same time/);
});
