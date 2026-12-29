// The version of a release build, and the file that announces it to installed
// apps. The keys are made here, for each run.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { versionFor } from "../build_version.mjs";
import { manifestOf, newer, platformOf } from "../updates_manifest.mjs";

const b64 = (...parts) => Buffer.concat(parts.map((part) => Buffer.from(part))).toString("base64");

/** Keys and signatures in the shape of `tauri signer`. */
function signer() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519"), id = randomBytes(8);
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return {
    key: b64(`untrusted comment: minisign public key\n${b64("Ed", id, raw)}\n`),
    sign(bytes, version, name = "file") {
      const own = sign(null, createHash("blake2b512").update(bytes).digest(), privateKey);
      const comment = `timestamp:1\tfile:${name}${version ? `\tversion:${version}` : ""}`;
      return b64(`untrusted comment: signature\n${b64("ED", id, own)}\ntrusted comment: ${comment}\n${b64(sign(null, Buffer.concat([own, Buffer.from(comment)]), privateKey))}\n`);
    },
  };
}

function release(t, files) {
  const folder = mkdtempSync(join(tmpdir(), "ff-updates-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(folder, name), bytes);
  return folder;
}
const URL = "https://example.org/releases/download/nightly";
const APP = "frostflake-nightly-abc1234-x86_64.AppImage";

test("every commit makes the version and the version code grow", () => {
  assert.deepEqual(versionFor("0.1.0", 3732), { version: "0.1.3732", code: 13732 });
  const before = versionFor("0.1.0", 9), after = versionFor("0.1.0", 10);
  assert.ok(newer(after.version, before.version) && after.code > before.code);
  assert.ok(versionFor("0.1.0", 1).code > 1000, "older than the APKs people already have");
  assert.throws(() => versionFor("0.1.0", 0));
  assert.throws(() => versionFor("0.1.0", NaN));
  assert.throws(() => versionFor("0.1.0", 70_000), /minor version/);
});

test("the manifest names each package an app can take, and nothing else", (t) => {
  const { key, sign } = signer(), files = {};
  for (const name of [APP, "f-x86_64-setup.exe", "f-aarch64.apk", "f-x86_64.apk"]) { files[name] = name; files[`${name}.sig`] = sign(name, "0.1.9", name); }
  files["f-x86_64.deb"] = files["f-x86_64.flatpak"] = files["f-web.zip"] = "x";
  const made = manifestOf({ folder: release(t, files), version: "0.1.9", url: URL, key, notes: "- One\n", previous: { version: "0.1.8" } });
  assert.deepEqual(Object.keys(made.platforms).sort(), ["android-aarch64", "android-x86_64", "linux-x86_64-appimage", "windows-x86_64-nsis"]);
  assert.equal(made.platforms["linux-x86_64-appimage"].url, `${URL}/${APP}`);
  assert.equal(made.notes, "- One");
  assert.equal(platformOf("f-x86_64.deb"), null);
});

test("a release that the apps would refuse is never announced", (t) => {
  const { key, sign } = signer();
  const make = (files, more = {}) => manifestOf({ folder: release(t, files), version: "0.1.9", url: URL, key, notes: "", previous: null, ...more });
  const good = { [APP]: "app", [`${APP}.sig`]: sign("app", "0.1.9", APP) };
  assert.equal(make(good).version, "0.1.9");
  assert.throws(() => make({ [APP]: "app" }), /is not signed/);
  assert.throws(() => make({ ...good, [APP]: "changed" }), /not for this file/);
  assert.throws(() => make({ ...good, [`${APP}.sig`]: signer().sign("app", "0.1.9", APP) }), /another key/);
  assert.throws(() => make({ ...good, [`${APP}.sig`]: sign("app", "0.1.8", APP) }), /not for version 0\.1\.9/);
  assert.throws(() => make({ ...good, [`${APP}.sig`]: sign("app") }), /--app-version/);
  assert.throws(() => make({ ...good, [`${APP}.sig`]: sign("app", "0.1.9", "f-aarch64.apk") }), /names another file/);
  assert.throws(() => make(good, { previous: { version: "0.1.10" } }), /older than the published 0\.1\.10/);
  assert.equal(make(good, { previous: { version: "0.1.9" } }).version, "0.1.9", "the same build may be published again");
  assert.throws(() => make({}), /no package/);
});
