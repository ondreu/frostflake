#!/usr/bin/env node
// A pre-existing web vault (seeded the way older builds wrote it) is opened
// with the current bundle and every everyday action is exercised. The probe
// fails on the first raw browser storage error or wrong "note no longer
// exists" message, naming the step. Needs `npm --prefix apps/web run build`.
//
//   node scripts/web_preexisting_vault.mjs [--browser chromium] [--store opfs|indexeddb]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    browser: { type: "string", default: "chromium" },
    store: { type: "string", default: "opfs" },
  },
});
assert.ok(options.store === "opfs" || options.store === "indexeddb", `--store must be opfs or indexeddb`);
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

const RAW = /requested file or directory|requested browser resource|NotReadableError|NotFoundError|not_found/i;
const MISSING = /no longer exists|was moved to Trash/i;
const browser = await browserType.launch();
const findings = [];
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });

  async function check(step) {
    const text = await page.evaluate(() => document.body.innerText);
    const raw = RAW.exec(text)?.[0] ?? "";
    const missing = MISSING.exec(text)?.[0] ?? "";
    const pageErrors = errors.splice(0);
    if (raw || missing || pageErrors.length) {
      findings.push({ step, raw, missing, pageErrors, text: text.slice(0, 600) });
    }
  }
  async function ready() {
    await page.waitForFunction(() => window.pkmSpike?.host, null, { timeout: 30_000 });
  }

  await page.goto(url);
  await page.getByRole("button", { name: "Create a notebook" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Old notebook");
  await page.getByRole("button", { name: "Create notebook" }).click();
  await ready();
  await check("create vault");

  // Seed a long-lived vault: nested folders, a hidden config, a daily note
  // and a trash copy, as older builds left them in OPFS / IndexedDB.
  const paths = await page.evaluate(async () => {
    const encoder = new TextEncoder();
    const files = {
      "Start here.md": "# Start here\n\nWelcome.\n",
      "Projects/Atlas.md": "# Atlas\n\nOld note.\n",
      "Projects/Deep/Old.md": "# Old\n",
      "Daily/2026-12-17.md": "# 2026-12-17\n",
      "Inbox/Welcome capture.md": "# Capture\n",
      ".frostflake/pinned.json": "{\"pinned\":[\"Start here.md\"]}\n",
      ".obsidian/app.json": "{}\n",
      "Trash/Old note. 1700000000000.md": "# Trash\n",
    };
    await Promise.all(Object.entries(files).map(([path, text]) => window.pkmSpike.store.put(path, encoder.encode(text))));
    return (await window.pkmSpike.store.list()).sort();
  });
  const notes = paths.filter((path) => /\.md$/i.test(path));
  await page.reload();
  await ready();
  await check("reload seeded vault");

  // A Welcome notebook is an object notebook: it has no Files tree, so each
  // note opens from the quick switcher, which lists every note but templates
  // (a type's definition is changed in Settings, never opened as a note).
  const switcherRow = async (path) => {
    // Right after a reload the shortcut can arrive before the app listens for it.
    const search = page.getByRole("combobox").last();
    for (let attempt = 0; ; attempt += 1) {
      await page.keyboard.press("Control+k");
      try { await search.waitFor({ timeout: 3_000 }); break; }
      catch (error) { if (attempt >= 9) throw error; }
    }
    await search.fill(path.split("/").pop().replace(/\.md$/i, ""));
    const row = page.locator(`li[role="option"][title="${path}"]`).first();
    await row.waitFor();
    return row;
  };
  for (const path of notes.filter((note) => !note.startsWith("Templates/"))) {
    await (await switcherRow(path)).click();
    await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached", timeout: 10_000 });
    await page.waitForFunction((wanted) => document.querySelector(".note-header")?.dataset.path === wanted
      && document.querySelector("p.status")?.textContent !== "Opening note…", path, { timeout: 10_000 });
    await check(`open ${path}`);
  }

  // A note created now, in a folder created now, exercises the write path
  // through the same snapshot wrapper an older vault uses.
  const created = await page.evaluate(async () => {
    const host = window.pkmSpike.host;
    return host.createNote({ title: "Fresh note", folder: "Fresh" })
      .then((note) => note.path, (error) => error?.message ?? String(error));
  });
  const freshPath = typeof created === "string" && created.endsWith(".md") ? created : "Fresh note.md";
  if (freshPath === "Fresh note.md" && created !== "Fresh note.md") findings.push({ step: "create folder+note", raw: created });
  await page.reload();
  await ready();
  await check("create folder+note");

  // Import, rename, delete and restore through the host, as the shared UI
  // calls it (the raw DOM error is what this probe is looking for).
  await page.evaluate(async () => {
    const host = window.pkmSpike.host;
    window.pkmImportResult = {};
    try {
      window.pkmImportResult.import = await host.importAttachment({
        name: "Import.png", bytes: new Uint8Array([137, 80, 78, 71, 0, 1, 255]), folder: "Fresh",
      });
    } catch (error) { window.pkmImportResult.import = { error: error?.message ?? String(error) }; }
  });
  await check("import");
  const imported = await page.evaluate(() => window.pkmImportResult);
  if (imported.import?.error) findings.push({ step: "import", raw: imported.import.error });

  await page.evaluate(async () => {
    const host = window.pkmSpike.host;
    const note = await host.readNote("Projects/Atlas.md");
    window.pkmRenameResult = await host.renameNote({ path: note.path, newTitle: "Atlas renamed" })
      .then(() => "ok", (error) => error?.message ?? String(error));
  });
  await check("rename");
  const renamed = await page.evaluate(() => window.pkmRenameResult);
  if (renamed !== "ok") findings.push({ step: "rename", raw: renamed });

  await page.evaluate(async (path) => {
    const host = window.pkmSpike.host;
    window.pkmDeleteResult = await host.readNote(path)
      .then((note) => host.deleteNote({ path: note.path, expectedRevision: note.revision }))
      .then(() => "ok", (error) => error?.message ?? String(error));
  }, freshPath);
  await check("delete");
  const deleted = await page.evaluate(() => window.pkmDeleteResult);
  if (deleted !== "ok") findings.push({ step: "delete", raw: deleted });
  await page.evaluate(async (path) => {
    const host = window.pkmSpike.host;
    const trash = await host.listTrash();
    const row = trash.find((entry) => entry.originalPath === path);
    window.pkmRestoreResult = row
      ? await host.restoreFromTrash(row.trashPath).then(() => "ok", (error) => error?.message ?? String(error))
      : "no trash row";
  }, freshPath);
  await check("restore");
  const restored = await page.evaluate(() => window.pkmRestoreResult);
  if (restored !== "ok") findings.push({ step: "restore", raw: restored });

  // A still-present note can get a browser-level NotFoundError from a stale
  // OPFS handle after an older layout or a second tab. It must never be
  // reported as a note that no longer exists.
  await page.evaluate(() => {
    const store = window.pkmSpike.store;
    const original = store.read.bind(store);
    let once = true;
    store.read = (path) => {
      if (path === "Inbox/Welcome capture.md" && once) {
        once = false;
        throw new DOMException("A requested file or directory could not be found at the time an operation was processed.", "NotFoundError");
      }
      return original(path);
    };
  });
  const transient = await page.evaluate(async () => {
    try { await window.pkmSpike.host.readNote("Inbox/Welcome capture.md"); return "ok"; }
    catch (error) { return { code: error?.code, message: error?.message ?? String(error) }; }
  });
  if (transient === "ok" || transient.code !== "host_unavailable"
    || /no longer exists|moved or deleted|requested file|NotFoundError/i.test(transient.message)) {
    findings.push({ step: "existing note with a transient browser NotFoundError", raw: JSON.stringify(transient) });
  }
  await (await switcherRow("Inbox/Welcome capture.md")).click();
  await check("existing note with a transient browser NotFoundError");
  const transientStatus = await page.locator("p.status").textContent();
  if (/no longer exists|moved to Trash/i.test(transientStatus ?? "")) {
    findings.push({ step: "existing note with a transient browser NotFoundError", raw: transientStatus });
  }
  await page.evaluate(() => {
    const store = window.pkmSpike.store;
    delete store.read;
  });
  await page.reload();
  await ready();

  // A path that really vanished must get plain words, not the app's generic
  // "no longer exists" line, and the file list must drop it on the next load.
  // The switcher keeps the list it loaded when it opened, so its row is stale.
  const vanished = await switcherRow("Projects/Deep/Old.md");
  await page.evaluate(() => window.pkmSpike.store.remove("Projects/Deep/Old.md"));
  await vanished.click();
  await page.waitForFunction(() => /moved or deleted|temporarily unavailable|no longer exists/i
    .test(document.querySelector("p.status")?.textContent ?? ""), null, { timeout: 10_000 });
  await check("truly vanished note");
  const goneStatus = await page.locator("p.status").textContent();
  if (!/moved or deleted/i.test(goneStatus ?? "")) {
    findings.push({ step: "truly vanished note", raw: goneStatus });
  }
  await page.reload();
  await ready();
  const stillListed = await page.evaluate(() => window.pkmSpike.host.listPaths()
    .then((paths) => paths.includes("Projects/Deep/Old.md"), () => "unreadable"));
  if (stillListed === true) findings.push({ step: "vanished note still in tree", raw: "Projects/Deep/Old.md" });

  // Raw browser text from a failed enumeration must be shaped by the host.
  await page.evaluate(() => {
    const store = window.pkmSpike.store;
    store.list = async () => {
      throw new DOMException("A requested file or directory could not be found at the time an operation was processed.", "NotFoundError");
    };
  });
  const listError = await page.evaluate(async () => {
    try { await window.pkmSpike.host.listPaths(); return "ok"; }
    catch (error) { return error?.message ?? String(error); }
  });
  if (RAW.test(listError)) findings.push({ step: "listPaths raw browser error", raw: listError });
  await page.reload();
  await ready();

  // Theme reload, then a second tab racing on the same note.
  await page.evaluate(() => localStorage.setItem("pkm-settings", JSON.stringify({ mode: "dark" })));
  await page.reload();
  await ready();
  await check("theme reload");
  const second = await context.newPage();
  second.on("pageerror", (error) => errors.push(`tab2: ${error.message}`));
  await second.goto(page.url());
  await second.waitForFunction(() => window.pkmSpike?.host, null, { timeout: 30_000 });
  await check("two tabs open");
  await Promise.all([page, second].map((tab, index) => tab.evaluate(async (i) => {
    const note = await window.pkmSpike.host.readNote("Start here.md");
    return window.pkmSpike.host.editNote({
      path: note.path, revision: note.revision,
      patches: [{ startByte: 0, endByte: 0, replacement: `Tab ${i}. ` }],
    }).then((saved) => saved?.kind ?? "ok", (error) => error?.message ?? String(error));
  }, index)));
  await check("two tabs edit");
  await context.close();
} finally {
  await browser.close();
  server.close();
}

if (findings.length) {
  for (const finding of findings) console.log(JSON.stringify(finding));
  assert.fail(`${findings.length} pre-existing-vault symptom(s): ${findings.map((f) => f.step).join(", ")}`);
}
console.log(`web_preexisting_vault (${options.store}): ok`);
