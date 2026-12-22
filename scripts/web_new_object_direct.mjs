#!/usr/bin/env node
// Direct New object creation: picking a type writes one note from its template
// through the host, selects the title for rename, shows no form, and leaves
// every other vault note byte-exact. Synthetic OPFS/IndexedDB vault only.
//
//   node scripts/web_new_object_direct.mjs [--browser chromium] [--store opfs|indexeddb]
// Run through scripts/run_heavy.sh --exclusive --wait (serves apps/web/dist).
import assert from "node:assert/strict";
import { createReadStream, mkdirSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    browser: { type: "string", default: "chromium" },
    store: { type: "string", default: "" },
  },
});
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://localhost:${server.address().port}/`;
const shots = join(root, "evidence", "new-object-direct");
mkdirSync(shots, { recursive: true });

// Three declared types with a date variable, an empty value and a preset.
const seed = {
  "Templates/Person.md":
    "---\ntype: Person\nfrostflake:\n  plural: People\ncompany:\nmet:\n---\n\n# {{title}}\nMet on {{date}}.\n",
  "Templates/Book.md":
    "---\ntype: Book\nfrostflake:\n  plural: Books\nauthor:\nstatus: to-read\n---\n\n# {{title}}\nAdded {{date}}.\n",
  "Templates/Meeting.md":
    "---\ntype: Meeting\nfrostflake:\n  plural: Meetings\nattendees:\n---\n\n# {{title}}\nHeld on {{date}}.\n",
  "Other/Keep one.md": "---\r\nkeep: exact\r\n---\r\n\r\n# Keep one\r\n\r\nUntouched 👋🏽 bytes.\r\n",
  "Other/Keep two.md": "# Keep two\n\nPlain bytes.\n",
};
const templates = ["Person", "Book", "Meeting"];
const today = new Date();
const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

async function exportBytes(page) {
  return page.evaluate(async () => {
    const entries = {};
    for (const path of await window.pkmSpike.store.list()) {
      if (path.endsWith(".crswap")) continue;
      const bytes = await window.pkmSpike.store.readBytes(path);
      // btoa works in the browser; Node's Buffer does not exist here.
      entries[path] = btoa(String.fromCharCode(...bytes));
    }
    return entries;
  });
}

async function storedText(page, path) {
  return page.evaluate(async (path) =>
    new TextDecoder().decode(await window.pkmSpike.store.readBytes(path)), path);
}

async function openType(page, name, target) {
  const nav = page.getByRole("navigation", { name: "Vault", exact: true });
  await nav.getByRole("button", { name: "Choose what to create", exact: true }).click();
  await page.getByRole("menu", { name: "Object types" }).getByRole("menuitem", { name, exact: true }).click();
  await page.locator(`.note-header[data-path="${target}"]`).waitFor({ state: "attached", timeout: 15_000 });
  assert.equal(await page.getByRole("dialog", { name: "New object" }).count(), 0,
    `${name}: picking a type must not leave a creation form open`);
  await page.waitForFunction((title) => window.getSelection()?.toString() === title, target.split("/").pop().replace(/\.md$/, ""), { timeout: 15_000 });
}

async function checkType(page, name, folder, target) {
  await openType(page, name, target);
  const text = await storedText(page, target);
  // A repeated pick gets a numbered title; assert the note's own file name.
  const title = target.split("/").pop().replace(/\.md$/, "");
  assert.match(text, new RegExp(`^---\\ntype: ${name}\\n`), `${name}: the type is in the frontmatter`);
  assert.ok(text.includes(`# ${title}\n`), `${name}: the body heading uses the new title, got ${JSON.stringify(text)}`);
  assert.ok(text.includes(date), `${name}: the template's {{date}} is today (${date})`);
  assert.ok(!text.includes("{{"), `${name}: no template variable is left unrendered`);
  assert.match(text, /\ncompany:\n|\nauthor:\n|\nattendees:\n/, `${name}: the empty value stays empty for the properties card`);
  return text;
}

