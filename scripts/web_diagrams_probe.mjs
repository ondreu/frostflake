#!/usr/bin/env node
// The Mermaid editor on a synthetic vault in the built web app: applying a
// hand-edited source changes only that diagram's bytes, also with accented
// text, emoji and CRLF. Desktop 1440x900 and phone 412x915, light and dark;
// screenshots go to test-results/diagrams-probe/. Synthetic files only.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_diagrams_probe.mjs [--store indexeddb]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: { browser: { type: "string", default: "chromium" }, store: { type: "string", default: "opfs" } },
});
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const evidence = join(root, "test-results", "diagrams-probe");
await mkdir(evidence, { recursive: true });
const browserType = createRequire(join(root, "apps/web/package.json"))("playwright")[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=${options.store}`;
const browser = await browserType.launch({ headless: true });
const failures = [];
async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(`${name}: ${error.message ?? error}`); console.error(`FAIL ${name}: ${error.stack ?? error}`); }
}

const other = "```mermaid\nsequenceDiagram\n  Pumpa->>Ventil: otevři\n```\n";
const notes = {
  "Accents.md": `# Čerpadlo 🚰\n\n\`\`\`mermaid\nflowchart LR\n  A[Čerpadlo šířka 😀] --> B[Konec]\n  %% poznámka\n\`\`\`\n\nZa diagramem: žluťoučký.\n\n${other}`,
  "Windows.md": "# Šroub\r\n\r\n```mermaid\r\nflowchart LR\r\n  A[Šroub] --> B[Konec]\r\n  B --> C\r\n```\r\n\r\nZa diagramem.\r\n",
};
const read = (page, path) => page.evaluate(async (at) => {
  const found = await window.pkmSpike.store.read(at);
  // The byte-order mark and invalid bytes must not be hidden by the decoder.
  return found ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(found.bytes) : null;
}, path);

async function openEditor(page, path, phone) {
  const dock = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
  if (phone && await dock.count()) await dock.click();
  await page.locator(`[data-explorer-note="${path}"]`).click();
  const figure = page.locator("figure.mermaid").first();
  await figure.locator("svg.pele").waitFor({ timeout: 20000 });
  await figure.hover();
  await figure.locator(".diagram-options summary").click();
  await figure.locator("[data-mermaid-visual]").click();
  await page.locator(".mermaid-editor").waitFor();
}

async function run(phone, dark) {
  const name = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`;
  const page = await browser.newPage({
    viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 },
    colorScheme: dark ? "dark" : "light",
  });
  page.on("pageerror", (error) => failures.push(`${name}: page error: ${error.message}`));
  await page.route((address) => !address.href.startsWith("http://127.0.0.1"), (route) => route.abort());
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.evaluate(async (files) => {
    for (const [path, source] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(source));
  }, notes);
  for (const [path, source] of Object.entries(notes)) {
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
    await check(`${name}: applying source in ${path} changes only the edited word`, async () => {
      await openEditor(page, path, phone);
      await page.locator('[data-mermaid-mode="source"]').click();
      const field = page.locator("textarea[data-mermaid-source]");
      await field.fill((await field.inputValue()).replace("Konec", "Hotovo"));
      await page.locator("[data-mermaid-apply]").click();
      const deadline = Date.now() + 10000;
      let text = source;
      while (text === source && Date.now() < deadline) {
        await page.waitForTimeout(100);
        text = await read(page, path);
      }
      await page.screenshot({ path: join(evidence, `${name}-${path.replace(".md", "")}.png`) });
      assert.equal(text, source.replace("Konec", "Hotovo"));
    });
  }
  await page.close();
}

await Promise.all([run(false, false), run(false, true), run(true, false), run(true, true)]);
await browser.close();
server.close();
if (failures.length) {
  console.error(`${failures.length} failed:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("Diagrams probe passed.");
