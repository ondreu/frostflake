import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allowedAsks, grantArtifactPermission, hasArtifactPermission, hasVaultArtifactPermission, isArtifactAskAgainOnChange,
  listArtifactPermissions, revokeArtifactPermission, setArtifactAskAgainOnChange,
  subscribeArtifactPermissions,
} from "../src/artifact-permissions.ts";

test("artifact grants are scoped by vault and instance, hash-aware, and revocable", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  } });
  try {
    const vault = `permission-test-${Date.now()}`;
    const otherVault = `${vault}-other`;
    const capability = "vault:query:tasks" as const;
    const hashA = "a".repeat(64);
    const hashB = "b".repeat(64);
    assert.equal(isArtifactAskAgainOnChange(vault), false);
    assert.equal(grantArtifactPermission(vault, "Notes/a.md#artifact:a", capability, hashA), true);
    assert.equal(grantArtifactPermission(vault, "Notes/a.md#artifact:b", capability, "hash"), false);
    assert.equal(hasArtifactPermission(vault, "Notes/a.md#artifact:a", capability, hashB), true);
    assert.equal(hasArtifactPermission(vault, "Notes/a.md#artifact:b", capability, hashA), false);
    assert.equal(hasArtifactPermission(otherVault, "Notes/a.md#artifact:a", capability, hashA), false);

    const notifications: number[] = [];
    const unsubscribe = subscribeArtifactPermissions(() => notifications.push(1));
    assert.equal(setArtifactAskAgainOnChange(vault, true), true);
    assert.equal(isArtifactAskAgainOnChange(vault), true);
    assert.equal(hasArtifactPermission(vault, "Notes/a.md#artifact:a", capability, hashA), true);
    assert.equal(hasArtifactPermission(vault, "Notes/a.md#artifact:a", capability, hashB), false);
    assert.deepEqual(notifications, [1]);
    assert.equal(revokeArtifactPermission(vault, "Notes/a.md#artifact:a", capability), true);
    assert.equal(hasArtifactPermission(vault, "Notes/a.md#artifact:a", capability, hashA), false);
    assert.equal(listArtifactPermissions(vault).length, 0);
    unsubscribe();
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});

test("network grants accept only a single exact host", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  } });
  try {
    const vault = `network-test-${Date.now()}`;
    const hash = "c".repeat(64);
    assert.equal(grantArtifactPermission(vault, "home:card-1", "network:api.example.test", hash), true);
    assert.equal(grantArtifactPermission(vault, "home:card-1", "network:*.example.test" as never, hash), false);
    assert.equal(grantArtifactPermission(vault, "home:card-1", "network:https://api.example.test" as never, hash), false);
    assert.equal(listArtifactPermissions(vault).length, 1);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});

test("Hearth bridge permissions are individually named and revocable", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  } });
  try {
    const vault = `hearth-permission-test-${Date.now()}`;
    const hash = "d".repeat(64);
    const grants = [
      "vault:query:frequent-notes", "vault:query:pinned-notes", "vault:query:selected-note", "vault:query:daily-note",
      "vault:action:open-note", "vault:action:open-daily", "vault:action:create-daily", "vault:action:capture-inbox", "vault:action:open-tasks",
    ] as const;
    for (const capability of grants) {
      assert.equal(grantArtifactPermission(vault, "home:card-1", capability, hash), true);
      assert.equal(hasArtifactPermission(vault, "home:card-1", capability, hash), true);
    }
    assert.equal(listArtifactPermissions(vault).length, grants.length);
    assert.equal(revokeArtifactPermission(vault, "home:card-1", "vault:action:capture-inbox"), true);
    assert.equal(hasArtifactPermission(vault, "home:card-1", "vault:action:capture-inbox", hash), false);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});
