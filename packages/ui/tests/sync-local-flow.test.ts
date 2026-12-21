import assert from "node:assert/strict";
import { test } from "node:test";
import { t } from "../src/i18n.ts";
import {
  localSetupKey,
  localJoinKey,
  localExplainKey,
  localDesktopOnlyKey,
  localSyncLabels,
  pairingStatusText,
  type LocalPairingStatus,
} from "../src/sync-local-flow.ts";

test("local sync uses stable i18n keys and one plain English explanation", () => {
  assert.equal(localSetupKey, "sync.localSetup");
  assert.equal(localJoinKey, "sync.localJoin");
  assert.equal(localExplainKey, "sync.localExplain");
  assert.equal(localDesktopOnlyKey, "sync.localDesktopOnly");
  const labels = localSyncLabels(t, true);
  assert.equal(labels.setup, "Set up local network sync");
  assert.equal(labels.join, "Join over the local network");
  assert.equal(labels.explain,
    "Local sync sends your notes directly between your own devices over your network, encrypted end to end.");
  assert.equal(labels.webNote, null);
});

test("the browser offers a desktop-app note instead of a planned local option", () => {
  const labels = localSyncLabels(t, false);
  assert.equal(labels.setup, null);
  assert.equal(labels.join, null);
  assert.equal(labels.webNote,
    "To use your notes on your phone, set up a sync server here, then open the join link on your phone.");
  assert.doesNotMatch(labels.webNote ?? "", /desktop app|64-character/);
});

test("pairing states explain progress, result and plain failures", () => {
  const waiting: LocalPairingStatus = { state: "waiting", code: "123456", addresses: ["127.0.0.1:41000"], expires_at: 0 };
  const approve: LocalPairingStatus = { state: "approve", name: "Laptop", fingerprint: "0123456789abcdef" };
  const syncing: LocalPairingStatus = { state: "syncing", name: "Laptop" };
  const added: LocalPairingStatus = { state: "added", name: "Laptop" };
  const failed: LocalPairingStatus = { state: "failed", reason: "The pairing code expired. Request a new code." };
  assert.equal(pairingStatusText(waiting, t),
    "On your other device, open Settings → Sync → Join my other device, choose Join over the local network and type this code:");
  assert.equal(pairingStatusText(approve, t), "Add Laptop to your devices?");
  assert.equal(pairingStatusText(syncing, t), "Adding Laptop and sending it your notes…");
  assert.equal(pairingStatusText(added, t), "Laptop was added. It now syncs with your devices.");
  assert.equal(pairingStatusText(failed, t), "The pairing code expired. Request a new code.");
  assert.equal(pairingStatusText({ state: "ended" }, t), "The pairing code expired. Request a new code.");
});

test("no pairing status text repeats a code, fingerprint or key", () => {
  const status: LocalPairingStatus = {
    state: "waiting", code: "123456", addresses: ["127.0.0.1:41000"], expires_at: 0,
  };
  assert.doesNotMatch(pairingStatusText(status, t), /123456|41000/);
  const approve: LocalPairingStatus = { state: "approve", name: "Laptop", fingerprint: "0123456789abcdef" };
  assert.doesNotMatch(pairingStatusText(approve, t), /0123456789abcdef/);
});
