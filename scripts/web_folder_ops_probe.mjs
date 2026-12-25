#!/usr/bin/env node
// Folder rename / move / Trash delete / Undo in the real built Explorer.
// Synthetic OPFS and IndexedDB vaults only; no real disk. Run with
// scripts/run_heavy.sh --exclusive --wait after apps/web/dist is built.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const evidence = join(root, "test-results", "folder-ops-1219");
await mkdir(evidence, { recursive: true });
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium } = require("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/`;
const scratch = await mkdtemp(join(tmpdir(), "folder-ops-1219-"));
const only = process.env.WEB_FOLDER_OPS_ONLY;
const failures = [];
const skipped = [];
const screenshots = [];
const report = { store: [], checks: [], screenshots, skipped };

// Every byte tension in this probe is synthetic. Links are the only text a
// folder plan may rewrite; masking their interiors proves nothing outside a
// link range moved, including line endings, BOM and trailing newlines.
const seed = {
  "Projects/Alpha/One.md": "\uFEFF# One\r\nSees [[Two]] and [[Alpha/Two]].\r\n",
  "Projects/Alpha/Two.md": "# Two\r\nSees [[One]] and [home](../../Outside.md).\r\n",
  "Projects/Alpha/Three.md": "# Three\r\n[local](One.md)\r\n",
  "Projects/Alpha/blob.bin": String.fromCharCode(0, 255, 7, 10),
  "Outside.md": "Outside links [[Alpha/One]] and [Two](Projects/Alpha/Two.md).\r\n",
  "Archive/keep.md": "# Keep\r\n",
  "Projects/Gamma/G.md": "# Gamma\r\n",
  "Archive/Gamma/A.md": "# Occupied\r\n",
};
const mask = (text) => text.replace(/\[\[[^\]]*\]\]/g, "[[*]]").replace(/\[[^\]]*\]\([^)]*\)/g, "[*](*)");
const withTimeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), ms)),
]);
const bytesOf = (page, path) => withTimeout(page.evaluate(async (at) => {
  const value = await window.pkmSpike.store.readBytes(at);
  return value ? Array.from(value) : null;
}, path), 15000, `readBytes ${path}`);
const textOf = async (page, path) => {
  const found = await bytesOf(page, path);
  return found === null ? null : Buffer.from(found).toString("utf8");
};
const putBytes = (page, path, text) => withTimeout(page.evaluate(async ([at, value]) => {
  await window.pkmSpike.store.put(at, new TextEncoder().encode(value));
}, [path, text]), 15000, `put ${path}`);
const allText = (page) => withTimeout(page.evaluate(() => document.body.innerText), 15000, "body text");
const waitForBytes = async (page, path, wanted, label) => {
  const deadline = Date.now() + 15000;
  for (;;) {
    const actual = await bytesOf(page, path);
    if (wanted === null ? actual === null : actual !== null
      && Buffer.from(actual).equals(Buffer.from(wanted))) return;
    if (Date.now() >= deadline) throw new Error(`${label}: ${path} is ${JSON.stringify(actual)}`);
    await page.waitForTimeout(80);
  }
};
const waitGone = async (page, path, label) => {
  const deadline = Date.now() + 15000;
  for (;;) {
    if ((await bytesOf(page, path)) === null) return;
    if (Date.now() >= deadline) throw new Error(`${label}: ${path} still exists`);
    await page.waitForTimeout(80);
  }
};
const filesRow = (page) => page.locator('nav[aria-label="Files"]');
const folderRow = (page, path) => filesRow(page).locator(`button[data-explorer-folder="${path}"]`);
const noteRow = (page, path) => filesRow(page).locator(`button[data-explorer-note="${path}"]`);
async function dockExplorer(page) {
  const dock = page.getByRole("navigation", { name: "Main" });
  const button = dock.getByRole("button", { name: "Explorer" });
  if (await button.count()) await button.click();
  await filesRow(page).waitFor({ timeout: 15000 });
}
async function expand(page, path) {
  const parts = path.split("/");
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const folder = parts.slice(0, depth).join("/");
    const row = folderRow(page, folder);
    await row.waitFor();
    if ((await row.getAttribute("aria-expanded")) === "true") continue;
    await row.click();
    // The child row can mount before React has committed the parent's expanded
    // set; give that commit and the folder read time before touching a child.
    await page.waitForTimeout(1200);
  }
}
async function selectFolder(page, path) {
  await folderRow(page, path).focus();
}
async function renameFolder(page, from, name) {
  await expand(page, from);
  await selectFolder(page, from);
  await page.keyboard.press("F2");
  const input = page.locator("[data-explorer-inline]");
  await input.waitFor({ timeout: 10000 });
  await input.fill(name);
  await input.press("Enter");
}
async function undo(page) {
  await page.locator("[data-explorer-undo]").click();
}
async function shot(page, name) {
  const path = join(evidence, name);
  await page.screenshot({ path, animations: "disabled" });
  screenshots.push(path);
  return path;
}

