import assert from "node:assert/strict";
import { test } from "node:test";
import { t } from "../src/i18n.ts";
import { greyOf } from "../src/code-scanner.ts";
import {
  PUBLIC_RELAY, guestNotFound, hostFailure, hostNotFound, preparingText, joinFailure, reachText, timeLeft, typedCode, type HostProblem, type JoinProblem, type RelayStanding,
} from "../src/pairing-copy.ts";

const missed = (extra: Partial<Extract<JoinProblem, { problem: "not_found" }>> = {}) =>
  joinFailure({ problem: "not_found", network: "silent", vpn: false, relay: null, ...extra }, t);

test("every way joining can fail names its step and what to do", () => {
  const problems: JoinProblem[] = [
    { problem: "not_found", network: "silent", vpn: false, relay: null },
    ...(["expired", "wrong_code", "too_many_wrong", "declined", "left"] as const).map((problem) => ({ problem })),
  ];
  const titles = problems.map((problem) => {
    const failure = joinFailure(problem, t);
    assert.ok(failure.title.length > 10 && failure.steps.length > 0, problem.problem);
    return failure.title;
  });
  assert.equal(new Set(titles).size, titles.length, "each one is told apart");
  assert.equal(joinFailure({ problem: "expired" }, t).step, 0);
  assert.equal(joinFailure({ problem: "declined" }, t).step, 1);
  assert.equal(joinFailure({ problem: "left" }, t).step, 1);
});

test("a device that was not found: the advice follows what was seen", () => {
  assert.match(missed().steps.join(" "), /same Wi-Fi/);
  assert.match(missed({ vpn: true }).steps.join(" "), /A VPN is on here/);
  assert.doesNotMatch(missed().steps.join(" "), /A VPN is on here/);
  assert.match(missed({ network: "blocked" }).steps.join(" "), /Nearby devices/);
  assert.doesNotMatch(missed({ network: "answered" }).steps.join(" "), /Nearby devices/);
  const relay = (state: RelayStanding["state"], host = "relay.example.org") => missed({ relay: { host, state } }).steps.join(" ");
  assert.match(relay("connected"), /reached your relay relay\.example\.org, but the other one is not there/);
  assert.match(relay("unreachable"), /could not reach your relay/);
  assert.match(relay("unreachable", PUBLIC_RELAY), /could not reach the Frostflake relay/);
  assert.match(relay("refused"), /^.*Your relay relay\.example\.org does not accept/);
});

test("every way the code's own device can fail says what happened", () => {
  const problems: HostProblem[] = ["expired", "too_many_wrong", "wrong_code", "left", "declined", "declined_there", "not_a_member", "not_saved"];
  assert.equal(new Set(problems.map((problem) => hostFailure(problem, t).title)).size, problems.length);
});

test("a new device that was not found: what to do depends on this device's relay", () => {
  const missed = (network: "silent" | "none", kept_off: "off" | "own" | null, relay: RelayStanding | null = null) =>
    hostNotFound({ network, vpn: false, relay, kept_off }, t).steps.join(" ");
  assert.match(missed("silent", "off"), /relays are off here.*Wi-Fi/);
  assert.match(missed("none", "own"), /this device uses your own.*Show a code here instead/);
  assert.doesNotMatch(missed("none", "own"), /Wi-Fi/, "a browser is on no network");
  assert.match(missed("none", null, { host: PUBLIC_RELAY, state: "connected" }), /new device is online/);
  assert.match(missed("silent", null), /same Wi-Fi/);
});

test("a code that has to wait says for what", () => {
  const text = (state: RelayStanding["state"]) => preparingText([{ host: PUBLIC_RELAY, state }], t);
  assert.match(text("connecting"), /ready/);
  assert.match(text("unreachable"), /The Frostflake relay does not answer.*by itself/);
  assert.match(text("refused"), /does not accept its link/);
});

test("where a code works is one line, and the public relay is named", () => {
  assert.match(reachText([], t), /same network/);
  assert.match(reachText([{ host: "relay.example.org", state: "connected" }], t), /through your relay/);
  assert.match(reachText([{ host: PUBLIC_RELAY, state: "connected" }], t), /Frostflake relay, which cannot read your notes/);
  assert.match(reachText([{ host: "relay.example.org", state: "unreachable" }], t), /this network only.*relay\.example\.org/);
  assert.match(reachText([{ host: "relay.example.org", state: "connecting" }], t), /same network/);
});

test("the time left never says nothing is left while the code works", () => {
  assert.equal(timeLeft(1000, 999, t), "Works for one more minute.");
  assert.equal(timeLeft(1000, 700, t), "Works for 5 more minutes.");
});

test("a typed code is shown as the other device writes it", () => {
  assert.equal(typedCode("abc def ghj"), "ABC-DEF-GHJ");
  assert.equal(typedCode("abc-d"), "ABC-D");
  assert.equal(typedCode("abcdefghjkl"), "ABC-DEF-GHJ");
  assert.equal(typedCode(" -"), "");
});

test("a camera picture becomes grey values", () => {
  assert.deepEqual([...greyOf(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]))], [255, 0, 76]);
});

test("a browser is told about its relay, never about Wi-Fi or a VPN", () => {
  const seen = (state: RelayStanding["state"], host = PUBLIC_RELAY) => missed({ network: "none", vpn: true, relay: { host, state } }).steps.join(" ");
  for (const state of ["connected", "connecting", "refused", "unreachable"] as const) assert.doesNotMatch(seen(state), /Wi-Fi|VPN/, state);
  assert.match(seen("connected"), /the other device is not there/);
  assert.match(seen("refused", "relay.example.com"), /does not accept its link/);
  assert.match(seen("unreachable"), /could not reach the Frostflake relay/);
});

test("a private session that is not found names the reason that this device can change", () => {
  const missed = { network: "silent", vpn: false, relay: null } as const;
  const said = (more: object) => guestNotFound({ ...missed, ...more } as Parameters<typeof guestNotFound>[0], t).steps.join(" ");
  assert.match(said({ kept_off: "own" }), /your own relay.*only with the Frostflake relay/);
  assert.match(said({ kept_off: "off" }), /relays are off here/);
  assert.match(said({ kept_off: null }), /check the code.*connection to the internet/);
  assert.doesNotMatch(said({ kept_off: null, relay: { host: "relay.frostflake.dev", state: "connected" } }), /internet/);
});
