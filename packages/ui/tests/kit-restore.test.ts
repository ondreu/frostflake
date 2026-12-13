import assert from "node:assert/strict";
import { test } from "node:test";
import { t } from "../src/i18n.ts";
import { kitRestoreError, submitRestoreKit } from "../src/kit-restore.ts";
import type { SyncSetupHost } from "../src/sync-setup.tsx";

function host(recorder: (...args: unknown[]) => void): SyncSetupHost {
  return {
    serverSetup: (...args: unknown[]) => {
      recorder(...args);
      return Promise.resolve();
    },
  } as unknown as SyncSetupHost;
}

test("the restore screen sends words and an optional passphrase to the host", async () => {
  const calls: unknown[][] = [];
  await submitRestoreKit(host((...args) => calls.push(args)), {
    name: "Phone",
    address: " http://localhost:9000 ",
    code: " 123456 ",
    words: " alpha  beta\n gamma\t delta ",
    passphrase: " a phrase with spaces ",
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [
    "http://localhost:9000", "123456", "Phone", null,
    { words: "alpha beta gamma delta", passphrase: " a phrase with spaces " },
  ]);
});

test("a kit without a passphrase sends an empty passphrase, not a flag", async () => {
  const calls: unknown[][] = [];
  await submitRestoreKit(host((...args) => calls.push(args)), {
    name: "Browser", address: "server", code: "code", words: "one two", passphrase: "",
  });
  assert.deepEqual(calls[0][4], { words: "one two", passphrase: "" });
});

test("the wrong-passphrase answer names neither words nor passphrase alone", () => {
  assert.equal(kitRestoreError, "The words or passphrase do not match. Check both and try again.");
  assert.ok(kitRestoreError.includes(t("sync.restore.wrong", kitRestoreError)));
  assert.doesNotMatch(kitRestoreError, /invalid|argon|bip39|panic|error code/i);
});
