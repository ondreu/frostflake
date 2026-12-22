#!/usr/bin/env node
// Checks the built sw-manifest.json against the repo's hosting headers:
// every URL the offline worker would precache must be served (200) and none
// of those responses may carry Clear-Site-Data. The headers come from
// deploy/web/Caddyfile, the file the static host serves with, and a control
// request to the signed-out page must observe Clear-Site-Data so a pass is
// not vacuous. The real risk: a session-origin header on the local-first
// origin wipes localStorage and every notebook in OPFS when the worker
// precaches the page.
//
//   node scripts/web_sw_manifest_headers.mjs [distDir]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Minimal Caddyfile header reader: global `header { ... }` lines and `header /path Name value`. */
export function parseCaddyHeaders(text) {
  const global = {};
  const byPath = new Map();
  const unquote = (raw) => {
    const value = raw.trim().replace(/^"(.*)"$/s, "$1");
    return value.replace(/\\"/g, '"');
  };
  let inBlock = false;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (!inBlock && /^header\s*\{\s*$/.test(trimmed)) { inBlock = true; continue; }
    if (inBlock) {
      if (trimmed === "}") { inBlock = false; continue; }
      const m = /^([A-Za-z][\w-]*)\s+(.+)$/.exec(trimmed);
      if (m) global[m[1].toLowerCase()] = unquote(m[2]);
      continue;
    }
    if (!trimmed.startsWith("header ")) continue;
    const rest = trimmed.slice("header ".length).trim();
    if (rest.startsWith("/")) {
      const m = /^(\/\S+)\s+([A-Za-z][\w-]*)\s+(.+)$/.exec(rest);
      if (!m) continue;
      const path = m[1];
      const header = m[2].toLowerCase();
      const value = unquote(m[3]);
      const current = byPath.get(path) ?? {};
      current[header] = value;
      byPath.set(path, current);
    } else {
      const m = /^([A-Za-z][\w-]*)\s+(.+)$/.exec(rest);
      if (m) global[m[1].toLowerCase()] = unquote(m[2]);
    }
  }
  return { global, byPath };
}

/** Headers for one request path under the repo's Caddyfile rules. */
export function headersForPath(rules, pathname, type = "application/octet-stream") {
  const headers = { "content-type": type, ...rules.global };
  const matched = rules.byPath.get(pathname);
  if (matched) Object.assign(headers, matched);
  return headers;
}

const types = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml",
  ".png": "image/png", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json",
};

export async function checkManifest(dist, caddyfile = join(root, "deploy/web/Caddyfile")) {
  const manifest = JSON.parse(await readFile(join(dist, "sw-manifest.json"), "utf8"));
  assert.ok(Array.isArray(manifest.urls) && manifest.urls.length > 0, "sw-manifest.json must list the precached URLs");
  const deferred = manifest.onDemand ?? [];
  const excelChunks = (await readFile(join(dist, "index.html"), "utf8")).match(/assets\/(?:exceljs\.min|grid-excel)-[\w-]+\.js/g) ?? [];
  assert.deepEqual(excelChunks, [], "the HTML must not preload Excel");
  assert.ok(deferred.every((path) => !manifest.urls.includes(path)), "optional scripts stay out of precache");
  const assets = await readdir(join(dist, "assets")).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
  const excelAssets = assets.filter((name) => /^(?:exceljs\.min|grid-excel)-[\w-]+\.js$/.test(name)).map((name) => `assets/${name}`);
  for (const asset of excelAssets) assert.ok(deferred.includes(asset), `${asset} must be listed only for on-demand loading`);
  const caddyText = await readFile(caddyfile, "utf8");
  const rules = parseCaddyHeaders(caddyText);
  assert.ok(rules.byPath.get("/signed-out.html")?.["clear-site-data"], "the Caddyfile control must keep Clear-Site-Data on /signed-out.html");
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    const file = resolve(dist, `.${pathname === "/" ? "/index.html" : pathname}`);
    const headers = headersForPath(rules, pathname, types[extname(file)] ?? "application/octet-stream");
    if (!file.startsWith(`${resolve(dist)}${sep}`) || !(await stat(file).catch(() => null))?.isFile()) {
      response.writeHead(404, headers).end();
      return;
    }
    response.writeHead(200, headers);
    createReadStream(file).pipe(response);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const url of [...manifest.urls, ...deferred]) {
      const pathname = `/${String(url).replace(/^\.?\//, "")}`;
      assert.notEqual(pathname, "/signed-out.html", "the offline shell must never precache the signed-out page");
      const response = await fetch(`${base}${pathname}`);
      await response.arrayBuffer();
      assert.equal(response.status, 200, `${pathname} must be served to the offline worker`);
      assert.equal(response.headers.get("clear-site-data"), null, `${pathname} must not carry Clear-Site-Data`);
      const rulesForPath = rules.byPath.get(pathname);
      assert.equal(rulesForPath?.["clear-site-data"], undefined, `the hosting rules must not add Clear-Site-Data to ${pathname}`);
    }
    const control = await fetch(`${base}/signed-out.html`);
    await control.arrayBuffer();
    assert.ok(control.headers.get("clear-site-data"), "control: the static server must deliver Clear-Site-Data on /signed-out.html");
    console.log(`web sw-manifest: ${manifest.urls.length} precached URLs carry no Clear-Site-Data (control wipe header seen on /signed-out.html)`);
  } finally {
    await new Promise((done) => server.close(done));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const dist = resolve(process.argv[2] ?? join(root, "apps/web/dist"));
  await checkManifest(dist);
}
