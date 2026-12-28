import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./ts-transform-loader.mjs", import.meta.url).href, import.meta.url);
const { hideRelayTokens, relaySocket } = await import("../src/mesh-socket.ts");
const { freeName } = await import("../src/mesh-join.ts");
const { codeError, relayProblem } = await import("../src/mesh-words.ts");

const token = "ab".repeat(32);

test("the relay's token never stands in an address", () => {
  const [address, protocols] = relaySocket(`wss://relay.example.com:8443/relay?token=${token}`, ["iroh-relay-v2", "iroh-relay-v1"]);
  assert.equal(address, "wss://relay.example.com:8443/relay");
  assert.deepEqual(protocols, ["iroh-relay-v2", "iroh-relay-v1", `frostflake-token.${token}`]);
  const [open, offered] = relaySocket(`wss://relay.frostflake.dev/relay?token=${"0".repeat(64)}`, "iroh-relay-v2");
  assert.deepEqual([open, offered], ["wss://relay.frostflake.dev/relay", ["iroh-relay-v2"]], "the open relay gets none");

  const opened: unknown[] = [];
  const scope = { WebSocket: class { constructor(...args: unknown[]) { opened.push(...args); } } as unknown as typeof WebSocket };
  hideRelayTokens(scope);
  new scope.WebSocket(`wss://relay.example.com/relay?token=${token}`, ["iroh-relay-v2"]);
  assert.ok(!String(opened[0]).includes(token));
});

test("a joined notebook gets a name no other has", () => {
  const list = (...names: string[]) => ({ list: () => names.map((name) => ({ name })) }) as unknown as Parameters<typeof freeName>[0];
  assert.equal(freeName(list(), " Garden "), "Garden");
  assert.equal(freeName(list("Garden", "Garden 2"), "Garden"), "Garden 3");
  assert.equal(freeName(list(), ""), "Notes");
});

test("a relay that does not work is named with its port, and never with its token", () => {
  assert.match(relayProblem("relay_unreachable:relay.example.com:8443"), /No relay answered at relay\.example\.com:8443\./);
  assert.match(relayProblem("relay_refused:relay.example.com"), /did not accept the link/);
  assert.match(relayProblem("relay_refused:relay.frostflake.dev"), /does not answer or is full/);
});