test("vault capability grants are bound to code hash and scope digest", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  } });
  try {
    const vault = `vault-scope-test-${Date.now()}`;
    const artifact = "hearth:habit-1";
    const capability = "vault:action:set-daily-property" as const;
    const hash = "e".repeat(64), otherHash = "f".repeat(64);
    const digest = "1".repeat(64), otherDigest = "2".repeat(64);
    assert.equal(grantArtifactPermission(vault, artifact, capability, hash, digest), true);
    assert.equal(grantArtifactPermission(vault, artifact, "vault:action:set-daily-property/../../", hash, digest), false);
    assert.equal(hasVaultArtifactPermission(vault, artifact, capability, hash, digest), true);
    assert.equal(hasVaultArtifactPermission(vault, artifact, capability, otherHash, digest), false);
    assert.equal(hasVaultArtifactPermission(vault, artifact, capability, hash, otherDigest), false);
    assert.equal(hasVaultArtifactPermission(vault, artifact, "vault:query:tasks", hash, digest), false);
    // Legacy grants keep their previous ask-again behavior.
    assert.equal(hasArtifactPermission(vault, artifact, capability, otherHash), true);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});

test("what a page asked for when it was let run is kept with that permission, and never makes one", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value),
  } });
  try {
    const vault = `asks-${Date.now()}`, page = "Trips.artifact.html", hash = "a".repeat(64);
    assert.equal(allowedAsks(vault, page), null);
    grantArtifactPermission(vault, page, "vault:query:search", hash);
    assert.equal(allowedAsks(vault, page), null, "a grant without Run is not a page that may run");
    grantArtifactPermission(vault, page, "run", hash);
    assert.deepEqual(allowedAsks(vault, page), { asks: ["query.search"], contentHash: hash, known: false });
    grantArtifactPermission(vault, page, "run", hash, undefined, undefined, ["query.tasks"]);
    assert.deepEqual(allowedAsks(vault, page), { asks: ["query.tasks", "query.search"], contentHash: hash, known: true });
    assert.equal(hasArtifactPermission(vault, page, "vault:query:tasks", hash), false, "asked for is not granted");
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous); else delete (globalThis as any).localStorage;
  }
});

test("a card that may add lines to one note may add them to no other", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  } });
  try {
    const hash = "a".repeat(64), plan = "vault:action:append-note:Garden/Plan.md" as const;
    grantArtifactPermission("v", "card", "run", hash, undefined, undefined, []);
    assert.equal(grantArtifactPermission("v", "card", plan, hash), true);
    assert.equal(hasArtifactPermission("v", "card", plan, hash), true);
    assert.equal(hasArtifactPermission("v", "card", "vault:action:append-note:Garden/Other.md", hash), false);
    assert.equal(hasArtifactPermission("v", "other card", plan, hash), false);
    assert.deepEqual(allowedAsks("v", "card")?.asks, ["action.append-note"]);
    for (const path of ["", "*", "Plan", ".obsidian/a.md", "a/../b.md", "/a.md", "a\\b.md", "a\n.md"])
      assert.equal(grantArtifactPermission("v", "card", `vault:action:append-note:${path}`, hash), false, path);
    assert.equal(revokeArtifactPermission("v", "card", plan), true);
    assert.equal(hasArtifactPermission("v", "card", plan, hash), false);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("the vault is allowed for the code the user saw, whatever the setting, and can be taken back", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  } });
  try {
    const hash = "a".repeat(64), changed = "b".repeat(64);
    assert.equal(grantArtifactPermission("v", "page", "vault:change", hash), true);
    assert.equal(hasArtifactPermission("v", "page", "vault:change", hash), true);
    assert.equal(hasArtifactPermission("v", "page", "vault:read", hash), true, "who may change may read");
    for (const access of ["vault:change", "vault:read"] as const) assert.equal(hasArtifactPermission("v", "page", access, changed), false);
    assert.equal(hasArtifactPermission("v", "other", "vault:read", hash), false);
    assert.equal(grantArtifactPermission("v", "reader", "vault:read", hash), true);
    assert.equal(hasArtifactPermission("v", "reader", "vault:change", hash), false);
    assert.equal(revokeArtifactPermission("v", "page", "vault:change"), true);
    assert.equal(hasArtifactPermission("v", "page", "vault:read", hash), false);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
