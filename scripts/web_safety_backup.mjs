#!/usr/bin/env node
// Web Safety backup journey: the real module on both browser stores, then the
// Settings → Safety panel with a real download and screenshots on desktop and
// phone. The built ZIP is checked for its date-only name and ZIP signature.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { openPhoneSettings } from "./web_phone.mjs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { browser: { type: "string", default: "chromium" } } });
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/web");
const require = createRequire(resolve(webRoot, "package.json"));
const playwright = require("playwright");
const { createServer } = require("vite");
const browserType = playwright[values.browser];
assert.ok(browserType, `Unknown browser ${values.browser}`);

const server = await createServer({ root: webRoot, configFile: resolve(webRoot, "vite.config.ts"),
  server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const url = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await browserType.launch();
const evidence = resolve(dirname(fileURLToPath(import.meta.url)), "../test-results");
await mkdir(evidence, { recursive: true });
try {
  // 1. The module on a synthetic store: Unicode names, CRLF bytes and the
  // exclusions that keep .git and build output out of a user backup.
  {
    const page = await browser.newPage();
    const result = await page.goto(url).then(() => page.evaluate(async () => {
      const { MemoryStore } = await import("/src/memory-store.ts");
      const backup = await import("/src/backup.ts");
      const store = new MemoryStore();
      await store.put("Poznámka — červenec.md", new TextEncoder().encode("první\r\ndruhý\r\n"));
      // As large as a real screenshot: its bytes must not go through one call as arguments.
      const picture = new Uint8Array(700_000).fill(7);
      picture.set([137, 80, 78, 71, 0, 13, 10, 26]);
      await store.put("Přílohy/obrázek 🔒.png", picture);
      await store.put(".git/config", new TextEncoder().encode("remote origin"));
      await store.put(".trash/gone.md", new TextEncoder().encode("gone"));
      const before = await store.files();
      const made = await backup.buildBackup(store, { includeTrash: false }, new Date("2026-12-15T12:00:00Z"));
      const verified = await backup.verifyBackupZip(made.bytes, made.manifest);
      let refused = false;
      const damaged = made.bytes.slice();
      const at = damaged.findIndex((byte, index) => byte === 0x0d && damaged[index + 1] === 0x0a);
      if (at > 0) damaged[at + 2] ^= 0x40;
      try { backup.readBackupZip(damaged); } catch { refused = true; }
      return {
        name: made.name, entries: made.manifest.entries.map((row) => row.path),
        size: made.bytes.length, magic: Array.from(made.bytes.slice(0, 2)), verified, refused,
        unchanged: JSON.stringify(before) === JSON.stringify(await store.files()),
      };
    }));
    assert.ok(result, "module page loaded");
    assert.equal(result.name, "frostflake-backup-2026-12-15.zip");
    assert.deepEqual(result.magic, [0x50, 0x4b]);
    assert.deepEqual(result.entries, ["Poznámka — červenec.md", "Přílohy/obrázek 🔒.png"]);
    assert.equal(result.verified, true);
    assert.equal(result.refused, true, "a damaged ZIP is refused");
    assert.equal(result.unchanged, true, "the vault store was not modified");
    console.log("web backup module: Unicode + CRLF round trip, exclusions, damaged ZIP refused");
    await page.close();
  }

  // 2. The panel in the real app. `?store=opfs` gives the harness a store.
  for (const [label, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
    const context = await browser.newContext({ viewport, acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${url}?store=opfs`);
    await page.waitForFunction(() => window.pkmSpike);
    await page.evaluate(async () => {
      const bytes = new TextEncoder().encode("# Safety\r\nA note with diakritiku.\r\n");
      const { store } = window.pkmSpike;
      await store.put("Safety note.md", bytes);
      for (const [path, size] of [["Files/a.png", 900_000], ["Files/b.pdf", 500_000], ["Files/c.mp3", 700_000],
        ["Plan.canvas", 40_000], [".trash/old.md", 60_000]]) await store.put(path, new Uint8Array(size).fill(7));
    });
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    // The phone shell mounts after the spike; Settings is in Home's menu. The desktop workspace has a direct button.
    if (label === "phone") {
      await page.locator(".phone-shell").waitFor();
      await openPhoneSettings(page);
    } else await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = label === "phone"
      ? page.getByRole("dialog", { name: "Settings" })
      : page.getByRole("region", { name: "Settings" });
    await settings.waitFor();
    await settings.getByRole("button", { name: "Safety", exact: true }).click();
    await page.getByRole("button", { name: "Back up now" }).waitFor();
    assert.match(await page.locator(".safety-settings").innerText(), /Keep backups/);
    assert.match(await page.locator(".safety-settings").innerText(), /Recently deleted/);
    assert.match(await page.locator(".safety-settings").innerText(), /Keep older versions/);
    // Persistent storage (December 20): the browser's answer is shown.
    const persistence = page.locator(".safety-settings [data-persistence]");
    await page.locator('.safety-settings [data-persistence]:not([data-persistence="loading"])').waitFor();
    assert.match(await persistence.getAttribute("data-persistence"), /^(persisted|best-effort|unsupported)$/);
    assert.match(await page.locator(".safety-settings").innerText(), /Persistent storage/);
    // What the vault takes, by kind, and how many older versions stay.
    const storage = page.locator(".storage-use");
    await storage.locator("dl > div").first().waitFor();
    assert.match(await storage.innerText(), /Notes\s*\d+ files?\s*[\d.,]+ (bytes|KB)/);
    assert.deepEqual((await storage.locator("dt").allInnerTexts()).map((text) => text.replace(/\s*\d+ files?$/, "")),
      ["Notes", "Canvases, drawings, tables and artifacts", "Pictures", "Audio and video", "PDFs", "Trash"]);
    const keep = page.getByRole("group", { name: "Keep older versions" });
    const row = page.locator('[data-setting="Keep older versions"]');
    assert.equal(await keep.getByRole("button", { name: "Fewer over time" }).getAttribute("aria-pressed"), "true");
    await keep.getByRole("button", { name: "Save space" }).click();
    assert.match(await row.innerText(), /last 2 days.*500 MB/s);
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await page.getByText("There is nothing to remove yet.").waitFor();
    await keep.getByRole("button", { name: "All", exact: true }).click();
    assert.match(await row.innerText(), /Every version stays/);
    assert.equal(await page.getByRole("button", { name: "Remove", exact: true }).count(), 0);
    await keep.getByRole("button", { name: "Fewer over time" }).click();
    await storage.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(evidence, `storage-${label}.png`) });
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Back up now" }).click();
    const saved = await download;
    assert.match(saved.suggestedFilename(), /^frostflake-backup-\d{4}-\d{2}-\d{2}\.zip$/);
    assert.doesNotMatch(saved.suggestedFilename(), /token|secret|Safety|opfs/);
    const path = await saved.path();
    const bytes = await readFile(path);
    assert.equal(bytes[0], 0x50);
    assert.equal(bytes[1], 0x4b);
    await page.waitForFunction(() => document.querySelector(".safety-status")?.textContent.includes("Verified"));
    assert.deepEqual(errors, [], `${label}: no page errors`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `${label}: no horizontal overflow`);
    await page.screenshot({ path: join(evidence, `safety-net-backup-${label}.png`) });
    console.log(`${label}: Settings Safety panel, date-only ZIP download, no overflow`);
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
}
