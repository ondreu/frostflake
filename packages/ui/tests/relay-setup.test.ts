import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { linkCommand, relayCaddySite, relayCompose, relayComposeBesideServer, relayDomain, relayLine, startCommand, PUBLIC_RELAY } from "../src/relay-setup.ts";

const deployed = (name: string) => readFileSync(new URL(`../../../deploy/relay/${name}`, import.meta.url), "utf8");
const withoutHeader = (text: string) => text.slice(text.indexOf("name: "));

test("the wizard hands out the files that are checked with Docker", () => {
  const domain = "relay.example.com";
  assert.equal(relayCompose(domain), withoutHeader(deployed("compose.yaml")));
  assert.equal(relayComposeBesideServer(domain), withoutHeader(deployed("beside-sync-server.yaml")));
  assert.ok(relayCompose("r.example.org").includes('"serve", "r.example.org"'));
  assert.ok(!relayCompose("r.example.org").includes(domain));
  for (const text of [startCommand, linkCommand]) assert.ok(deployed("compose.yaml").includes(`#   ${text}\n`), text);
  const kept = "request>headers>Sec-Websocket-Protocol delete";
  for (const file of [relayCompose(domain), deployed("../sync-server/Caddyfile")]) assert.ok(file.includes(kept), "a browser's token stays out of the log");
  const site = relayCaddySite(domain).trim().split("\n").map((line) => line.trim());
  assert.ok(site.every((line) => deployed("beside-sync-server.yaml").includes(line)));
});

test("only a public domain name reaches the configuration", () => {
  assert.equal(relayDomain(" https://Relay.Example.com/ "), "relay.example.com");
  for (const bad of ["", "relay", "relay.example.com/path", "relay.example.com:8443", "192.168.1.5", "a b.example.com",
    'x".example.com', "-relay.example.com", "relay..example.com"]) assert.equal(relayDomain(bad), null, bad);
});

test("a browser has no home network to fall back on", () => {
  for (const host of ["relay.example.com", PUBLIC_RELAY]) for (const state of ["refused", "unreachable", "failed"] as const) {
    const line = relayLine({ host, state }, true);
    assert.equal(line.tone, "trouble");
    assert.doesNotMatch(line.text, /home network/, `${host} ${state}`);
  }
  assert.match(relayLine({ host: PUBLIC_RELAY, state: "unreachable" }, true).text, /nothing syncs here/);
  assert.equal(relayLine({ host: PUBLIC_RELAY, state: "connected" }, true).tone, "ok");
});

test("each state of the relay says what to do", () => {
  const host = "relay.example.com";
  assert.deepEqual(relayLine({ host, state: "connected" }), { tone: "ok", text: "Connected to relay.example.com" });
  assert.equal(relayLine({ host, state: "connecting" }).tone, "busy");
  for (const state of ["refused", "unreachable", "failed"] as const) assert.equal(relayLine({ host, state }).tone, "trouble");
  assert.doesNotMatch(relayLine({ host: PUBLIC_RELAY, state: "refused" }).text, /link|Print/, "the shared relay has no link");
  assert.match(relayLine({ host: null, state: "failed" }).text, /cannot be read/);
});
