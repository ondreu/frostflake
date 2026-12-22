// First visit over one shared, slow link (the worker's own requests included,
// which DevTools throttling leaves out): node web.mjs RUNS MBIT label=dist ...
import { createRequire } from "node:module"; import { createServer } from "node:http"; import { readFile, stat } from "node:fs/promises";
import { extname, join } from "node:path"; import { brotliCompressSync, constants } from "node:zlib";
const { chromium } = createRequire(process.env.PW ?? import.meta.url)("playwright");
const runs = Number(process.argv[2]), rate = Number(process.argv[3]) * 1e6 / 8; const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png" };
const cache = new Map(); let sent = 0, queue = [];
setInterval(() => { let left = rate / 100; for (let n = queue.length; n > 0 && left > 0; n = queue.length) { const share = Math.max(1, Math.floor(left / n)); for (const q of [...queue]) { const part = q.body.subarray(q.at, q.at + share); q.res.write(part); q.at += part.length; left -= part.length; sent += part.length; if (q.at >= q.body.length) { q.res.end(); queue.splice(queue.indexOf(q), 1); } } if (left < n) break; } }, 10);
const serve = (dist) => new Promise((done) => { const s = createServer(async (req, res) => { const p = join(dist, new URL(req.url, "http://x").pathname.replace(/\/$/, "/index.html"));
  if (!(await stat(p).catch(() => null))?.isFile()) return void res.writeHead(404).end();
  if (!cache.has(p)) { const raw = await readFile(p); cache.set(p, /\.(png|woff2?)$/.test(p) ? raw : brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } })); }
  const body = cache.get(p); setTimeout(() => { res.writeHead(200, { "content-type": types[extname(p)] ?? "application/octet-stream", "content-length": body.length, "cache-control": /index\.html|sw/.test(p) ? "no-cache" : "public, max-age=31536000", ...(/\.(png|woff2?)$/.test(p) ? {} : { "content-encoding": "br" }) }); queue.push({ body, at: 0, res }); }, 40); }); s.listen(0, "127.0.0.1", () => done(s)); });
const browser = await chromium.launch(); const out = {};
for (const arg of process.argv.slice(4)) { const [label, dist] = arg.split("="); out[label] = { server: await serve(dist), welcome: [], created: [], bytes: [], offline: [] }; }
for (let r = 0; r <= runs; r += 1) for (const [label, o] of Object.entries(out)) {
  sent = 0; queue = []; const ctx = await browser.newContext(); const page = await ctx.newPage(); const base = `http://localhost:${o.server.address().port}/`;
  const t = Date.now(); await page.goto(base, { waitUntil: "commit" }); await page.locator('button[aria-label="New notebook"]').waitFor({ timeout: 120000 }); const welcome = Date.now() - t, bytes = sent;
  await page.getByRole("button", { name: "New notebook" }).click(); await page.getByLabel("Name").fill("Probe"); const c = Date.now(); await page.getByRole("button", { name: "Create notebook" }).click();
  await page.waitForFunction(() => performance.getEntriesByName("ff:boot:done").length > 1 || document.querySelector('nav[aria-label="Files"] button[title], nav[data-objects-panel] button[data-object-row]'), null, { timeout: 120000 }); const created = Date.now() - c;
  const until = Date.now() + 120000; while (!(await page.evaluate(() => caches.has("frostflake-app-active")))) { if (Date.now() > until) throw new Error("no offline copy"); await new Promise((r) => setTimeout(r, 200)); } const offline = sent;
  await ctx.close(); if (r === 0) continue; o.welcome.push(welcome); o.created.push(created); o.bytes.push(bytes); o.offline.push(offline); console.log(r, label, welcome, created, bytes, offline);
}
for (const [label, o] of Object.entries(out)) { console.log(`RESULT web ${label}: first screen ${med(o.welcome)}ms after ${med(o.bytes)} bytes, notebook created in ${med(o.created)}ms, everything incl. offline copy ${med(o.offline)} bytes`); o.server.close(); }
await browser.close(); process.exit(0);
