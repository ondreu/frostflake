#!/usr/bin/env node
// The Mermaid editor on a synthetic vault in the built web app: applying a
// hand-edited source changes only that diagram's bytes, also with accented
// text, emoji and CRLF; a label is typed in one go; a name Mermaid cannot read
// is refused in place; deleting one of two parallel arrows deletes that one;
// typed source survives Escape and a change made elsewhere; and a diagram
// inserted above another one is the one that opens. Desktop 1440x900 and phone 412x915, light and dark;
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
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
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
const flow = "# Tok\n\nŘádek.\n\n```mermaid\nflowchart LR\n  A[Start] --> B[Konec]\n  A -.->|možná| B\n```\n\nZa.\n";
Object.assign(notes, {
  "Label.md": flow, "Name.md": flow, "Parallel.md": flow, "Escape.md": flow, "Outside.md": flow,
  "Insert.md": "# Vložit\n\nTop line\n\n```mermaid\nflowchart LR\n  X[Existing] --> Y\n```\n",
});
const read = (page, path) => page.evaluate(async (at) => {
  const found = await window.pkmSpike.store.read(at);
  // The byte-order mark and invalid bytes must not be hidden by the decoder.
  return found ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(found.bytes) : null;
}, path);

/** The note's text once `accept` holds, or its last text after ten seconds. */
async function until(page, path, accept) {
  const deadline = Date.now() + 10000;
  for (;;) {
    const text = await read(page, path);
    if (accept(text) || Date.now() >= deadline) return text;
    await page.waitForTimeout(100);
  }
}
async function openNote(page, path, phone) {
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  const dock = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
  if (phone && await dock.count()) await dock.click();
  await page.locator(`[data-explorer-note="${path}"]`).click();
  await page.locator("figure.mermaid svg.pele").first().waitFor({ timeout: 20000 });
}
async function openEditor(page, path, phone) {
  await openNote(page, path, phone);
  const figure = page.locator("figure.mermaid").first();
  await figure.hover();
  await figure.locator(".diagram-options summary").click();
  await figure.locator("[data-mermaid-visual]").click();
  await page.locator(".mermaid-editor").waitFor();
}
const typeSource = async (page, from, to) => {
  await page.locator('[data-mermaid-mode="source"]').click();
  const field = page.locator("textarea[data-mermaid-source]");
  await field.fill((await field.inputValue()).replace(from, to));
  return field;
};

/** The scenarios of the visual editor; each has its own note. */
async function scenarios(page, name, phone) {
  const shot = (what) => page.screenshot({ path: join(evidence, `${name}-${what}.png`) });
  await check(`${name}: a label is typed in one go and written once`, async () => {
    await openEditor(page, "Label.md", phone);
    await page.locator('[data-mermaid-node="B"]').click();
    const field = page.locator("[data-mermaid-label]");
    await field.click();
    await field.press("End");
    await page.keyboard.type(" směny", { delay: 60 });
    await field.press("Enter").catch(() => {});
    const text = await until(page, "Label.md", (value) => value.includes("směny"));
    await shot("label");
    assert.equal(text, flow.replace("[Konec]", "[Konec směny]"));
  });
  await check(`${name}: a name Mermaid cannot read is refused in place`, async () => {
    await openEditor(page, "Name.md", phone);
    await page.locator('[data-mermaid-node="B"]').click();
    const field = page.locator("[data-mermaid-name]");
    await field.fill("my node");
    await field.press("Enter", { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(700);
    await shot("name");
    assert.equal(await read(page, "Name.md"), flow, "nothing was written");
    await page.getByRole("alert").filter({ hasText: "without spaces" }).waitFor({ timeout: 2000 });
    await field.fill("konec-1");
    await field.press("Enter");
    const text = await until(page, "Name.md", (value) => value !== flow);
    assert.equal(text, flow.replace("B[Konec]", "konec-1[Konec]").replace("| B\n", "| konec-1\n"));
  });
  await check(`${name}: deleting the second of two parallel arrows keeps the first`, async () => {
    await openEditor(page, "Parallel.md", phone);
    await page.locator('[data-mermaid-edge="A-B"]').nth(1).dispatchEvent("click");
    await page.locator("[data-mermaid-remove-edge]").click();
    const text = await until(page, "Parallel.md", (value) => value !== flow);
    assert.equal(text, flow.replace("  A -.->|možná| B\n", ""));
  });
  await check(`${name}: Escape saves typed source`, async () => {
    await openEditor(page, "Escape.md", phone);
    await (await typeSource(page, "Konec", "Hotovo")).press("Escape");
    await page.locator(".mermaid-editor").waitFor({ state: "detached" });
    const text = await until(page, "Escape.md", (value) => value !== flow);
    assert.equal(text, flow.replace("Konec", "Hotovo"));
  });
  await check(`${name}: source typed over a change made elsewhere waits for a choice`, async () => {
    await openEditor(page, "Outside.md", phone);
    await typeSource(page, "Konec", "Moje");
    const outside = flow.replace("Start", "Jinde");
    await page.evaluate(([path, text]) => window.pkmSpike.store.put(path, new TextEncoder().encode(text)), ["Outside.md", outside]);
    await page.locator("[data-mermaid-apply]").click();
    await page.locator("[data-mermaid-keep]").waitFor({ timeout: 5000 });
    await shot("changed-elsewhere");
    assert.equal(await read(page, "Outside.md"), outside, "the other change is not overwritten");
    assert.match(await page.locator("textarea[data-mermaid-source]").inputValue(), /Moje/);
    await page.locator("[data-mermaid-keep]").click();
    const text = await until(page, "Outside.md", (value) => value !== outside);
    assert.equal(text, flow.replace("Konec", "Moje"));
  });
  await check(`${name}: a diagram inserted above another one is the one that opens`, async () => {
    await openNote(page, "Insert.md", phone);
    await page.getByText("Top line").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/mermaid", { delay: 60 });
    await page.locator('[role="listbox"], .slash-menu').first().waitFor({ timeout: 5000 });
    await page.keyboard.press("Enter");
    await page.locator("[data-mermaid-node]").first().waitFor({ timeout: 10000 });
    await shot("inserted");
    assert.deepEqual(await page.locator("[data-mermaid-node]").evaluateAll((all) => all.map((node) => node.dataset.mermaidNode)), ["A", "B"]);
  });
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
  for (const path of ["Accents.md", "Windows.md"]) {
    const source = notes[path];
    await check(`${name}: applying source in ${path} changes only the edited word`, async () => {
      await openEditor(page, path, phone);
      await typeSource(page, "Konec", "Hotovo");
      await page.locator("[data-mermaid-apply]").click();
      const text = await until(page, path, (value) => value !== source);
      await page.screenshot({ path: join(evidence, `${name}-${path.replace(".md", "")}.png`) });
      assert.equal(text, source.replace("Konec", "Hotovo"));
    });
  }
  await scenarios(page, name, phone);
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
