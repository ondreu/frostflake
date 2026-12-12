#!/usr/bin/env node
// The web app's welcome screen in a real browser: vaults are created in the
// browser's private storage, each in a store of its own, listed most
// recently opened first, opened by address, and deleted (with their notes)
// only after a confirmation. Needs `npm --prefix apps/web run build` first.
//
//   node scripts/web_welcome.mjs [--browser chromium|firefox|webkit]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({ options: { browser: { type: "string", default: "chromium" } } });
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
const dist = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "apps/web/dist");

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://localhost:${server.address().port}/`;

const browser = await browserType.launch();
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const vaultList = () => page.evaluate(() => JSON.parse(localStorage.getItem("rust-pkm.vaults") ?? "[]"));
  const openedId = () => new URL(page.url()).searchParams.get("vault");
  const storeNames = () => page.evaluate(async () => {
    const names = [];
    for await (const name of (await navigator.storage.getDirectory()).keys()) names.push(name);
    return names.sort();
  });
  const recent = page.getByRole("region", { name: "Vaults" });

  async function create(name, preset) {
    await page.getByRole("button", { name: "Create a vault" }).click();
    await page.getByLabel("Name").fill(name);
    // No folder picker on the web: the vault lives in the browser's storage.
    assert.equal(await page.getByRole("button", { name: /Choose a folder/ }).count(), 0);
    if (preset) {
      await page.getByText("Customize organization", { exact: true }).click();
      await page.getByLabel("Start from").selectOption({ label: preset });
    }
    await page.getByRole("button", { name: "Create vault" }).click();
  }

  async function switchVault() {
    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("region", { name: "Settings" });
    await settings.getByRole("button", { name: "Vault", exact: true }).click();
    await settings.getByRole("button", { name: "Switch vault…" }).click();
    await page.getByRole("heading", { name: "Frostflake" }).waitFor();
  }

  // 1. A fresh browser shows the welcome screen, without "Open a folder…".
  await page.goto(url);
  await page.getByRole("button", { name: "Create a vault" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Open a folder…" }).count(), 0);
  assert.deepEqual(await vaultList(), []);
  assert.equal(await page.getByRole("button", { name: "Open a folder · Planned" }).isDisabled(), true);
  const snow = page.getByRole("button", { name: "Snowfall" });
  await snow.click();
  assert.equal(await snow.getAttribute("aria-pressed"), "false");
  await page.reload();
  await snow.waitFor();
  assert.equal(await snow.getAttribute("aria-pressed"), "false", "snowfall preference survives a restart");

  // 2. Creating a vault opens it in a store of its own; a note written there
  // survives a reload.
  await create("Field notes", "PARA");
  await page.waitForFunction(() => window.pkmSpike?.store);
  const first = openedId();
  assert.match(first, /^[0-9a-f]{32}$/);
  assert.equal(await page.evaluate(() => window.pkmSpike.store.name), `notes-${first}`);
  assert.equal(await page.title(), "Field notes – Frostflake");
  const [entry] = await vaultList();
  assert.deepEqual(
    { name: entry.name, kind: entry.kind, writable: entry.writable, location: entry.location, preset: entry.profile.preset },
    { name: "Field notes", kind: "app", writable: true, location: `notes-${first}`, preset: "para" },
  );
  await page.evaluate(() => window.pkmSpike.store.put("Inbox/Synthetic.md", new TextEncoder().encode("# Synthetic\n")));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store);
  // A vault created here is seeded from the shared core plan (T6): the
  // store holds the plan's files plus the synthetic note written above.
  const planNow = await page.evaluate(() => window.pkmSpike.core.seedPlan(
    (() => { const d = new Date(); const pad = (v) => String(v).padStart(2, "0"); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; })()));
  const expected = [...planNow.map((file) => file.path), "Inbox/Synthetic.md"].sort();
  assert.deepEqual((await page.evaluate(() => window.pkmSpike.store.list())).sort(), expected);
  assert.ok(expected.includes("Start here.md") && expected.includes(".frostflake/types.json"));
  // The sidebar header carries the vault's name, not its storage.
  assert.equal(await page.locator("header .subtitle").textContent(), "Field notes");

  // 3. Settings → Vault → Switch vault returns to the list; a duplicate name
  // is refused, and a second vault does not see the first one's notes.
  await switchVault();
  await recent.getByRole("button", { name: "Field notes", exact: true }).waitFor();
  await create("Field notes");
  await page.getByRole("alert").filter({ hasText: "already has a vault named Field notes" }).waitFor();
  await page.getByLabel("Name").fill("Garden");
  await page.getByRole("button", { name: "Create vault" }).click();
  await page.waitForFunction(() => window.pkmSpike?.store);
  const second = openedId();
  assert.notEqual(second, first);
  // The second vault is seeded from the same plan, not empty.
  const secondPaths = (await page.evaluate(() => window.pkmSpike.store.list())).sort();
  assert.ok(secondPaths.includes("Start here.md") && secondPaths.length > 20, JSON.stringify(secondPaths));

  // The workspace switcher uses the registered vaults and preserves store isolation.
  const switcher = page.getByRole("button", { name: /^Switch vault (Garden|Field notes)$/ });
  await switcher.click();
  const choices = page.getByRole("group", { name: "Switch vault" });
  assert.equal(await choices.getByRole("button", { name: "Garden" }).isDisabled(), true);
  await choices.getByRole("button", { name: "Field notes" }).click();
  await page.waitForURL(`**/?vault=${first}`);
  await page.waitForFunction(() => window.pkmSpike?.store);
  assert.equal(await page.evaluate(() => window.pkmSpike.store.name), `notes-${first}`);
  assert.deepEqual((await page.evaluate(() => window.pkmSpike.store.list())).sort(), expected);
  await switcher.click();
  await choices.getByRole("button", { name: "Garden" }).click();
  await page.waitForURL(`**/?vault=${second}`);
  await page.waitForFunction(() => window.pkmSpike?.store);
  assert.equal(await page.evaluate(() => window.pkmSpike.store.name), `notes-${second}`);
  assert.deepEqual((await page.evaluate(() => window.pkmSpike.store.list())).sort(), secondPaths);

  // 4. The most recently opened vault is listed first; opening one from the
  // list loads it by address.
  await switchVault();
  const names = await recent.locator(".welcome-vault-name").allTextContents();
  assert.deepEqual(names, ["Garden", "Field notes"]);
  await recent.getByRole("button", { name: "Field notes", exact: true }).click();
  await page.waitForFunction(() => window.pkmSpike?.store);
  assert.equal(openedId(), first);
  assert.ok((await page.evaluate(() => window.pkmSpike.store.list())).includes("Inbox/Synthetic.md"));

  // 5. An unknown vault in the address shows the list instead.
  await page.goto(`${url}?vault=${"0".repeat(32)}`);
  await page.getByRole("button", { name: "Create a vault" }).waitFor();

  // 6. Deleting asks first; Keep changes nothing, Delete removes the entry
  // and the vault's notes, and leaves the other vault alone.
  assert.deepEqual(await storeNames(), [`notes-${first}`, `notes-${second}`].sort());
  await recent.getByRole("button", { name: "Delete Field notes" }).click();
  const confirm = page.getByRole("group", { name: "Delete Field notes" });
  await confirm.getByRole("button", { name: "Keep" }).click();
  assert.equal((await vaultList()).length, 2);
  await recent.getByRole("button", { name: "Delete Field notes" }).click();
  await confirm.getByRole("button", { name: "Delete" }).click();
  await confirm.waitFor({ state: "detached" });
  assert.deepEqual((await vaultList()).map((vault) => vault.name), ["Garden"]);
  assert.deepEqual(await storeNames(), [`notes-${second}`]);

  // 7. The spike's store is still reachable by `?store=` for the other checks.
  await page.goto(`${url}?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike?.store);
  assert.equal(await page.evaluate(() => window.pkmSpike.store.name), "rust-pkm-spike");
  assert.equal(await page.locator("header .subtitle").textContent(), "Browser vault");

  // 8. New note uses the host in an empty vault and can open a chosen Markdown template.
  await page.goto(`${url}?vault=${second}`);
  await page.waitForFunction(() => window.pkmSpike?.store);
  const sidebar = page.getByRole("navigation", { name: "Vault", exact: true });
  await sidebar.getByRole("button", { name: "New note", exact: true }).click();
  const note = page.getByRole("dialog", { name: "New note" });
  await note.getByLabel("Title", { exact: true }).fill("Field entry");
  await note.getByRole("button", { name: "Create note" }).click();
  await page.locator('.note-header[data-path="Field entry.md"]').waitFor();
  const fieldEntry = await page.evaluate(async () => new TextDecoder().decode((await window.pkmSpike.store.read("Field entry.md")).bytes));
  assert.match(fieldEntry, /^# Field entry\n/);
  await sidebar.getByRole("button", { name: "New note", exact: true }).click();
  await note.getByLabel("Title", { exact: true }).fill("Field entry");
  await note.getByRole("button", { name: "Create note" }).click();
  await note.getByRole("alert").waitFor();
  assert.deepEqual(await page.evaluate(() => window.pkmSpike.store.list()), ["Field entry.md"]);
  await note.getByRole("button", { name: "Cancel" }).click();
  await note.waitFor({ state: "detached" });

  // 9. Join makes a local copy only after confirmation and enters the real pairing form.
  await page.goto(url);
  await page.getByRole("button", { name: "Join a synced vault", exact: true }).click();
  assert.deepEqual((await vaultList()).map(({ name }) => name), ["Garden"]);
  await page.getByLabel("Name", { exact: true }).fill("Paired notes");
  await page.getByRole("button", { name: "Create local copy" }).click();
  await page.getByRole("form", { name: "Join a server vault" }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.pkmSpike.store.list()), []);
  assert.notEqual(openedId(), second);
  assert.equal(new URL(page.url()).searchParams.has("setup"), false, "the one-time join entry is consumed");

  assert.deepEqual(errors, []);
  console.log(`web welcome: 9 scenarios passed (${options.browser})`);
} finally {
  await browser.close();
  server.close();
}
