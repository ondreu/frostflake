#!/usr/bin/env node
// Fails when a package is larger than its limit in scripts/size_limits.json.
// check.yml runs it on the release Linux binary and the built web app of every
// pull request; nightly.yml runs it on every package before it is published.
//
//   node scripts/size_limits.mjs NAME=PATH [NAME=PATH ...]
//
// NAME is a key of size_limits.json. `download` is the file as it is fetched;
// for a folder (the web app) every file compressed with Brotli, which is what
// the offline copy costs. `installed` is what it takes on the device: the
// unpacked folder, and for an APK the file plus the native libraries that
// Android unpacks next to it when they are stored compressed.
import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants } from "node:zlib";

/** Bytes of native libraries unpacked at install, from the text of `unzip -v`. */
export function unpackedLibraries(listing) {
  let bytes = 0;
  for (const line of listing.split("\n")) {
    const entry = /^\s*(\d+)\s+(\S+)\s+\d+\s.*\slib\/[^/]+\/[^/]+\.so$/.exec(line);
    if (entry && entry[2] !== "Stored") bytes += Number(entry[1]);
  }
  return bytes;
}

/** One line per measured value, and whether any is over its limit or has none. */
export function compare(name, sizes, limits) {
  const rows = [];
  for (const [kind, limit] of Object.entries(limits)) {
    const size = sizes[kind];
    if (!Number.isFinite(size)) throw new Error(`${name}: ${kind} was not measured`);
    rows.push({ name, kind, size, limit, over: size > limit });
  }
  if (rows.length === 0) throw new Error(`${name}: no limits`);
  return rows;
}

function folder(path) {
  const sizes = { download: 0, installed: 0 };
  for (const entry of readdirSync(path, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const bytes = readFileSync(join(entry.parentPath, entry.name));
    sizes.installed += bytes.length;
    sizes.download += Math.min(bytes.length, brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }).length);
  }
  return sizes;
}

export function measure(path) {
  const info = statSync(path);
  if (info.isDirectory()) return folder(path);
  if (!path.endsWith(".apk")) return { download: info.size };
  const listing = execFileSync("unzip", ["-v", path], { encoding: "utf8", maxBuffer: 1 << 26 });
  return { download: info.size, installed: info.size + unpackedLibraries(listing) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const limits = JSON.parse(readFileSync(new URL("size_limits.json", import.meta.url), "utf8"));
  const packages = process.argv.slice(2).map((arg) => [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]);
  if (packages.length === 0) throw new Error("no packages given");
  const rows = packages.flatMap(([name, path]) => {
    if (!limits[name]) throw new Error(`${name} has no entry in size_limits.json`);
    return compare(name, measure(path), limits[name]);
  });
  const mb = (bytes) => (bytes / 1e6).toFixed(1);
  const report = ["| Package | Size | MB | Limit (MB) | |", "| --- | --- | ---: | ---: | --- |",
    ...rows.map((row) => `| ${row.name} | ${row.kind} | ${mb(row.size)} | ${mb(row.limit)} | ${row.over ? "**over**" : "ok"} |`)].join("\n");
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
  if (rows.some((row) => row.over)) {
    console.error("A package is over its size limit. Find what grew first (docs/nightly.md, Size). If the growth is wanted, raise the limit in scripts/size_limits.json and say why in the commit.");
    process.exit(1);
  }
}
