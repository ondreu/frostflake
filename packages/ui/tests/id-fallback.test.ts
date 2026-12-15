import assert from "node:assert/strict";
import { test } from "node:test";
import { newId } from "../src/id.ts";

test("newId falls back to getRandomValues when randomUUID is unavailable", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
  Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: undefined });
  const seen = new Set<string>();
  try {
    for (let index = 0; index < 32; index++) {
      const id = newId();
      assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        `expected an RFC 4122 v4 id, got ${JSON.stringify(id)}`);
      assert.ok(!seen.has(id), "ids must be unique");
      seen.add(id);
    }
  } finally {
    if (original) Object.defineProperty(globalThis.crypto, "randomUUID", original);
    else delete (globalThis.crypto as { randomUUID?: unknown }).randomUUID;
  }
});
