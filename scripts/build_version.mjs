#!/usr/bin/env node
// The version of a release build. It always grows: `major.minor` comes from
// tauri.conf.json, the last number counts the commits up to the one that is
// built, and Android's version code follows the same count. Needs the whole
// history (`fetch-depth: 0`), and refuses to guess without it.
//
//   node scripts/build_version.mjs [nightly|beta|stable]
//
// Prints lines for $GITHUB_ENV or $GITHUB_OUTPUT: FROSTFLAKE_VERSION and
// FROSTFLAKE_CHANNEL, which the build reads, and FROSTFLAKE_CONFIG for
// `tauri build --config`.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The builds before this scheme all had the version code 1000. */
const FIRST_CODE = 10_000;

export function versionFor(base, count) {
  if (!/^\d+\.\d+\.\d+$/.test(base)) throw new Error(`not a version: ${base}`);
  if (!Number.isInteger(count) || count < 1) throw new Error(`not a number of commits: ${count}`);
  // Android's limit is 2,100,000,000; Windows' is 65,535 for each part.
  if (count > 65_535) throw new Error("the last part of the version no longer fits: raise the minor version");
  const [major, minor] = base.split(".");
  return { version: `${major}.${minor}.${count}`, code: FIRST_CODE + count };
}

function main() {
  const channel = process.argv[2] || "nightly";
  if (!["nightly", "beta", "stable"].includes(channel)) throw new Error(`no such channel: ${channel}`);
  const cwd = fileURLToPath(new URL("..", import.meta.url));
  const git = (...args) => execFileSync("git", args, { cwd }).toString().trim();
  if (git("rev-parse", "--is-shallow-repository") !== "false") throw new Error("the history is not here: check out with fetch-depth: 0");
  const base = JSON.parse(readFileSync(new URL("../apps/desktop/src-tauri/tauri.conf.json", import.meta.url), "utf8")).version;
  const { version, code } = versionFor(base, Number(git("rev-list", "--count", "HEAD")));
  console.log(`FROSTFLAKE_VERSION=${version}`);
  console.log(`FROSTFLAKE_CHANNEL=${channel}`);
  console.log(`FROSTFLAKE_CONFIG=${JSON.stringify({ version, bundle: { android: { versionCode: code } } })}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(`build_version: ${error.message}`); process.exit(1); }
}
