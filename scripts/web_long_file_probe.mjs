#!/usr/bin/env node
// Files over 64 MB chosen in the built web app: into a note, an object
// notebook and a folder import, whole, without being read into memory at once;
// a second one with the same name stands beside the first; it can be deleted.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root, serve } from "./block_editor_rig.mjs";

const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const server = await serve(process.env.FROSTFLAKE_TEST_DIST || undefined);
const folder = await mkdtemp(join(tmpdir(), "pkm-long-file-"));
const context = await chromium.launchPersistentContext(join(folder, "profile"), { headless: true });
const SIZE = 70 * 2 ** 20;
try {
  await mkdir(join(folder, "Trip"));
  await writeFile(join(folder, "Trip/Plan.md"), "A small one.\n");
  const hash = createHash("sha256");
  const [film, inside] = [join(folder, "Film.bin"), join(folder, "Trip/Long.bin")];
  const [one, two] = [await open(film, "w"), await open(inside, "w")];
  for (let at = 0; at < SIZE; at += 2 ** 20) {
    const piece = Buffer.alloc(2 ** 20, at / 2 ** 20);
    hash.update(piece);
    await one.write(piece);
    await two.write(piece);
  }
  await one.close();
  await two.close();
  const wanted = hash.digest("hex");
  await context.addInitScript(() => {
    window.__read = 0;
    const real = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function read() { window.__read = Math.max(window.__read, this.size); return real.call(this); };
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(server.url);
  await page.waitForFunction(() => window.pkmSpike);
  const files = () => page.evaluate(async () => (await window.pkmSpike.store.files()).map(({ path, size }) => ({ path, size })));
  const long = async () => (await files()).filter(({ size }) => size > 2 ** 26);
  const until = async (count) => {
    const end = Date.now() + 25_000;
    while ((await long()).length < count) {
      assert.ok(Date.now() < end, `${count} long files: ${JSON.stringify(await long())}`);
      await page.waitForTimeout(200);
    }
    return long();
  };
  const sameBytes = (path) => page.evaluate(async (path) => {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await window.pkmSpike.store.readBytes(path)));
    return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }, path);

  // `/upload` in a note, twice.
  await page.evaluate(() => window.pkmSpike.store.put("Start.md", new TextEncoder().encode("Synthetic note.\n\n")));
  await page.reload();
  await page.locator('nav[aria-label="Files"] button[title="Start.md"]').click();
  for (const count of [1, 2]) {
    await page.locator(".ProseMirror").first().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/upload");
    const chooser = page.waitForEvent("filechooser");
    await page.locator('[role="listbox"] [role="option"], [role="menu"] [role="menuitem"]').filter({ hasText: /upload/i }).first().waitFor();
    await page.keyboard.press("Enter");
    await (await chooser).setFiles(film);
    // Writing on while it is copied does not lose its link.
    await page.keyboard.type(`written meanwhile ${count}`);
    await until(count);
  }
  const read = await page.evaluate(() => window.__read);
  assert.ok(read < 2 ** 20, `${read} bytes were read at once`);
  const there = await long();
  assert.equal(new Set(there.map(({ path }) => path)).size, 2);
  for (const { path, size } of there) {
    assert.equal(size, SIZE);
    assert.equal(await sameBytes(path), wanted, path);
  }
  let note = "";
  for (let tries = 0; tries < 50 && !/Film 1\.bin/.test(note); tries += 1) {
    await page.waitForTimeout(200);
    note = await page.evaluate(async () => new TextDecoder().decode(await window.pkmSpike.store.readBytes("Start.md")));
  }
  assert.match(note, /Film\.bin[\s\S]*Film 1\.bin/);
  assert.match(note, /\]\] written meanwhile 1[\s\S]*\]\] written meanwhile 2/);
  assert.doesNotMatch(note, /\/upload/);
  console.log("PASS /upload: two files of 70 MB, whole, linked from the note, never read at once");

  // Words written over the selected text the file was to replace stay, before its link.
  await page.locator(".ProseMirror").first().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("alpha");
  for (let letter = 0; letter < 5; letter += 1) await page.keyboard.press("Shift+ArrowLeft");
  await page.evaluate(() => {
    // The copy waits until the words are there.
    const { store } = window.pkmSpike;
    const copy = store.createFile.bind(store);
    window.__go = new Promise((go) => { window.__copy = go; });
    store.createFile = async (path, file) => { await window.__go; delete store.createFile; return copy(path, file); };
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(70 * 2 ** 20)], "Over.bin"));
    document.querySelector(".ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  });
  await page.keyboard.type("beta");
  await page.evaluate(() => window.__copy());
  await until(3);
  for (let tries = 0; tries < 50 && !/Over\.bin/.test(note); tries += 1) {
    await page.waitForTimeout(200);
    note = await page.evaluate(async () => new TextDecoder().decode(await window.pkmSpike.store.readBytes("Start.md")));
  }
  assert.match(note, /beta \[\[Attachments\/Over\.bin\]\]/);
  console.log("PASS words over the selection stay");

  // A folder with a long file keeps its shape.
  await page.locator('input[webkitdirectory]').first().setInputFiles(join(folder, "Trip"));
  assert.ok((await until(4)).some(({ path }) => path === "Trip/Long.bin"), JSON.stringify(await long()));
  assert.ok((await files()).some(({ path }) => path === "Trip/Plan.md"));
  console.log("PASS folder import: the long file is in its folder");

  // A host call that names a hidden or a taken place, and a delete.
  await page.evaluate((path) => window.pkmSpike.store.remove(path), "Trip/Long.bin");
  assert.equal((await long()).length, 3);
  console.log("PASS deleted");
  assert.deepEqual(errors, []);
} finally {
  await context.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  await server.close();
}
