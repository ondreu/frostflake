import assert from "node:assert/strict";
import { test } from "node:test";
import { ONLY_THIS, WAITING } from "../src/devices.ts";
import { syncMark } from "../src/sync-view.ts";
import { readVaultLook, rememberedLook, rememberLook, vaultLookText } from "../src/vault-look.ts";

test("the vault keeps its icon, and what another version wrote beside it", () => {
  const text = vaultLookText('{"version":1,"later":true}', { icon: "plant", color: "green" });
  assert.deepEqual(JSON.parse(text), { version: 1, later: true, icon: "plant", color: "green" });
  assert.deepEqual(readVaultLook(JSON.parse(text)), { icon: "plant", color: "green" });
  assert.deepEqual(JSON.parse(vaultLookText(text, {})), { version: 1, later: true }, "the letter again");
  assert.throws(() => vaultLookText("{broken", { icon: "plant" }), "nothing is saved over a file that cannot be read");
  assert.deepEqual(readVaultLook({ icon: "<svg>", color: "pink" }), {});
});

test("a device remembers the icons of vaults that are not open", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
  rememberLook("/a", { icon: "car" }, storage);
  rememberLook("/b", { icon: "gift" }, storage);
  rememberLook("/a", {}, storage);
  assert.deepEqual([rememberedLook("/a", storage), rememberedLook("/b", storage), rememberedLook(undefined, storage)], [{}, { icon: "gift" }, {}]);
});

test("sync is said by an icon and at most one word", () => {
  for (const sign of [
    { tone: "ok", label: "Synced" }, { tone: "ok", label: ONLY_THIS }, { tone: "busy", label: "Syncing…" }, { tone: "busy", label: WAITING },
    { tone: "trouble", label: "Offline, retrying in 5 s", state: "retrying" }, { tone: "trouble", label: "Sync problem" }, { tone: "trouble", label: "3 changes to review", review: true },
  ] as const) assert.match(syncMark(sign).word, /^\S{0,8}$/, sign.label);
  const icons = [syncMark({ tone: "ok", label: "Synced" }), syncMark({ tone: "busy", label: "Syncing…" }), syncMark({ tone: "trouble", label: "x" }), syncMark({ tone: "trouble", label: "x", review: true })].map(({ icon }) => icon);
  assert.equal(new Set(icons).size, 4, "the icon alone tells them apart");
});
