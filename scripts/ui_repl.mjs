// Command-driven Playwright REPL for exploratory UI walks on the built web app.
// Run under scripts/run_heavy.sh --exclusive --wait -- node scripts/ui_repl.mjs
// Env: UI_REPL_ROOT (checkout, default cwd), UI_REPL_DIR (command dir, default
// /tmp/ui-repl), UI_REPL_PORT (optional fixed port, default random),
// FROSTFLAKE_DATA_ROOT (playwright fallback path).
// Synthetic data only. Commands arrive as cmd.json, results as res.json.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";

const ROOT = resolve(process.env.UI_REPL_ROOT || process.cwd());
const OFFICE = process.env.UI_REPL_DIR || "/tmp/ui-repl";
const DIST = join(ROOT, "apps/web/dist");
const SHOTS = join(OFFICE, "shots");
await mkdir(SHOTS, { recursive: true });

const require = createRequire(join(ROOT, "apps/web/package.json"));
let playwright;
try { playwright = require("playwright"); }
catch {
  const dataRoot = process.env.FROSTFLAKE_DATA_ROOT ||
    "/var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake";
  playwright = await import(`${dataRoot}/tools/node-playwright/node_modules/playwright/index.mjs`);
}
const browserArg = process.argv.includes("--firefox") ? "firefox" : "chromium";
const browserType = playwright[browserArg];
assert.ok(browserType, `Unknown browser ${browserArg}`);

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".ico": "image/x-icon" };
const server = createServer(async (request, response) => {
  const route = new URL(request.url, "http://localhost").pathname;
  const path = join(DIST, route.replace(/\/$/, "/index.html"));
  if (!path.startsWith(DIST) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(Number(process.env.UI_REPL_PORT ?? 0), "127.0.0.1", done));
const APP_URL = `http://localhost:${server.address().port}/`;

const browser = await browserType.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
const page = await context.newPage();
const events = [];
page.on("pageerror", (e) => events.push(`pageerror: ${e.message}`));
page.on("console", (m) => { if (m.type() === "error") events.push(`console: ${m.text().slice(0, 300)}`); });
await page.goto(APP_URL);
await page.waitForTimeout(600);

async function dump() {
  return page.evaluate(() => {
    const t = (e) => (e.innerText ?? e.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 100);
    return {
      url: location.href, title: document.title,
      text: (document.body.innerText ?? "").slice(0, 10000),
      buttons: [...document.querySelectorAll("button")].map((b) => ({ txt: t(b), aria: b.getAttribute("aria-label"), title: b.title || "", disabled: !!b.disabled })),
      links: [...document.querySelectorAll("a")].map((a) => ({ txt: t(a), href: a.getAttribute("href") })).slice(0, 60),
      inputs: [...document.querySelectorAll("input,textarea,select")].map((i) => ({ tag: i.tagName, type: i.type ?? "", label: i.getAttribute("aria-label"), placeholder: i.placeholder ?? "", value: String(i.value ?? "").slice(0, 60), opts: i.tagName === "SELECT" ? [...i.options].map((o) => o.label).slice(0, 20) : undefined })),
      headings: [...document.querySelectorAll("h1,h2,h3")].map(t),
      dialogs: [...document.querySelectorAll("dialog,[role=dialog]")].map((d) => (d.innerText ?? "").slice(0, 2200)),
      alerts: [...document.querySelectorAll("[role=alert],.alert,.toast")].map(t),
      storageKeys: Object.keys(localStorage).slice(0, 30),
    };
  });
}

async function locate(spec) {
  const tries = [];
  if (spec.sel) tries.push(["sel", page.locator(spec.sel).first()]);
  if (spec.name) tries.push(["role-name", page.getByRole(spec.role ?? "button", { name: spec.name }).first()]);
  if (spec.label) tries.push(["label", page.getByLabel(spec.label).first()]);
  if (spec.placeholder) tries.push(["placeholder", page.getByPlaceholder(spec.placeholder).first()]);
  if (spec.text) tries.push(["text", page.getByText(spec.text, { exact: !!spec.exact }).first()]);
  for (const [kind, loc] of tries) {
    try { await loc.waitFor({ state: "visible", timeout: spec.timeout ?? 2500 }); return { kind, loc }; }
    catch { /* next strategy */ }
  }
  throw new Error(`no locator matched: ${JSON.stringify(spec)}`);
}

async function run(cmd) {
  const a = cmd.args ?? {};
  switch (cmd.action) {
    case "dump": return await dump();
    case "click": { const { kind, loc } = await locate(a); await loc.click({ timeout: 5000 }); await page.waitForTimeout(a.wait ?? 500); return { found: kind, ...await dump() }; }
    case "fill": { const { kind, loc } = await locate(a); await loc.fill(String(a.value ?? ""), { timeout: 5000 }); await page.waitForTimeout(200); return { found: kind, ...await dump() }; }
    case "press": { const target = a.sel ? page.locator(a.sel).first() : page.locator("body"); await target.press(a.key, { timeout: 5000 }); await page.waitForTimeout(300); return await dump(); }
    case "check": { const { kind, loc } = await locate(a); await loc.check({ timeout: 5000 }); await page.waitForTimeout(300); return { found: kind, ...await dump() }; }
    case "shot": { const name = String(a.name ?? "shot").replace(/[^a-zA-Z0-9_-]/g, "_"); const path = join(SHOTS, `${name}.png`); await page.screenshot({ path, fullPage: !!a.full, animations: "disabled" }); return { path, bytes: (await stat(path)).size, url: page.url() }; }
    case "viewport": { await page.setViewportSize({ width: a.w, height: a.h }); await page.waitForTimeout(400); return { viewport: { w: a.w, h: a.h }, ...await dump() }; }
    case "goto": { await page.goto(a.url ?? APP_URL); await page.waitForTimeout(600); return await dump(); }
    case "reload": { await page.reload(); await page.waitForTimeout(700); return await dump(); }
    case "eval": { return { value: await page.evaluate(a.expr) }; }
    case "store": { const value = await page.evaluate(async () => ({ keys: Object.keys(localStorage), spike: !!window.pkmSpike, files: window.pkmSpike?.store?.list ? await window.pkmSpike.store.list() : null })); return { value }; }
    case "wait": { await page.waitForTimeout(a.ms ?? 1000); return { waited: a.ms ?? 1000 }; }
    case "type": {
      const text = String(a.text ?? "");
      for (const ch of text) {
        if (ch === "\n") await page.keyboard.press("Enter");
        else await page.keyboard.type(ch);
        if (a.delay) await page.waitForTimeout(a.delay);
      }
      await page.waitForTimeout(a.wait ?? 400);
      return await dump();
    }

    case "events": { return { events }; }
    case "close": return { closing: true };
    default: throw new Error(`unknown action ${cmd.action}`);
  }
}

let lastId = 0;
console.log(`READY browser=${browserArg} url=${APP_URL}`);
for (;;) {
  await new Promise((r) => setTimeout(r, 250));
  let raw;
  try { raw = JSON.parse(await readFile(join(OFFICE, "cmd.json"), "utf8")); }
  catch { continue; }
  if (!raw || raw.id === lastId) continue;
  lastId = raw.id;
  let result;
  try { result = { id: lastId, ok: true, result: await run(raw) }; }
  catch (e) { result = { id: lastId, ok: false, error: String(e?.message ?? e), result: await dump().catch(() => ({})) }; }
  await writeFile(join(OFFICE, "res.json"), JSON.stringify(result));
  console.log(`CMD ${lastId} ${raw.action} ${raw.name ?? ""} -> ${result.ok ? "ok" : "ERR " + result.error}`);
  if (raw.action === "close") break;
}
await context.close();
await browser.close();
server.close();
console.log("DONE");
