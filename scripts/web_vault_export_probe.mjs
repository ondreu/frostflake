#!/usr/bin/env node
// Settings → Vault → "Export my vault" as a user meets it, on desktop and
// phone and in both ways the browser can save: a file the user picks, and a
// download. The saved ZIP is read by Python's own zipfile. Synthetic vault.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { openPhoneSettings } from "./web_phone.mjs";

const { values } = parseArgs({ options: { browser: { type: "string", default: "chromium" } } });
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/web");
const require = createRequire(resolve(webRoot, "package.json"));
const { createServer } = require("vite");
const server = await createServer({ root: webRoot, configFile: resolve(webRoot, "vite.config.ts"), server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const url = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await require("playwright")[values.browser].launch();
const evidence = resolve(dirname(fileURLToPath(import.meta.url)), "../test-results/vault-export");
await mkdir(evidence, { recursive: true });

const read = (file) => JSON.parse(execFileSync("python3", ["-I", "-c",
  "import sys,zipfile,json,hashlib\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({i.filename:hashlib.sha256(z.read(i)).hexdigest() for i in z.infolist()}))", file], { encoding: "utf8" }));

try {
  for (const [label, viewport, picker, store] of [["desktop", { width: 1440, height: 900 }, true, "opfs"], ["phone", { width: 390, height: 844 }, false, "opfs"], ["indexeddb", { width: 1440, height: 900 }, false, "indexeddb"]]) {
    const context = await browser.newContext({ viewport, acceptDownloads: true, deviceScaleFactor: 2, hasTouch: label === "phone", isMobile: label === "phone" && values.browser === "chromium" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // A test cannot answer the system's save dialog: the picked file lies in this browser's own storage.
    await page.addInitScript((picker) => {
      if (!picker) { delete window.showSaveFilePicker; return; }
      window.showSaveFilePicker = async ({ suggestedName }) => {
        window.asked = suggestedName;
        if (window.pickNothing) throw new DOMException("closed", "AbortError");
        return (await (await navigator.storage.getDirectory()).getDirectoryHandle("picked", { create: true })).getFileHandle("mine.zip", { create: true });
      };
    }, picker);
    await page.goto(`${url}?store=${store}`);
    await page.waitForFunction(() => window.pkmSpike);
    const wanted = await page.evaluate(async () => {
      const { store } = window.pkmSpike;
      const text = (value) => new TextEncoder().encode(value);
      const files = { "Notes/Poznámka — červenec.md": text("# první\r\ndruhý\r\n"), "build/out.js": text("1;"), "dist/app.css": text("a{}"),
        ".git/config": text("[core]\n"), "Pictures/large.bin": new Uint8Array(6_000_000).map((_, at) => at * 7), ".trash/gone.md": text("gone") };
      for (const [path, bytes] of Object.entries(files)) await store.put(path, bytes);
      const all = {};
      for (const path of await store.list()) {
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await store.readBytes(path)));
        all[path] = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
      }
      return all;
    });
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    if (label === "phone") {
      await page.locator(".phone-shell").waitFor();
      await openPhoneSettings(page);
    } else await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = label === "phone" ? page.getByRole("dialog", { name: "Settings" }) : page.getByRole("region", { name: "Settings" });
    await settings.getByRole("button", { name: "Vault", exact: true }).click();
    const run = page.getByRole("button", { name: "Export…" });
    await run.waitFor();
    const said = page.locator("[data-export-done]");

    /** One export; the saved file's entries. */
    const save = async (name) => {
      const file = join(evidence, `${label}-${name}.zip`);
      if (!picker) {
        const [download] = await Promise.all([page.waitForEvent("download"), run.click()]);
        assert.match(download.suggestedFilename(), / \d{4}-\d\d-\d\d\.zip$/);
        await download.saveAs(file);
        await said.waitFor();
      } else {
        await run.click();
        await said.waitFor();
        assert.match(await page.evaluate(() => window.asked), / \d{4}-\d\d-\d\d\.zip$/);
        const bytes = await page.evaluate(async () => {
          const file = await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle("picked")).getFileHandle("mine.zip")).getFile();
          return Array.from(new Uint8Array(await file.arrayBuffer()));
        });
        await writeFile(file, Uint8Array.from(bytes));
      }
      return read(file);
    };
    const files = (entries) => Object.fromEntries(Object.entries(entries).filter(([path]) => !path.endsWith("/")));
    const withoutTrash = Object.fromEntries(Object.entries(wanted).filter(([path]) => !path.startsWith(".trash/")));
    assert.deepEqual(files(await save("plain")), withoutTrash, `${label}: every file but the Trash, byte for byte`);
    assert.match(await said.innerText(), new RegExp(`Exported and checked: ${Object.keys(withoutTrash).length} files, \\d.*Not in it: the Trash`));
    for (const theme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((theme) => { document.documentElement.dataset.theme = `glacier-${theme}`; }, theme);
      await said.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(evidence, `${label}-${theme}.png`) });
    }
    await page.getByRole("switch", { name: "Include the Trash" }).click();
    assert.deepEqual(files(await save("trash")), wanted, `${label}: with the Trash`);
    if (picker) {
      await page.evaluate(() => { window.pickNothing = true; });
      await run.click();
      await run.waitFor();
      assert.equal(await page.getByRole("alert").count(), 0, "closing the dialog is no error");
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${label}: no sideways scrolling`);
    assert.deepEqual(errors, [], `${label}: no page errors`);
    console.log(`${label}: ${Object.keys(wanted).length} files exported (${picker ? "picked file" : "download"}), read by Python, with and without the Trash`);
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
}
