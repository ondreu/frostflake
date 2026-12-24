import assert from "node:assert/strict";
import { test } from "node:test";
import { canRestore, passphraseFits, submitRestoreKit } from "../src/kit-restore.ts";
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
    words: " alpha  beta\n gamma\t delta ",
    passphrase: " a phrase with spaces ",
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [
    "http://localhost:9000", "", "Phone", null,
    { words: "alpha beta gamma delta", passphrase: " a phrase with spaces " },
  ]);
});

test("a kit without a passphrase sends an empty passphrase, not a flag", async () => {
  const calls: unknown[][] = [];
  await submitRestoreKit(host((...args) => calls.push(args)), {
    name: "Browser", address: "server", words: "one two", passphrase: "",
  });
  assert.deepEqual(calls[0][4], { words: "one two", passphrase: "" });
});

test("the words or the passphrase are enough, with a name and an address", () => {
  const fields = { name: "Phone", address: "server", words: "", passphrase: "" };
  assert.equal(canRestore(fields), false);
  assert.equal(canRestore({ ...fields, words: "one two" }), true);
  assert.equal(canRestore({ ...fields, passphrase: "a phrase" }), true);
  assert.equal(canRestore({ ...fields, passphrase: "a phrase", address: " " }), false);
});

test("a new passphrase is long enough or not set", () => {
  assert.equal(passphraseFits(""), true);
  assert.equal(passphraseFits("  "), true);
  assert.equal(passphraseFits("fifteen letters "), false);
  assert.equal(passphraseFits("sixteen letters!"), true);
});
