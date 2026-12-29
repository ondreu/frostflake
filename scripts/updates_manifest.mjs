#!/usr/bin/env node
// Writes `latest.json`, the file in a release that installed apps read
// (docs/updates.md). Each package needs its `.sig` beside it, made by
// `tauri signer sign`. Every signature is checked against the public key that
// is built into the app, so a wrong key stops the release and not the users.
//
//   node scripts/updates_manifest.mjs --assets DIR --version V --url BASE
//     --key updates.pub --notes FILE --out latest.json [--previous latest.json]
import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** What an app asks for, by the end of the package's name. */
const PLATFORMS = [
  [/-x86_64\.AppImage$/, "linux-x86_64-appimage"],
  [/-x86_64-setup\.exe$/, "windows-x86_64-nsis"],
  [/-aarch64\.apk$/, "android-aarch64"],
  [/-x86_64\.apk$/, "android-x86_64"],
];
export const platformOf = (name) => PLATFORMS.find(([end]) => end.test(name))?.[1] ?? null;

const lines = (base64) => Buffer.from(base64.trim(), "base64").toString("utf8").split(/\r?\n/);

/** Throws unless `signature` (a `.sig` file) is for these bytes, by this key, and names this version and file. */
export function checkSignature(bytes, signature, key, version, name) {
  const open = Buffer.from(lines(key)[1] ?? "", "base64");
  if (open.length !== 42) throw new Error("the public key is not one that `tauri signer generate` makes");
  const publicKey = createPublicKey({
    // An Ed25519 key in the form Node reads.
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), open.subarray(10)]), format: "der", type: "spki",
  });
  const [, made = "", comment = "", seal = ""] = lines(signature);
  const signed = Buffer.from(made, "base64");
  if (signed.length !== 74 || signed.subarray(0, 2).toString() !== "ED") throw new Error("the signature is not one that `tauri signer sign` makes");
  if (!signed.subarray(2, 10).equals(open.subarray(2, 10))) throw new Error("the signature is by another key than the public key in the app");
  const own = signed.subarray(10);
  if (!verify(null, createHash("blake2b512").update(bytes).digest(), publicKey, own)) throw new Error("the signature is not for this file");
  const trusted = comment.replace(/^trusted comment: /, "");
  if (!verify(null, Buffer.concat([own, Buffer.from(trusted)]), publicKey, Buffer.from(seal, "base64"))) throw new Error("the signature's comment was changed");
  if (!trusted.split("\t").includes(`version:${version}`)) throw new Error(`the signature is not for version ${version}: sign with --app-version`);
  // By this name an app knows that the package is for its kind of computer.
  if (!trusted.split("\t").includes(`file:${name}`)) throw new Error("the signature names another file");
}

export function newer(one, other) {
  const a = one.split(".").map(Number), b = other.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

export function manifestOf({ folder, version, url, key, notes, previous, now = new Date() }) {
  if (previous && !newer(version, previous.version) && version !== previous.version) throw new Error(`version ${version} is older than the published ${previous.version}: installed apps would never take it`);
  const platforms = {};
  for (const name of readdirSync(folder).sort()) {
    const platform = platformOf(name);
    if (!platform) continue;
    const file = join(folder, name);
    if (!existsSync(`${file}.sig`)) throw new Error(`${name} is not signed`);
    const signature = readFileSync(`${file}.sig`, "utf8").trim();
    try { checkSignature(readFileSync(file), signature, key, version, name); }
    catch (error) { throw new Error(`${name}: ${error.message}`); }
    platforms[platform] = { signature, url: `${url.replace(/\/$/, "")}/${encodeURIComponent(name)}` };
  }
  if (!Object.keys(platforms).length) throw new Error("no package to announce");
  return { version, notes: notes.trim(), pub_date: now.toISOString(), platforms };
}

function main() {
  const { values: v } = parseArgs({ options: Object.fromEntries(["assets", "version", "url", "key", "notes", "out", "previous"].map((name) => [name, { type: "string" }])) });
  const manifest = manifestOf({
    folder: v.assets, version: v.version, url: v.url, key: readFileSync(v.key, "utf8"), notes: readFileSync(v.notes, "utf8"),
    previous: v.previous ? JSON.parse(readFileSync(v.previous, "utf8")) : null,
  });
  writeFileSync(v.out, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`${v.out}: version ${manifest.version} for ${Object.keys(manifest.platforms).join(", ")}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(`updates_manifest: ${error.message}`); process.exit(1); }
}