async function check(label, fn) {
  try { await fn(); report.checks.push(`PASS ${label}`); console.log(`PASS ${label}`); }
  catch (error) {
    const message = `${label}: ${error?.message ?? error}`;
    failures.push(message); report.checks.push(`FAIL ${message}`);
    console.error(`FAIL ${message}`);
  }
}

let browser;
try {
  browser = await chromium.launch({ headless: true });
  for (const store of ["opfs", "indexeddb"]) {
    report.store.push(store);
    for (const view of [
      { name: "desktop-light", width: 1440, height: 900, theme: "light", phone: false },
      { name: "desktop-dark", width: 1440, height: 900, theme: "dark", phone: false },
      { name: "phone-light", width: 412, height: 915, theme: "light", phone: true },
      { name: "phone-dark", width: 412, height: 915, theme: "dark", phone: true },
    ]) {
      const prefix = `${store}-${view.name}`;
      if (only && !prefix.includes(only)) continue;
      const context = await browser.newContext({ viewport: { width: view.width, height: view.height } });
      const page = await context.newPage();
      page.setDefaultTimeout(30000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      try {
        await page.goto(`${url}?store=${store}`);
        await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
        await page.evaluate(async (files) => {
          const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
          localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode: document.documentElement.dataset.theme === "dark" ? "dark" : "light" }));
          for (const [path, source] of Object.entries(files)) {
            const value = /\.bin$/.test(path)
              ? Uint8Array.from(source, (character) => character.charCodeAt(0))
              : new TextEncoder().encode(source);
            await window.pkmSpike.store.put(path, value);
          }
        }, seed);
        await page.evaluate((mode) => {
          const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
          localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode }));
        }, view.theme);
        await page.reload();
        await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
        if (view.phone) await dockExplorer(page);
        else await filesRow(page).waitFor();
        await folderRow(page, "Projects").waitFor();
        await shot(page, `${prefix}-01-start.png`);

        const original = {};
        for (const path of Object.keys(seed)) original[path] = await bytesOf(page, path);
        const masked = {};
        for (const [path, value] of Object.entries(seed)) masked[path] = mask(value);

        await check(`${prefix}: an open note follows the folder rename and Undo`, async () => {
          // The phone shell has no tab strip; opening a note unmounts the
          // Explorer list (and its Undo notice). The tab-path assertion is a
          // desktop case; phone scenarios below start from the stable list.
          if (view.phone) {
            skipped.push(`${prefix}: open note follows folder rename (phone has no tab strip)`);
            return;
          }
          await expand(page, "Projects/Alpha");
          await noteRow(page, "Projects/Alpha/One.md").click();
          const tab = (path) => page.locator(`[data-workspace-tab="file:${path}"]`);
          await tab("Projects/Alpha/One.md").waitFor({ state: "attached" });
          await renameFolder(page, "Projects/Alpha", "Beta");
          await tab("Projects/Beta/One.md").waitFor({ state: "attached" });
          await undo(page);
          await tab("Projects/Alpha/One.md").waitFor({ state: "attached" });
        });

        await check(`${prefix}: F2 renames the folder and updates only link ranges`, async () => {
          await renameFolder(page, "Projects/Alpha", "Beta");
          await folderRow(page, "Projects/Beta").waitFor();
          await noteRow(page, "Projects/Beta/One.md").count();
          for (const [before, after] of [
            ["Projects/Alpha/One.md", "Projects/Beta/One.md"],
            ["Projects/Alpha/Two.md", "Projects/Beta/Two.md"],
            ["Projects/Alpha/Three.md", "Projects/Beta/Three.md"],
            ["Projects/Alpha/blob.bin", "Projects/Beta/blob.bin"],
          ]) {
            assert.ok((await bytesOf(page, after)) !== null, `${after} exists`);
            assert.deepEqual(await bytesOf(page, before), null, `${before} is gone`);
            const value = await textOf(page, after);
            if (after.endsWith(".md")) {
              assert.equal(mask(value), masked[before], `${after}: bytes outside links are unchanged`);
              assert.doesNotMatch(value, /Alpha/, `${after}: no stale folder name in a link`);
            } else {
              assert.deepEqual(await bytesOf(page, after), original[before], "binary bytes are preserved");
            }
          }
          for (const path of ["Outside.md", "Archive/keep.md", "Projects/Gamma/G.md", "Archive/Gamma/A.md"]) {
            const value = await textOf(page, path);
            assert.equal(mask(value), masked[path], `${path}: unmodified note is byte-exact`);
            assert.doesNotMatch(value, /Alpha/, `${path}: inbound link follows the rename`);
          }
          await shot(page, `${prefix}-02-renamed.png`);
        });

        await check(`${prefix}: Undo restores the exact original bytes`, async () => {
          assert.match(await page.locator("[data-explorer-undo]").textContent(), /Undo rename folder/);
          await undo(page);
          await folderRow(page, "Projects/Alpha").waitFor();
          for (const [path, value] of Object.entries(original)) {
            assert.deepEqual(await bytesOf(page, path), value, `${path}: exact bytes restored`);
          }
        });

        await check(`${prefix}: an unsaved draft inside the folder is kept`, async () => {
          await expand(page, "Projects/Alpha");
          const revision = await page.evaluate(async () => (await window.pkmSpike.store.read("Projects/Alpha/One.md")).revision);
          await page.evaluate(async ([path, rev]) => {
            const draft = { path, baseRevision: rev, baseText: "", text: "UNSAVED-FOLDER-DRAFT", time: Date.now() + 100000 };
            await window.pkmSpike.host.putDraft(draft);
            const stored = await window.pkmSpike.host.getDraft(path);
            if (stored?.text !== draft.text) throw new Error("draft seed was not stored");
          }, ["Projects/Alpha/One.md", revision]);
          await renameFolder(page, "Projects/Alpha", "Beta");
          await folderRow(page, "Projects/Beta").waitFor();
          let draft = null;
          for (let attempt = 0; attempt < 40; attempt += 1) {
            draft = await page.evaluate(async () => await window.pkmSpike.host.getDraft("Projects/Beta/One.md"));
            if (draft?.text === "UNSAVED-FOLDER-DRAFT") break;
            await page.waitForTimeout(100);
          }
          assert.equal(draft?.text, "UNSAVED-FOLDER-DRAFT", "the draft follows the note");
          await undo(page);
          await folderRow(page, "Projects/Alpha").waitFor();
        });

        await check(`${prefix}: dropping a folder moves it, Undo moves it back`, async () => {
          await expand(page, "Projects/Alpha");
          await folderRow(page, "Projects/Alpha").dragTo(folderRow(page, "Archive"));
          await folderRow(page, "Archive/Alpha").waitFor();
          assert.match(await page.locator("[data-explorer-undo]").textContent(), /Undo move folder/);
          // The files are back before the open notes are read again: an Undo
          // still offered in between undoes nothing, and the rows jump under
          // the pointer when it goes at last.
          await page.evaluate(() => {
            const { host } = window.pkmSpike;
            const read = host.readNote;
            window.__readAgain = () => { host.readNote = read; };
            host.readNote = async function (...given) { await new Promise((done) => setTimeout(done, 1500)); return read.apply(this, given); };
          });
          await undo(page);
          await waitForBytes(page, "Projects/Alpha/blob.bin", original["Projects/Alpha/blob.bin"], "Undo move")
            .then(() => page.waitForTimeout(300)).finally(() => page.evaluate(() => { window.__offered = document.querySelectorAll("[data-explorer-undo]").length; window.__readAgain(); }));
          const offered = await page.evaluate(() => window.__offered);
          assert.equal(offered, 0, "Undo is not offered again once the files are back");
          await folderRow(page, "Projects/Alpha").waitFor();
        });

        if (view.phone) {
          await check(`${prefix}: touch drag moves a folder`, async () => {
            const moved = await page.evaluate(async () => {
              const source = document.querySelector('[data-explorer-folder="Projects/Alpha"]');
              const target = document.querySelector('[data-explorer-folder="Archive"]');
              if (!source || !target) return "missing rows";
              const touch = (x, y) => new Touch({ identifier: 7, target: source, clientX: x, clientY: y });
              const send = (type, x, y) => source.dispatchEvent(new TouchEvent(type,
                { bubbles: true, cancelable: true, touches: type === "touchend" ? [] : [touch(x, y)] }));
              const box = source.getBoundingClientRect();
              send("touchstart", box.x + 10, box.y + 10);
              await new Promise((done) => setTimeout(done, 520));
              const to = target.getBoundingClientRect();
              send("touchmove", to.x + 10, to.y + 10);
              send("touchend", to.x + 10, to.y + 10);
              return "sent";
            });
            assert.equal(moved, "sent");
            await folderRow(page, "Archive/Alpha").waitFor();
            await undo(page);
            await folderRow(page, "Projects/Alpha").waitFor();
          });
        }

        await check(`${prefix}: delete goes to Trash with a count dialog, is restorable and undoable`, async () => {
          await expand(page, "Projects/Alpha");
          await folderRow(page, "Projects/Alpha").click({ button: "right" });
          const menu = page.getByRole("menu", { name: "Context menu" });
          await menu.waitFor();
          await menu.locator('[data-explorer-command="delete"], [data-sheet-item="delete"]').click();
          const dialog = page.locator("dialog[data-folder-confirm]");
          await dialog.waitFor();
          assert.match(await dialog.locator("[data-folder-confirm-text]").textContent(),
            /Move folder "Alpha" and its 3 notes to Trash\?/);
          await shot(page, `${prefix}-03-delete-dialog.png`);
          await dialog.locator("[data-folder-confirm-apply]").click();
          await waitGone(page, "Projects/Alpha/One.md", "delete");
          for (const name of ["One.md", "Two.md", "Three.md", "blob.bin"]) {
            assert.ok((await bytesOf(page, `.trash/Alpha/${name}`)) !== null, `${name} is in Trash`);
          }
          const meta = await textOf(page, ".trash-meta/Alpha/One.md.json");
          assert.match(meta ?? "", /Projects\/Alpha\/One\.md/, "a sidecar records the original path");
          assert.match(await page.locator("[data-explorer-undo]").textContent(), /Undo delete folder/);
          await undo(page);
          for (const [path, value] of Object.entries(original)) {
            await waitForBytes(page, path, value, `${prefix} Undo restore`);
          }
          // Restore through the shared host (the same path Trash view uses).
          await page.evaluate(async () => await window.pkmSpike.host.deleteNote({ path: "Projects/Alpha/Three.md",
            expectedRevision: (await window.pkmSpike.store.read("Projects/Alpha/Three.md")).revision }));
          const restored = await page.evaluate(async () => {
            const trash = await window.pkmSpike.host.listTrash();
            const entry = trash.find((item) => item.name === "Three.md" && item.originalPath.includes("Alpha"));
            return entry ? await window.pkmSpike.host.restoreFromTrash(entry.trashPath) : null;
          });
          assert.ok(restored, "a trashed note is restorable");
          assert.match(restored.path, /Three\.md$/);
        });

        await check(`${prefix}: a collision changes nothing`, async () => {
          const before = await textOf(page, "Outside.md");
          assert.ok((await bytesOf(page, "Projects/Gamma/G.md")) !== null, "seed source folder is intact");
          // The sidebar can add its Bases row while this scenario runs, so a
          // coordinate drag can start on the row above. Dispatch the drag on
          // the two named rows; the assertion below is unchanged.
          await page.evaluate(({ from, to }) => {
            const src = document.querySelector(`button[data-explorer-folder="${from}"]`);
            const dst = document.querySelector(`button[data-drop-folder="${to}"]`);
            if (!src || !dst) throw new Error(`drag rows missing: ${from} -> ${to}`);
            const data = new DataTransfer();
            src.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: data }));
            dst.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: data }));
            dst.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
            src.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer: data }));
          }, { from: "Projects/Gamma", to: "Archive" });
          await page.waitForTimeout(600);
          assert.ok((await bytesOf(page, "Projects/Gamma/G.md")) !== null, "source folder is intact");
          assert.ok((await bytesOf(page, "Archive/Gamma/A.md")) !== null, "occupied folder is intact");
          assert.equal(await textOf(page, "Outside.md"), before);
          const status = await page.locator("p.status").textContent({ timeout: 1500 }).catch(() => "");
          if (view.phone) {
            // The phone list has no document status line; the byte checks above
            // are the collision proof, and desktop asserts the plain message.
            skipped.push(`${prefix}: collision status wording (phone has no status line)`);
          } else {
            let sawMessage = /already exists/i.test(`${status} ${await allText(page)}`);
            for (let attempt = 0; attempt < 10 && !sawMessage; attempt += 1) {
              const current = await page.locator("p.status").textContent({ timeout: 1500 }).catch(() => "");
              sawMessage = /already exists/i.test(current);
              if (!sawMessage) await page.waitForTimeout(100);
            }
            assert.ok(sawMessage, "a plain message says why");
          }
        });

        if (!view.phone && view.theme === "light") {
          await check(`${prefix}: an external edit between plan and apply refuses the write`, async () => {
            await page.evaluate(() => {
              const host = window.pkmSpike.host;
              window.__originalPlanFolder = host.planFolder;
              const planned = host.planFolder.bind(host);
              host.planFolder = async (action) => {
                const plan = await planned(action);
                const note = "Projects/Alpha/One.md";
                const value = await window.pkmSpike.store.read(note);
                const source = new TextDecoder().decode(value.bytes);
                await window.pkmSpike.store.put(note, new TextEncoder().encode(source + "\r\nEXTERNAL\r\n"));
                return plan;
              };
            });
            const before = await textOf(page, "Projects/Alpha/One.md");
            await renameFolder(page, "Projects/Alpha", "Zeta");
            await page.waitForTimeout(700);
            assert.ok((await bytesOf(page, "Projects/Alpha/One.md")) !== null && (await bytesOf(page, "Projects/Zeta/One.md")) === null,
              "nothing moved");
            assert.match(await textOf(page, "Projects/Alpha/One.md"), /EXTERNAL/, "the external edit is preserved");
            assert.match(await allText(page), /changed while it was being reviewed|could not be made/i, "a safe refusal is shown");
            await page.evaluate(() => {
              window.pkmSpike.host.planFolder = window.__originalPlanFolder;
              delete window.__originalPlanFolder;
            });
            assert.ok(before);
          });

          await check(`${prefix}: a host-side folder rename is visible after Explorer refresh (MCP parity)`, async () => {
            const applied = await page.evaluate(async () => {
              const host = window.pkmSpike.host;
              const plan = await host.planFolder({ kind: "move", path: "Projects/Alpha", new_path: "Projects/Delta" });
              if (plan.collisions.length || plan.problems.length) return "unsafe plan";
              await host.renameFolder(plan);
              return "applied";
            });
            assert.equal(applied, "applied");
            await page.reload();
            await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
            await folderRow(page, "Projects/Delta").waitFor();
            assert.ok((await bytesOf(page, "Projects/Delta/One.md")) !== null);
          });
        }

        await check(`${prefix}: no page errors`, () => assert.deepEqual(errors, []));
      } finally {
        await context.close();
      }
    }
  }
} finally {
  if (browser) await browser.close();
  server.close();
  await writeFile(join(evidence, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(scratch, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`FAILED ${failures.length} checks:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log(`PASS folder ops probe: ${report.checks.length} checks, ${screenshots.length} screenshots`);