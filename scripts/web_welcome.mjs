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
const dist = join(root, "apps/web/dist");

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
    await page.getByRole("button", { name: "Create a notebook" }).click();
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
  await page.goto(url);
  await page.getByRole("button", { name: "Create a notebook" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Open a folder of notes…" }).count(), canPick ? 1 : 0);
  assert.deepEqual(await vaultList(), []);
  if (!canPick) {
    assert.equal(await page.getByRole("button", { name: "Open a folder · Planned" }).isDisabled(), true);
    assert.match(await page.getByRole("button", { name: "Open a folder · Planned" }).textContent(), /Planned/);
  }
  const snow = page.getByRole("button", { name: "Snowfall" });
  await snow.click();
  assert.equal(await snow.getAttribute("aria-pressed"), "false");
  await page.reload();
  await snow.waitFor();
  assert.equal(await snow.getAttribute("aria-pressed"), "false", "snowfall preference survives a restart");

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
    await page.goto(url);
    await page.getByRole("button", { name: "Open a folder of notes…" }).click();
    await page.waitForFunction(() => new URL(location.href).searchParams.has("dir"));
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
    await page.goto(url);
  }

  // 2. Creating a vault opens it in a store of its own; a note written there
  // survives a reload.
  await create("Field notes");
  await page.waitForFunction(() => window.pkmSpike?.store);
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
  assert.ok(expected.includes("Notes/Start here.md") && expected.includes("Templates/Person.md") && !expected.includes(".frostflake/types.json"));
  // The sidebar header carries the vault's name, not its storage.
  assert.equal(await page.locator("header .subtitle").textContent(), "Field notes");

  // Local device sync needs the desktop mesh transport. The browser explains
  // that plainly instead of offering a disabled "Planned" control.
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Sync" }).click();
  await page.locator(".sync-setup-note").waitFor();
  assert.equal(await page.locator(".sync-setup-note").textContent(),
    "To use your notes on your phone, set up a sync server here, then open the join link on your phone.");
  assert.equal(await page.getByRole("button", { name: "Set up local network sync" }).count(), 0);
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
  assert.ok(secondPaths.includes("Notes/Start here.md") && secondPaths.length > 20, JSON.stringify(secondPaths));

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
  await page.getByRole("button", { name: "Create a notebook" }).waitFor();

  // 6. Deleting asks first; Keep changes nothing, Delete removes the entry
  // and the vault's notes, and leaves the other vault alone.
  // Each vault has a private snapshot directory beside it. Deleting a vault
  // keeps its snapshots: the safety net never discards held user bytes.
  assert.deepEqual(await storeNames(), [
    `notes-${first}`, `notes-${first}-snapshots`, `notes-${second}`, `notes-${second}-snapshots`,
  ].sort());
  await recent.getByRole("button", { name: "Delete Field notes" }).click();
  const confirm = page.getByRole("group", { name: "Delete Field notes" });
  await confirm.getByRole("button", { name: "Keep" }).click();
  assert.equal((await vaultList()).length, 2);
  await recent.getByRole("button", { name: "Delete Field notes" }).click();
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

  // 8. New note uses the host in an empty vault and can open a chosen Markdown template.
  await page.goto(url);
  await page.getByRole("button", { name: "Create a notebook" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Scratch");
  await page.getByRole("checkbox", { name: "Include starter notes for your notebook" }).uncheck();
  await page.getByRole("button", { name: "Create notebook" }).click();
  await page.waitForFunction(() => window.pkmSpike?.store);
  const filesWithoutStarters = await page.evaluate(() => window.pkmSpike.store.list());
  assert.ok(filesWithoutStarters.includes(".frostflake/notebook.json"));
  assert.ok(filesWithoutStarters.every((path) => path === ".frostflake/notebook.json"
    || path.startsWith("Templates/") || path.startsWith("Views/")));
  await page.evaluate(() => window.pkmSpike.store.put("Templates/Entry.md",
    new TextEncoder().encode("# {{title}}\r\n\r\nTemplate body.\r\n")));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store);
  const sidebar = page.getByRole("navigation", { name: "Vault", exact: true });
  const openNewNote = async () => {
    const trigger = sidebar.getByRole("button", { name: /^(New note|New object)$/ });
    const opensMenu = await trigger.getAttribute("aria-haspopup") === "menu";
    await trigger.click();
    if (opensMenu) await page.getByRole("menuitem", { name: "New note", exact: true }).click();
  };
  await openNewNote();
  const note = page.getByRole("dialog", { name: "New note" });
  await note.getByLabel("Title", { exact: true }).fill("Field entry");
  await note.getByRole("button", { name: "Create note" }).click();
  await page.getByRole("tab", { name: "Field entry", selected: true }).waitFor();
  await page.locator('.note-header[data-path="Notes/Field entry.md"]').waitFor({ state: "attached" });
  const fieldEntry = await page.evaluate(async () => new TextDecoder().decode((await window.pkmSpike.store.read("Notes/Field entry.md")).bytes));
  assert.match(fieldEntry, /^---\ntype: Note\n[\s\S]*?\n---\n# Field entry\n/);
  await openNewNote();
  await note.getByLabel("Title", { exact: true }).fill("Field entry");
  await note.getByRole("button", { name: "Create note" }).click();
  await note.getByRole("alert").waitFor();
  assert.deepEqual((await page.evaluate(() => window.pkmSpike.store.list())).sort(), [...filesWithoutStarters, "Notes/Field entry.md", "Templates/Entry.md"].sort());
  await note.getByRole("button", { name: "Cancel" }).click();
  await note.waitFor({ state: "detached" });
  await openNewNote();
  await note.getByLabel("Title", { exact: true }).fill("From template");
  await note.locator("details > summary").click();
  await note.getByLabel("Folder", { exact: true }).selectOption("Templates");
  await note.getByLabel("Template", { exact: true }).selectOption("Templates/Entry.md");
  await note.getByRole("button", { name: "Create note" }).click();
  await page.getByRole("tab", { name: "From template", selected: true }).waitFor();
  await page.locator('.note-header[data-path="Notes/From template.md"]').waitFor({ state: "attached" });
  const templateBytes = await page.evaluate(async () => new TextDecoder().decode((await window.pkmSpike.store.read("Notes/From template.md")).bytes));
  assert.equal(templateBytes, "---\r\ntype: Note\r\n---\r\n# From template\r\n\r\nTemplate body.\r\n");

  // 9. Join makes a local copy only after confirmation and enters the real pairing form.
  await page.goto(url);
  await page.getByRole("button", { name: "Join a synced notebook", exact: true }).click();
  assert.deepEqual((await vaultList()).map(({ name }) => name).sort(), ["Garden", "Scratch"]);
  await page.getByLabel("Name", { exact: true }).fill("Paired notes");
  await page.getByRole("button", { name: "Create local copy" }).click();
  await page.getByRole("form", { name: "Join a server vault" }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.pkmSpike.store.list()), []);
  assert.notEqual(openedId(), second);
  assert.equal(new URL(page.url()).searchParams.has("setup"), false, "the one-time join entry is consumed");

  // 10. Object notebooks retain their marker when starter notes are off.
  await page.goto(url);
  await page.getByRole("button", { name: "Create a notebook" }).click();
  await page.getByLabel("Name").fill("Notebook without starters");
  await page.getByLabel("Include starter notes for your notebook").uncheck();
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

  // Import surface on web: the wizard opens, states that a local source
  // On the web the wizard offers both pickers, keeps the source read-only and
  // says nothing about a desktop app: the browser host writes into a new vault.
  await page.goto(url);
  await page.getByRole("button", { name: "Create a notebook" }).waitFor();
  await page.getByRole("button", { name: "Import notes…" }).click();
  await page.getByRole("heading", { name: "Import notes…" }).waitFor();
  const importText = await page.locator("[data-import-wizard]").textContent();
  assert.doesNotMatch(importText, /UNAVAILABLE|available in the desktop app/);
  await page.getByRole("button", { name: "Choose folder…" }).waitFor();
  await page.getByRole("button", { name: "Choose ZIP…" }).waitFor();
  assert.equal(await page.getByLabel("Source folder or Notion export ZIP").getAttribute("readonly") !== null, true);
  await page.getByLabel("New vault name").fill("Imported vault");
  assert.equal(await page.getByRole("button", { name: "Preview import" }).isDisabled(), true);
  assert.equal(await page.getByRole("button", { name: "Run import" }).isDisabled(), true);
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "Create a notebook" }).waitFor();

  assert.deepEqual(errors, []);
  console.log(`web welcome: 11 scenarios passed (${options.browser})`);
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
          await app.goto(url);
          const createButton = app.getByRole("button", { name: "Create a notebook", exact: true });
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
          await v9.locator('[data-welcome="Create a notebook"], [data-w-action="welcome:create"]').first().click();
          assert.ok(await app.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "create vault overflows horizontally");
          await app.screenshot({ path: join(evidence, `${name}-create-app.png`), animations: "disabled" });
          await v9.screenshot({ path: join(evidence, `${name}-create-v9.png`), animations: "disabled" });
          // The shared sync panel in the browser: both themes, both densities,
          // desktop and phone widths, with the desktop-app note.
          await app.getByRole("button", { name: "Create notebook", exact: true }).click();
          await app.waitForFunction(() => window.pkmSpike?.store);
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
          await app.locator(".sync-setup-note").waitFor();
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