async function run(kind, browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.goto(`${url}?store=${kind}`);
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(async (files) => {
    for (const [path, text] of Object.entries(files)) {
      await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
    }
  }, seed);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  const before = await exportBytes(page);
  for (const path of Object.keys(seed)) assert.ok(before[path], `${path} was seeded`);

  // Desktop, light theme: all types create at once, once each.
  for (const [name, folder] of [["Person", "People"], ["Book", "Books"], ["Meeting", "Meetings"]]) {
    await checkType(page, name, folder, `${folder}/New ${name}.md`);
  }
  await page.screenshot({ path: join(shots, `${kind}-desktop-light.png`), animations: "disabled" });

  // A second pick gets a unique title instead of a duplicate-name refusal.
  await openType(page, "Person", "People/New Person 2.md");
  assert.match(await storedText(page, "People/New Person 2.md"), /# New Person 2\n/);

  // Dark theme: the same direct path renders with no form. Wait for the old
  // page's settings-save effect before writing storage: a write during mount
  // is overwritten on the way out. The theme lands in an effect after
  // pkmSpike is published, so wait for the attribute itself, not the spike.
  await page.waitForFunction(() => !!document.documentElement.dataset.theme, null, { timeout: 15_000 });
  await page.evaluate(() => localStorage.setItem("pkm-settings", JSON.stringify({ mode: "dark" })));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark", null, { timeout: 15_000 });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
  await checkType(page, "Book", "Books", "Books/New Book 2.md");
  await page.screenshot({ path: join(shots, `${kind}-desktop-dark.png`), animations: "disabled" });

  // The phone FAB uses the same direct path; the title is selected there too.
  await page.waitForFunction(() => !!document.documentElement.dataset.theme, null, { timeout: 15_000 });
  await page.evaluate(() => localStorage.setItem("pkm-settings", JSON.stringify({ mode: "light" })));
  await page.setViewportSize({ width: 412, height: 915 });
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  // The FAB lives in the Explorer list, not in the note screen that reopens.
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
  await page.locator('nav[aria-label="Files"]').waitFor();
  const fab = page.locator(".object-picker-floating button.fab");
  await fab.waitFor({ state: "visible", timeout: 15_000 });
  // The FAB is present before the vault's types load. Until then it is a
  // plain New note button; wait for the type-picker contract (menu popup)
  // and then for the opened menu to settle before picking a type.
  await page.locator('.object-picker-floating button.fab[aria-haspopup="menu"]').waitFor({ state: "visible", timeout: 15_000 });
  await fab.click();
  await page.getByRole("menu", { name: "Object types" }).waitFor({ state: "visible", timeout: 15_000 });
  await page.getByRole("menu", { name: "Object types" }).getByRole("menuitem", { name: "Meeting", exact: true }).click();
  await page.locator('.note-header[data-path="Meetings/New Meeting 2.md"]').waitFor({ state: "attached", timeout: 15_000 });
  assert.equal(await page.getByRole("dialog", { name: "New object" }).count(), 0, "the phone path has no form either");
  await page.waitForFunction(() => window.getSelection()?.toString() === "New Meeting 2", null, { timeout: 15_000 });
  await page.screenshot({ path: join(shots, `${kind}-phone-light.png`), animations: "disabled" });

  // Nothing but the created notes changed: the seeded notes and templates are
  // byte-exact, including CRLF, emoji and unicode.
  const after = await exportBytes(page);
  for (const path of Object.keys(seed)) {
    assert.equal(after[path], before[path], `${kind}: ${path} changed outside the new notes`);
  }
  assert.deepEqual(errors, [], `${kind}: page errors`);
  await context.close();
  console.log(`${kind}: all object types created directly, title selected, other notes byte-exact`);
}

const browser = await browserType.launch();
try {
  for (const kind of options.store ? [options.store] : ["opfs", "indexeddb"]) await run(kind, browser);
} finally {
  await browser.close();
  server.close();
}
console.log("web_new_object_direct: ok");
