import assert from "node:assert/strict";
import { test } from "node:test";
import { createArtifactBridgeGuard } from "../src/hearth-bridge-guard.ts";
import { grantArtifactPermission, hasArtifactPermission, revokeArtifactPermission } from "../src/artifact-permissions.ts";
import type { NoteHost, VaultTask } from "../src/host.ts";

const task: VaultTask = {
  path: "Notes/Plan.md", revision: "r1", line: 2, start_byte: 10, end_byte: 30,
  status: "open", text: "Ship it", tags: [],
};

async function withStorage(run: () => Promise<void>) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  } });
  try { await run(); } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete (globalThis as { localStorage?: Storage }).localStorage;
  }
}

test("revoking the run grant stops a running card's bridge calls at once and tells it why", async () => {
  await withStorage(async () => {
    const vault = `bridge-guard-${Date.now()}`;
    const instance = "hearth:looping-card";
    const hash = "a".repeat(64);
    const host = { queryTasks: async () => ({ tasks: [task] }) } as unknown as NoteHost;
    grantArtifactPermission(vault, instance, "run", hash);
    grantArtifactPermission(vault, instance, "vault:query:tasks", hash);
    const guard = createArtifactBridgeGuard({
      vaultKey: vault, artifactId: instance, contentHash: () => hash,
      hasPermission: (capability) => hasArtifactPermission(vault, instance, capability, hash),
      host, maxRequests: 100,
    });
    assert.equal(guard.allowed(), true);
    const before = await guard.beforeRequest("query.tasks", false);
    assert.equal(before.ok, true);
    const reply = await guard.dispatch({ type: "query", name: "tasks", args: { query: "tasks" } }, { trustedGesture: false });
    assert.equal(reply.ok, true);
    revokeArtifactPermission(vault, instance, "run");
    assert.equal(guard.allowed(), false, "the next check must see the revocation immediately");
    const after = await guard.beforeRequest("query.tasks", false);
    assert.equal(after.ok, false);
    if (!after.ok) assert.match(after.error, /permission/i);
    const denied = await guard.dispatch({ type: "query", name: "tasks", args: { query: "tasks" } }, { trustedGesture: false });
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.match(denied.error, /permission/i);
    assert.equal(guard.reason(), "revoked");
  });
});

test("a card flooding the bridge is refused after its window budget without blocking other cards", async () => {
  await withStorage(async () => {
    const vault = `bridge-flood-${Date.now()}`;
    const instance = "hearth:flood-card";
    const hash = "b".repeat(64);
    const host = { queryTasks: async () => ({ tasks: [task] }) } as unknown as NoteHost;
    grantArtifactPermission(vault, instance, "run", hash);
    grantArtifactPermission(vault, instance, "vault:query:tasks", hash);
    const guard = createArtifactBridgeGuard({
      vaultKey: vault, artifactId: instance, contentHash: () => hash,
      hasPermission: (capability) => hasArtifactPermission(vault, instance, capability, hash),
      host, maxRequests: 3, windowMs: 60_000,
    });
    for (let index = 0; index < 3; index++) {
      const reply = await guard.dispatch({ type: "query", name: "tasks", args: { query: "tasks" } }, { trustedGesture: false });
      assert.equal(reply.ok, true, `request ${index + 1} inside the budget passes`);
    }
    const flooded = await guard.beforeRequest("query.tasks", false);
    assert.equal(flooded.ok, false);
    if (!flooded.ok) assert.match(flooded.error, /flood|too many/i);
    assert.equal(guard.reason(), "flooded");

    const other = createArtifactBridgeGuard({
      vaultKey: vault, artifactId: "hearth:calm-card", contentHash: () => hash,
      hasPermission: (capability) => capability === "run" || capability === "vault:query:tasks",
      host, maxRequests: 3, windowMs: 60_000,
    });
    grantArtifactPermission(vault, "hearth:calm-card", "run", hash);
    const calm = await other.dispatch({ type: "query", name: "tasks", args: { query: "tasks" } }, { trustedGesture: false });
    assert.equal(calm.ok, true, "one card's flood never blocks another card");
  });
});
