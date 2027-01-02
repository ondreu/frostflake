#!/usr/bin/env node
// The web app's welcome screen in a real browser: vaults are created in the
// browser's private storage, each in a store of its own, listed most
// recently opened first, opened by address, and deleted (with their notes)
// only after a confirmation. Needs `npm --prefix apps/web run build` first.
//
//   node scripts/web_welcome.mjs [--browser chromium|firefox|webkit]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({ options: { browser: { type: "string", default: "chromium" }, screenshots: { type: "boolean" } } });
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist");

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
const server = createServer(async (request, response) => {
  const route = new URL(request.url, "http://localhost").pathname;
  const reference = route === "/v9.html";
  const path = reference ? join(root, "docs/design/examples/standalone.html") : join(dist, route.replace(/\/$/, "/index.html"));
  if ((!reference && !path.startsWith(dist)) || !(await stat(path).catch(() => null))?.isFile()) {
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

  async function create(name) {
    await page.getByRole("button", { name: "New notebook" }).click();
    await page.getByLabel("Name").fill(name);
    // No folder picker on the web: the vault lives in the browser's storage.
    assert.equal(await page.getByRole("button", { name: /Choose a folder/ }).count(), 0);
    assert.equal(await page.locator(".welcome-profile, .welcome-slider").count(), 0);
    await page.getByRole("button", { name: "Create notebook" }).click();
  }

  async function switchVault() {
    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("region", { name: "Settings" });
    await settings.getByRole("button", { name: "Vault", exact: true }).click();
    await settings.getByRole("button", { name: "Switch vault…" }).click();
    await page.getByRole("heading", { name: "Frostflake" }).waitFor();
  }

  // 1. A fresh browser shows the welcome screen. Chromium can open a folder
  // through the File System Access API; other browsers say why they cannot.
  const canPick = options.browser === "chromium";
  // Once there is a vault the app opens it at once; this is the welcome screen's own address.
  const welcome = `${url}?welcome=1`;
  await page.goto(url);
  await page.getByRole("button", { name: "New notebook" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Open a folder" }).count(), canPick ? 1 : 0);
  assert.deepEqual(await vaultList(), []);
  if (!canPick) {
    assert.equal(await page.getByRole("button", { name: "Open a folder · Planned" }).isDisabled(), true);
    assert.match(await page.getByRole("button", { name: "Open a folder · Planned" }).textContent(), /Planned/);
  }
  assert.equal(await page.getByRole("button", { name: "Snowfall" }).count(), 0, "the snow has its switch in Settings");
  await page.reload();
  await page.getByRole("button", { name: "New notebook" }).waitFor();

  // Until the notebooks are listed the screen does not guess: a way in that
  // is taken away again swallows the press that was on its way to it, and one
  // that moves down for another gets a press that was meant for that other.
  const fresh = await browser.newContext();
  await fresh.addInitScript(() => {
    window.__taken = [];
    window.__firsts = [];
    const names = (nodes) => [...nodes].filter((node) => node.nodeType === 1)
      .flatMap((node) => [node, ...node.querySelectorAll("*")]).filter((node) => node.matches("button.welcome-choice")).map((node) => node.getAttribute("aria-label"));
    new MutationObserver((changes) => { for (const { removedNodes } of changes) window.__taken.push(...names(removedNodes));
      const first = document.querySelector("button.welcome-choice")?.getAttribute("aria-label");
      if (first && window.__firsts.at(-1) !== first) window.__firsts.push(first); })
      .observe(document, { childList: true, subtree: true });
  });
  const start = await fresh.newPage();
  await start.goto(url);
  await start.getByRole("button", { name: "New notebook with objects" }).waitFor();
  assert.deepEqual(await start.evaluate(() => window.__taken), [], "no way in is taken away while the screen loads");
  assert.deepEqual(await start.evaluate(() => window.__firsts), ["New notebook with objects"], "nor does another stand in its place first");
  await fresh.close();

  // 1b. In Chromium a picked directory handle is read in place, and stays
  // read-only until the user explicitly confirms editing.
  if (canPick) {
    await page.addInitScript(() => {
      window.showDirectoryPicker = async () => {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle("external-fixture", { create: true });
        const file = await dir.getFileHandle("Note.md", { create: true });
        const writable = await file.createWritable();
        await writable.write("# External note\n");
        await writable.close();
        return dir;
      };
    });
    await page.goto(welcome);
    await page.getByRole("button", { name: "Open a folder" }).click();
    const question = page.getByRole("dialog", { name: "How do you want to open external-fixture?" });
    await question.waitFor();
    if (options.screenshots) await page.screenshot({ path: join(root, "test-results", "folder-question.png"), animations: "disabled" });
    // Two answers of one size, one under the other, with their words inside.
    for (const viewport of [{ width: 1280, height: 720 }, { width: 360, height: 640 }]) {
      await page.setViewportSize(viewport);
      const [box, edit, read] = await question.evaluate((dialog) => [dialog, ...dialog.querySelectorAll(".welcome-choice")].map((part) => {
        const { left, right, top, bottom } = part.getBoundingClientRect();
        return { left, right, top, bottom, cut: part.scrollWidth > part.clientWidth || part.scrollHeight > part.clientHeight };
      }));
      assert.ok(box.left >= 0 && box.right <= viewport.width && edit.left > box.left && edit.right < box.right, "the answers stand inside the question");
      assert.ok(edit.left === read.left && edit.right === read.right && read.top >= edit.bottom, "one answer under the other");
      assert.ok(!box.cut && !edit.cut && !read.cut, "nothing is cut");
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.keyboard.press("Escape");
    await question.waitFor({ state: "detached" });
    assert.equal(new URL(page.url()).searchParams.has("dir"), false, "cancelled: nothing is opened");
    await page.getByRole("button", { name: "Open a folder" }).click();
    await question.getByRole("button", { name: /^Only read/ }).click();
    await page.waitForFunction(() => new URL(location.href).searchParams.has("dir"));
    await page.waitForFunction(() => typeof window.pkmSpike?.host?.capabilities === "function");
        assert.equal(await page.evaluate(async () => (await window.pkmSpike.host.capabilities()).write), false);
    // Asked once: picked again, the same folder opens as before.
    await page.goto(welcome);
    await page.getByRole("button", { name: "Open a folder" }).click();
    await page.waitForFunction(() => new URL(location.href).searchParams.has("dir"));
    assert.equal(await question.count(), 0);
    await page.waitForFunction(() => typeof window.pkmSpike?.host?.capabilities === "function");
    assert.equal(await page.evaluate(async () => (await window.pkmSpike.host.capabilities()).write), false);
    const externalNote = await page.evaluate(() => window.pkmSpike.host.readNote("Note.md"));
    assert.match(externalNote.source, /External note/);
    const refused = await page.evaluate(() => window.pkmSpike.host.editNote({
      path: "Note.md", revision: "stale", patches: [],
    }).then(() => "wrote", (error) => error.code));
    assert.equal(refused, "read_only");
    // A config write must keep the same permission contract: no file is
    // created and the caller sees read_only, not a generic sync failure.
    const configRefused = await page.evaluate(() => window.pkmSpike.host.writeConfig(
      ".frostflake/conventions.json", "{}\n",
    ).then(() => "wrote", (error) => error.code ?? error.kind));
    assert.equal(configRefused, "read_only");
    assert.equal(await page.evaluate(async () => await window.pkmSpike.store.readBytes(".frostflake/conventions.json")), null,
      "a read-only folder must not gain a config file");
    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("region", { name: "Settings" });
    await settings.getByRole("button", { name: "Vault", exact: true }).click();
    await settings.getByRole("button", { name: "Allow editing this folder…" }).click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get("write") === "1");
    await page.waitForFunction(() => typeof window.pkmSpike?.host?.capabilities === "function");
        assert.equal(await page.evaluate(async () => (await window.pkmSpike.host.capabilities()).write), true);
    assert.match(await page.evaluate(() => window.pkmSpike.host.readNote("Note.md").then((n) => n.source)), /External note/);
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry("external-fixture", { recursive: true });
    });
    await page.goto(welcome);
  }

  // 2. Creating a vault opens it in a store of its own; a note written there
  // survives a reload.
  // Every text shown for a moment while a notebook is made and opened.
  await page.evaluate(() => {
    const said = window.said = new Set();
    new MutationObserver(() => {
      const walk = document.createTreeWalker(document, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const text = walk.currentNode.textContent;
        if (/^(Adding starter notes|Read-only)/.test(text) && walk.currentNode.parentElement.checkVisibility()) said.add(text);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await create("Field notes");
  await page.waitForFunction(() => window.pkmSpike?.store);
  await page.locator("header .subtitle + small", { hasText: "Local vault" }).waitFor();
  assert.deepEqual(await page.evaluate(() => [...window.said]), [], "a new notebook has no starter notes and is not read-only");
  const first = openedId();
  assert.match(first, /^[0-9a-f]{32}$/);
  assert.equal(await page.evaluate(() => window.pkmSpike.store.name), `notes-${first}`);
  assert.equal(await page.title(), "Field notes – Frostflake");
  const [entry] = await vaultList();
  assert.deepEqual(
    { name: entry.name, kind: entry.kind, writable: entry.writable, location: entry.location },
    { name: "Field notes", kind: "app", writable: true, location: `notes-${first}` },
  );
  await page.evaluate(() => window.pkmSpike.store.put("Inbox/Synthetic.md", new TextEncoder().encode("# Synthetic\n")));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store);
  // A vault created here is seeded from the shared core plan (T6): the
  // store holds the plan's files plus the synthetic note written above.
  const planNow = await page.evaluate(async () => await window.pkmSpike.core.seedPlan(
    (() => { const d = new Date(); const pad = (v) => String(v).padStart(2, "0"); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; })(), true));
  const expected = [...planNow.map((file) => file.path), "Inbox/Synthetic.md"].sort();
  assert.deepEqual((await page.evaluate(() => window.pkmSpike.store.list())).sort(), expected);
  assert.ok(!expected.includes("Notes/Start here.md") && expected.includes("Templates/Person.md") && !expected.includes(".frostflake/types.json"));
  // The sidebar header carries the vault's name, not its storage.
  assert.equal(await page.locator("header .subtitle").textContent(), "Field notes");

  // A browser starts a device group, joins one, or sets up one's own server.
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Sync" }).click();
  await page.getByRole("button", { name: "Mesh sync", exact: true }).click();
  await page.getByRole("button", { name: "Join a synced notebook", exact: true }).waitFor();
  assert.deepEqual(await page.locator(".sync-options button").allTextContents(), ["Set up sync on this device", "Join a synced notebook"]);
  await page.getByRole("button", { name: "Back to Sync" }).click();
  await page.getByRole("button", { name: "Self-hosted", exact: true }).click();
  await page.getByRole("button", { name: "Set up sync on this device", exact: true }).waitFor();
  await page.locator('.settings-workspace button[aria-label="Close settings"]').click();

  // 3. Settings → Vault → Switch vault returns to the list; a duplicate name
  // is refused, and a second vault does not see the first one's notes.
  await switchVault();
  await recent.getByRole("button", { name: "Field notes", exact: true }).waitFor();
  await create("Field notes");
  await page.getByRole("alert").filter({ hasText: "already has a vault named Field notes" }).waitFor();
  await page.getByLabel("Name").fill("Garden");
  await page.getByRole("button", { name: "Create notebook" }).click();
  await page.waitForFunction(() => window.pkmSpike?.store);
  const second = openedId();
  assert.notEqual(second, first);
  // The second vault is seeded from the same plan, not empty.
  const secondPaths = (await page.evaluate(() => window.pkmSpike.store.list())).sort();
  assert.ok(secondPaths.includes("Templates/Person.md") && secondPaths.length > 20, JSON.stringify(secondPaths));

  // The workspace switcher uses the registered vaults and preserves store isolation.
  const switcher = page.getByRole("button", { name: /^Switch vault (Garden|Field notes)$/ });
  await switcher.click();
  const choices = page.getByRole("group", { name: "Switch vault" });
  assert.equal(await choices.getByRole("button", { name: "Garden" }).isDisabled(), true);
  // The list lies over all below it, the New button too.
  assert.equal(await choices.evaluate((list) => {
    const box = list.getBoundingClientRect();
    for (let y = box.top + 8; y < box.bottom - 8; y += 8) {
      if (!list.contains(document.elementFromPoint(box.left + box.width / 2, y))) return Math.round(y - box.top);
    }
    return null;
  }), null, "something of the side panel shows through the list of vaults");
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
  await page.getByRole("button", { name: "New notebook" }).waitFor();

  // 5b. A vault gets another name; a name that is taken is refused, and the notes stay where they are.
  const rename = async (from, to) => {
    await recent.getByRole("button", { name: `More for ${from}` }).click();
    await page.getByRole("menuitem", { name: "Rename…" }).click();
    const form = page.getByRole("form", { name: `Rename ${from}` });
    await form.getByLabel("New name").fill(to);
    if (options.screenshots) await page.screenshot({ path: join(root, "evidence", `welcome-rename-${to}.png`) });
    await form.getByRole("button", { name: "Rename" }).click();
    return form;
  };
  const refused = await rename("Field notes", "Garden");
  await refused.getByRole("alert").filter({ hasText: "Another vault has that name." }).waitFor();
  await refused.getByRole("button", { name: "Cancel" }).click();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "More for Field notes");
  await (await rename("Field notes", "Meadow")).waitFor({ state: "detached" });
  assert.deepEqual((await vaultList()).filter((vault) => vault.id === first).map((vault) => [vault.name, vault.location]), [["Meadow", `notes-${first}`]]);
  // The open one is renamed in its settings, where it also gets an icon.
  await recent.getByRole("button", { name: "Meadow", exact: true }).click();
  await page.waitForFunction(() => window.pkmSpike?.store);
  await page.locator(".side-foot").getByRole("button", { name: "Settings" }).click();
  await page.locator(".set-nav, .settings-box nav").first().getByRole("button", { name: "Vault", exact: true }).click();
  const identity = page.locator(".vault-identity");
  await identity.getByRole("button", { name: "Icon and colour" }).click();
  await page.getByRole("button", { name: "plant", exact: true }).click();
  await page.locator(".vault-trigger .vault-mark .icon").waitFor();
  await page.waitForFunction(async () => (await window.pkmSpike.store.list()).includes(".frostflake/vault.json"));
  if (options.screenshots) await page.screenshot({ path: join(root, "evidence", "vault-identity.png") });
  await identity.locator("[data-vault-rename]").click();
  await page.getByLabel("New name").fill("Field notes");
  if (options.screenshots) await page.screenshot({ path: join(root, "evidence", "switcher-rename.png") });
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("header .subtitle")?.textContent === "Field notes");
  await page.waitForFunction(() => window.pkmSpike?.store);
  await page.locator(".vault-trigger .vault-mark .icon").waitFor();
  assert.ok((await page.evaluate(() => window.pkmSpike.store.list())).includes("Inbox/Synthetic.md"));
  await page.goto(`${url}?vault=${"0".repeat(32)}`);
  await page.getByRole("button", { name: "New notebook" }).waitFor();

  // 6. Deleting asks first; Keep changes nothing, Delete removes the entry
  // and the vault's notes, and leaves the other vault alone.
  // Each vault has a private snapshot directory beside it. Deleting a vault
  // keeps its snapshots: the safety net never discards held user bytes.
  assert.deepEqual(await storeNames(), [
    `notes-${first}`, `notes-${first}-snapshots`, `notes-${second}`, `notes-${second}-snapshots`,
  ].sort());
  const askToDelete = async () => {
    await recent.getByRole("button", { name: "More for Field notes" }).click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
  };
  await askToDelete();
  const confirm = page.getByRole("group", { name: "Delete Field notes" });
  await confirm.getByRole("button", { name: "Keep" }).click();
  assert.equal((await vaultList()).length, 2);
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "More for Field notes");
  await askToDelete();
  await confirm.getByRole("button", { name: "Delete" }).click();
  await confirm.waitFor({ state: "detached" });
  assert.deepEqual((await vaultList()).map((vault) => vault.name), ["Garden"]);
  assert.deepEqual(await storeNames(), [
    `notes-${first}-snapshots`, `notes-${second}`, `notes-${second}-snapshots`,
  ].sort());

  // 7. The spike's store is still reachable by `?store=` for the other checks.
  await page.goto(`${url}?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike?.store);
  assert.equal(await page.evaluate(() => window.pkmSpike.store.name), "rust-pkm-spike");
  assert.equal(await page.locator("header .subtitle").textContent(), "Browser vault");

  // 8. A Welcome notebook is an object notebook: New is a typed menu (Note first),
  // picking a type writes the note through the host, and there is no untyped
  // "New note" or Markdown template picker.
  await page.goto(welcome);
  await page.getByRole("button", { name: "New notebook" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Scratch");
  await page.getByRole("button", { name: "Create notebook" }).click();
  await page.waitForFunction(() => window.pkmSpike?.store);
  const newFiles = await page.evaluate(() => window.pkmSpike.store.list());
  assert.ok(newFiles.includes(".frostflake/notebook.json"));
  assert.deepEqual(newFiles.filter((path) => !/^(\.frostflake|\.obsidian|Templates|Views)\//.test(path)), [], "no example files");
  await page.evaluate(() => window.pkmSpike.store.put("Templates/Entry.md",
    new TextEncoder().encode("# {{title}}\r\n\r\nTemplate body.\r\n")));
  // A click before the app knows which kind of notebook this is must not make
  // an untyped note: that answer comes late here.
  await page.addInitScript(() => {
    const read = FileSystemDirectoryHandle.prototype.getFileHandle;
    FileSystemDirectoryHandle.prototype.getFileHandle = async function (name, options) {
      if (name === "notebook.json" && !options?.create) await new Promise((done) => setTimeout(done, 400));
      return read.call(this, name, options);
    };
  });
  await page.reload();
  const sidebar = page.getByRole("navigation", { name: "Vault", exact: true });
  const newMenu = page.getByRole("menu", { name: "Object types" });
  const newButton = sidebar.locator("button.new-obj");
  await newButton.click();
  await newMenu.getByRole("menuitem", { name: "Note", exact: true }).waitFor();
  const entries = await newMenu.getByRole("menuitem").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")));
  assert.equal(entries[0], "Note", `Note is the default New entry, got ${JSON.stringify(entries)}`);
  assert.ok(!entries.some((entry) => /folder/i.test(entry)) && !entries.some((entry) => /Entry/.test(entry)),
    `no untyped note, folder or template entry: ${JSON.stringify(entries)}`);
  await page.keyboard.press("Escape");
  await newMenu.waitFor({ state: "detached" });
  // One button, one menu; a type picked there is made at once.
  await newButton.click();
  await newMenu.getByRole("menuitem", { name: "Note", exact: true }).click();
  const header = page.locator('.note-header[data-path^="Notes/"]');
  await header.waitFor({ state: "attached" });
  const created = await header.getAttribute("data-path");
  const fieldEntry = await page.evaluate(async (path) => new TextDecoder().decode((await window.pkmSpike.store.read(path)).bytes), created);
  assert.match(fieldEntry, /^---\ntype: Note\n/);
  assert.deepEqual((await page.evaluate(() => window.pkmSpike.store.list())).sort(), [...newFiles, created, "Templates/Entry.md"].sort());
  assert.equal(await page.getByRole("dialog", { name: "New note" }).count(), 0, "no untyped New note dialog");

  // 9. Join asks for another device's code; leaving it makes no notebook. A
  // sync server's link is one step further, in an empty notebook.
  await page.goto(welcome);
  await page.getByRole("button", { name: "Join a synced notebook", exact: true }).click();
  await page.getByRole("form", { name: "Join a synced notebook" }).getByText("Both must be on at the same time").waitFor();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  assert.deepEqual((await vaultList()).map(({ name }) => name).sort(), ["Garden", "Scratch"]);
  await page.getByRole("button", { name: "Join a synced notebook", exact: true }).click();
  await page.getByRole("button", { name: "I have a join link from a sync server" }).click();
  await page.getByRole("form", { name: "Join a server vault" }).waitFor();
  assert.deepEqual((await vaultList()).map(({ name }) => name).sort(), ["Garden", "Notes", "Scratch"]);
  assert.deepEqual(await page.evaluate(() => window.pkmSpike.store.list()), []);
  assert.notEqual(openedId(), second);
  assert.equal(new URL(page.url()).searchParams.has("setup"), false, "the one-time join entry is consumed");

  // 10. A new object notebook has its marker and types, and no example files.
  await page.goto(welcome);
  await page.getByRole("button", { name: "New notebook" }).click();
  await page.getByLabel("Name").fill("Empty notebook");
  assert.equal(await page.getByRole("checkbox").count(), 0, "no example files are offered");
  assert.equal(await page.getByRole("button", { name: "Create notebook" }).isEnabled(), true);
  await page.getByRole("button", { name: "Create notebook" }).click();
  await page.waitForFunction(() => window.pkmSpike?.store);
  const emptyNotebook = await page.evaluate(async () => ({
    marker: JSON.parse(new TextDecoder().decode(
      await window.pkmSpike.store.readBytes(".frostflake/notebook.json"))),
    paths: await window.pkmSpike.store.list(),
  }));
  assert.deepEqual(emptyNotebook.marker, { version: 1, kind: "objects" });
  assert.ok(emptyNotebook.paths.includes("Templates/Note.md"));
  assert.ok(!emptyNotebook.paths.includes("Notes/Start here.md"));

  // "My own way" imposes nothing: no marker, no types, no folders, and the
  // Explorer instead of Objects.
  await page.goto(welcome);
  await page.getByRole("button", { name: "New notebook" }).click();
  await page.getByLabel("Name", { exact: true }).fill("My own notes");
  assert.equal(await page.getByRole("radio", { name: "Objects" }).isChecked(), true, "objects are recommended");
  await page.getByRole("radio", { name: "My own way" }).check({ force: true });
  await page.getByRole("button", { name: "Create notebook" }).click();
  await page.waitForFunction(() => window.pkmSpike?.store);
  assert.deepEqual(await page.evaluate(() => window.pkmSpike.store.list()), [], "nothing is written for the person");

  // Snowbox was called Guide before: one that is there opens, and no second one is made.
  await page.goto(welcome);
  await create("Guide");
  await page.waitForFunction(() => window.pkmSpike?.store);
  const earlier = openedId();
  await page.goto(welcome);
  await page.getByRole("button", { name: "Snowbox", exact: true }).click();
  await page.waitForFunction(() => window.pkmSpike?.store);
  assert.equal(openedId(), earlier, "the sample notebook of before opens");
  assert.equal((await vaultList()).some((vault) => vault.name === "Snowbox"), false);

  // The arrow keys walk the screen, Enter opens, and Escape leaves the form where it was entered.
  await page.goto(welcome);
  await recent.getByRole("listitem").first().waitFor();
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent);
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(), "Guide", "the notebook opened last comes first");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowUp");
  while (await focused() !== "New notebook") await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await page.locator("form.welcome-card").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "New notebook");

  // Import surface on web: the wizard opens, states that a local source
  // On the web the wizard offers both pickers, keeps the source read-only and
  // says nothing about a desktop app: the browser host writes into a new vault.
  await page.goto(welcome);
  await page.getByRole("button", { name: "New notebook" }).waitFor();
  await page.getByRole("button", { name: "Import notes…" }).click();
  await page.getByRole("heading", { name: "Import notes" }).waitFor();
  const importText = await page.locator("[data-import-wizard]").textContent();
  assert.doesNotMatch(importText, /UNAVAILABLE|available in the desktop app/);
  await page.getByRole("button", { name: "Choose folder…" }).waitFor();
  await page.getByRole("button", { name: "Choose ZIP…" }).waitFor();
  assert.equal(await page.getByRole("radio", { name: "Turn it into objects" }).isChecked(), true);
  assert.equal(await page.getByRole("radio", { name: "Keep it as it is" }).isChecked(), false);
  await page.getByLabel("Name of the new notebook").fill("Imported vault");
  assert.equal(await page.getByRole("button", { name: "Continue" }).isDisabled(), true);
  assert.equal(await page.getByRole("button", { name: "Import", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "New notebook" }).waitFor();

  // Every step stands under the same mark, in the same column, and can be left:
  // nothing jumps from one to the next, also with recent vaults below.
  for (const [width, height] of [[1440, 900], [1180, 560], [412, 915], [360, 560]]) {
    await page.setViewportSize({ width, height });
    await page.goto(welcome);
    await recent.getByRole("listitem").first().waitFor();
    const place = (selector) => page.locator(selector).first().evaluate((node) => {
      const { x, y, width } = node.getBoundingClientRect();
      return [x, y + document.querySelector(".quiet-welcome").getBoundingClientRect().y * -1, width].map(Math.round);
    });
    const mark = await place(".welcome-mark");
    const column = await place(".welcome-home");
    for (const step of ["New notebook", "Import notes…"]) {
      await page.getByRole("button", { name: step, exact: true }).click();
      await page.locator("form.welcome-card").waitFor();
      assert.deepEqual(await place(".welcome-mark"), mark, `${width}: the mark stays for ${step}`);
      assert.deepEqual(await place("form.welcome-card"), column, `${width}: ${step} takes the place of the choices`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}: nothing scrolls sideways`);
      await page.getByRole("button", { name: "Back" }).click();
      await page.getByRole("button", { name: "New notebook" }).waitFor();
    }
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  // 12. Slice 2: both ways in, on both stores, at both viewports, in both
  // themes. Each cell uses a fresh browser context, so storage and the
  // no-WASM-before-click proof are independent. The fixture folder is made
  // through the same picker the app uses, then compared byte for byte and
  // tree for tree after it is opened.
  const stores = ["opfs", "indexeddb"];
  const screens = [[1440, 900], [412, 915]];
  const themes = ["light", "dark"];
  const shots = join(root, "test-results", "ui-b-welcome-slice2");
  if (options.screenshots) await mkdir(shots, { recursive: true });
  const matrix = [];
  for (const store of stores) {
    for (const [width, height] of screens) {
      for (const theme of themes) {
        const name = `${store}-${width}x${height}-${theme}`;
        const fixture = `slice2-${store}-${theme}`;
        const context = await browser.newContext({
          viewport: { width, height }, colorScheme: theme, reducedMotion: "reduce",
        });
        await context.addInitScript(({ store: mode, theme: modeTheme, fixture: folder }) => {
          try { localStorage.setItem("pkm-settings", JSON.stringify({ mode: modeTheme, density: "comfortable" })); } catch { /* about:blank */ }
          const getDirectory = navigator.storage?.getDirectory?.bind(navigator.storage);
          window.__ffGetDirectory = getDirectory;
          // Force the created vault into IndexedDB by hiding OPFS, while the
          // picker still uses the saved OPFS function for the folder fixture.
          if (mode === "indexeddb" && getDirectory) {
            Object.defineProperty(navigator.storage, "getDirectory", { value: undefined, configurable: true });
          }
          window.__ffSnapshot = async (dir) => {
            const out = {};
            const walk = async (handle, prefix) => {
              for await (const [entry, child] of handle.entries()) {
                const path = prefix + entry;
                if (child.kind === "directory") {
                  out[`${path}/`] = "dir";
                  await walk(child, `${path}/`);
                } else {
                  const file = await child.getFile();
                  const bytes = new Uint8Array(await file.arrayBuffer());
                  out[path] = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
                }
              }
            };
            await walk(dir, "");
            return out;
          };
          if (!getDirectory) return;
          window.showDirectoryPicker = async () => {
            const root = await getDirectory();
            const dir = await root.getDirectoryHandle(folder, { create: true });
            const note = await dir.getFileHandle("Note.md", { create: true });
            const writable = await note.createWritable();
            await writable.write("# Existing note\r\n\r\nKeep me byte for byte.\r\n");
            await writable.close();
            const sub = await dir.getDirectoryHandle("Sub", { create: true });
            const inner = await sub.getFileHandle("Other.md", { create: true });
            const nested = await inner.createWritable();
            await nested.write("# Nested\r\n");
            await nested.close();
            return dir;
          };
        }, { store, theme, fixture });
        try {
          // 12a. New notebook: the primary choice, no WASM before the click.
          const create = await context.newPage();
          const createErrors = [];
          create.on("pageerror", (error) => createErrors.push(error.message));
          let createClicked = false;
          const earlyWasm = [];
          create.on("request", (request) => {
            if (!createClicked && /\.wasm($|\?)/.test(request.url())) earlyWasm.push(request.url().split("/").pop());
          });
          await create.addInitScript(() => {
            new MutationObserver(() => {
              if (!window.__ffWelcomeAt && document.querySelector('button.welcome-choice[data-primary="true"]')) {
                window.__ffWelcomeAt = performance.now();
              }
            }).observe(document, { subtree: true, childList: true, attributes: true });
          });
          await create.goto(welcome);
          const primary = create.locator('button.welcome-choice[data-primary="true"]');
          await primary.waitFor();
          assert.equal(await primary.getAttribute("aria-label"), "New notebook with objects", `${name}: primary action`);
          assert.match(await primary.textContent(), /People, projects, books, each with its own list\./, `${name}: plain explanation`);
          assert.equal(await create.getByRole("button", { name: "Open a folder", exact: true }).count(), 1, `${name}: secondary action`);
          assert.equal(await create.locator(".welcome-profile, .welcome-slider").count(), 0, `${name}: no presets or sliders`);
          // The mark is set in the frame after the screen is drawn.
          await create.waitForFunction(() => performance.getEntriesByName("ff:welcome:interactive").length > 0, null, { timeout: 15000 });
          const before = await create.evaluate(() => ({
            interactive: performance.getEntriesByName("ff:welcome:interactive")[0]?.startTime ?? null,
            seen: window.__ffWelcomeAt ?? null,
            bytes: performance.getEntriesByType("resource")
              .filter((entry) => entry.name.startsWith(location.origin))
              .reduce((sum, entry) => sum + (entry.transferSize || entry.encodedBodySize || entry.decodedBodySize || 0), 0),
            wasm: performance.getEntriesByType("resource").filter((entry) => /\.wasm/.test(entry.name)).length,
          }));
          assert.deepEqual(earlyWasm, [], `${name}: no WASM request before the first click`);
          assert.equal(before.wasm, 0, `${name}: no WASM in the resource timeline before the first click`);
          assert.ok(before.interactive !== null && before.interactive >= 0 && before.interactive < 15000,
            `${name}: Welcome interactive in ${before.interactive} ms`);
          matrix.push({ name, action: "new notebook", interactiveMs: Math.round(before.interactive),
            seenMs: Math.round(before.seen), bytesBeforeClick: before.bytes, wasmBeforeClick: 0 });
          if (options.screenshots) await create.screenshot({ path: join(shots, `${name}-welcome.png`), animations: "disabled" });
          createClicked = true;
          await primary.click();
          await create.getByLabel("Name", { exact: true }).fill(`Slice2 ${store} ${theme}`);
          const submit = create.getByRole("button", { name: "Create notebook", exact: true });
          await submit.waitFor({ state: "visible" });
          assert.equal(await submit.isEnabled(), true, `${name}: create is enabled`);
          if (options.screenshots) await create.screenshot({ path: join(shots, `${name}-form.png`), animations: "disabled" });
          await submit.click();
          await create.waitForFunction(() => window.pkmSpike?.store);
          const made = await create.evaluate(async () => ({
            kind: window.pkmSpike.store.kind,
            marker: JSON.parse(new TextDecoder().decode(await window.pkmSpike.store.readBytes(".frostflake/notebook.json"))),
            wasm: performance.getEntriesByType("resource").filter((entry) => /\.wasm/.test(entry.name))
              .map((entry) => entry.name.split("/").pop().split("?")[0]),
          }));
          assert.deepEqual(made.marker, { version: 1, kind: "objects" }, `${name}: object notebook marker`);
          assert.equal(made.kind, store, `${name}: store is ${store}`);
          assert.ok(made.wasm.includes("pkm_web.wasm"), `${name}: core loads on Create`);
          assert.deepEqual(createErrors, [], `${name}: no page errors creating`);
          await create.close();

          // 12b. Open a folder: no write of any kind, no marker, no WASM
          // before the click. The same fixture is compared tree and bytes.
          const open = await context.newPage();
          const openErrors = [];
          open.on("pageerror", (error) => openErrors.push(error.message));
          let openClicked = false;
          const openEarlyWasm = [];
          open.on("request", (request) => {
            if (!openClicked && /\.wasm($|\?)/.test(request.url())) openEarlyWasm.push(request.url().split("/").pop());
          });
          await open.goto(welcome);
          const secondary = open.getByRole("button", { name: "Open a folder", exact: true });
          await secondary.waitFor();
          assert.equal(await secondary.getAttribute("data-primary"), null, `${name}: open is secondary`);
          const openBefore = await open.evaluate(() => performance.getEntriesByType("resource")
            .filter((entry) => entry.name.startsWith(location.origin))
            .reduce((sum, entry) => sum + (entry.transferSize || entry.encodedBodySize || entry.decodedBodySize || 0), 0));
          assert.deepEqual(openEarlyWasm, [], `${name}: no WASM request before opening`);
          matrix.push({ name, action: "open a folder", interactiveMs: null,
            seenMs: null, bytesBeforeClick: openBefore, wasmBeforeClick: 0 });
          if (options.screenshots) await open.screenshot({ path: join(shots, `${name}-welcome-open.png`), animations: "disabled" });
          await open.evaluate(() => { window.__ffFixture = null; });
          await open.evaluate(async () => { window.__ffFixture = await window.showDirectoryPicker(); });
          const beforeTree = await open.evaluate(async () => await window.__ffSnapshot(window.__ffFixture));
          openClicked = true;
          await secondary.click();
          await open.getByRole("dialog").getByRole("button", { name: /^Only read/ }).click();
          await open.waitForFunction(() => window.pkmSpike?.host?.capabilities);
          await open.waitForFunction(() => new URL(location.href).searchParams.has("dir"));
          const afterTree = await open.evaluate(async (folder) => window.__ffSnapshot(
            await (await window.__ffGetDirectory()).getDirectoryHandle(folder)), fixture);
          assert.deepEqual(afterTree, beforeTree, `${name}: opening a folder changes no byte and creates no file`);
          assert.equal(Object.keys(afterTree).some((path) => path.startsWith(".frostflake/")), false,
            `${name}: no notebook marker in an opened folder`);
          assert.equal(await open.evaluate(async () => (await window.pkmSpike.host.capabilities()).write), false,
            `${name}: an opened folder stays read-only`);
          assert.match(await open.evaluate(async () => (await window.pkmSpike.host.readNote("Note.md")).source), /Existing note/,
            `${name}: existing notes read in place`);
          if (options.screenshots) await open.screenshot({ path: join(shots, `${name}-opened.png`), animations: "disabled" });
          assert.deepEqual(openErrors, [], `${name}: no page errors opening`);
          await open.close();
        } finally {
          await context.close();
        }
      }
    }
  }
  for (const row of matrix) {
    console.log(`welcome matrix ${row.name} ${row.action}: interactive=${row.interactiveMs ?? "n/a"} ms, `
      + `bytes before click=${row.bytesBeforeClick}, wasm before click=${row.wasmBeforeClick}`);
  }
  assert.equal(matrix.length, stores.length * screens.length * themes.length * 2, "every store × viewport × theme × action ran");

  assert.deepEqual(errors, []);
  console.log(`web welcome: 12 scenarios passed (${options.browser})`);
  if (options.screenshots) {
    const evidence = join(root, "test-results", "ui-b-welcome");
    await mkdir(evidence, { recursive: true });
    for (const [width, height] of [[1440, 900], [1280, 720], [412, 915], [360, 800]]) {
      for (const theme of ["light", "dark"]) {
        for (const density of ["comfortable", "compact"]) {
          const sample = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: "reduce" });
          const app = await sample.newPage();
          await app.addInitScript(({ theme, density }) => {
            localStorage.setItem("pkm-settings", JSON.stringify({ mode: theme, density }));
          }, { theme, density });
          await app.goto(welcome);
          const createButton = app.getByRole("button", { name: "New notebook with objects", exact: true });
          await createButton.waitFor();
          const v9 = await sample.newPage();
          await v9.goto(`${url}v9.html?page=welcome&surface=app&theme=${theme}&density=${density}`);
          await v9.evaluate(({ theme, density }) => Object.assign(document.documentElement.dataset, { theme, density }), { theme, density });
          const name = `${width}x${height}-${theme}-${density}`;
          await app.screenshot({ path: join(evidence, `${name}-welcome-app.png`), animations: "disabled" });
          await v9.screenshot({ path: join(evidence, `${name}-welcome-v9.png`), animations: "disabled" });
          // The import wizard in both themes, both densities, desktop and phone.
          await app.getByRole("button", { name: "Import notes…" }).click();
          await app.locator("[data-import-wizard]").waitFor();
          assert.ok(await app.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "import wizard overflows horizontally");
          await app.screenshot({ path: join(evidence, `${name}-import-app.png`), animations: "disabled" });
          await app.reload();
          await createButton.waitFor();
          await createButton.click();
          // The design draft still carries its own earlier labels; select its
          // first welcome card by structure, not by the app's new copy.
          await v9.locator('#welcome-preview .welcome-choice').first().click();
          assert.ok(await app.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "create vault overflows horizontally");
          await app.screenshot({ path: join(evidence, `${name}-create-app.png`), animations: "disabled" });
          await v9.screenshot({ path: join(evidence, `${name}-create-v9.png`), animations: "disabled" });
          // The shared sync panel in the browser: both themes, both densities,
          // desktop and phone widths, with the desktop-app note.
          await app.getByRole("button", { name: "Create notebook", exact: true }).click();
          await app.waitForFunction(() => window.pkmSpike?.store);
          // A newly opened note hides the phone dock; reload into the vault's
          // list view and return to Home before looking for Settings.
          if (width <= 820) {
            await app.reload();
            await app.waitForFunction(() => window.pkmSpike?.store);
            const dock = app.getByRole("navigation", { name: "Main" });
            await dock.waitFor({ state: "visible" });
            await dock.getByRole("button", { name: "Explorer" }).click();
          }
          await app.getByRole("button", { name: "Settings" }).click();
          // Phones open Settings as a dialog and start on Appearance; desktop
          // uses the settings workspace with its section navigation visible.
          const phone = width <= 820;
          const panel = phone
            ? app.getByRole("dialog", { name: "Settings" })
            : app.locator(".settings-workspace");
          await panel.waitFor();
          if (phone) {
            const back = panel.getByRole("button", { name: "Back to settings sections" });
            if (await back.count()) await back.click();
          }
          await panel.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Sync" }).click();
          await panel.getByRole("button", { name: "Self-hosted", exact: true }).click();
          await app.getByRole("button", { name: "Set up sync on this device", exact: true }).waitFor();
          await panel.screenshot({ path: join(evidence, `${name}-sync-app.png`), animations: "disabled" });
          await sample.close();
        }
      }
    }
  }
} finally {
  await browser.close();
  server.close();
}