#!/usr/bin/env node
// Marks on pictures and PDFs in the built web app, on a synthetic vault: every
// tool, Undo and Redo, marks saved into the same file with the original in its
// version history and back again byte for byte, a copy with the reason where
// the original cannot be stored, a blur that takes the pixels out, the PDF's
// own annotations, quotes, their list in the PDF's File object and links to
// them, fingers and a pen on a phone, a file changed elsewhere that is not
// written over, and a 20 MP photo and a 200-page PDF.
// Pictures and PDFs have a tab of their own in the middle panel: with both side
// panels open and in a narrow one, unsaved marks when tabs are switched or
// closed, and the file or its note renamed, deleted or changed meanwhile.
// Screenshots and the saved files go to test-results/annotate/.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_annotate_probe.mjs [--only desktop|pdf|tabs|copies|links|phone|large]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { exampleNotebook } from "./example_notes.mjs";

const { values: options } = parseArgs({ options: { only: { type: "string" }, store: { type: "string", default: "opfs" }, bail: { type: "boolean" } } });
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = resolve(process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results", "annotate"));
await mkdir(evidence, { recursive: true });
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, "http://localhost");
  const path = join(dist, pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=${options.store}`;
const browser = await chromium.launch({ headless: true, env: { ...process.env, LC_ALL: "C.UTF-8" } });
const failures = [];

const LINES = ["Close the inlet valve before you open the pump housing.", "Wait until the pressure gauge shows zero, then loosen the four", "bolts in the order shown. Keep the seal ring; it is used again.", "Check the shaft for scratches and clean it with a dry cloth."];
function pdf(pages) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  for (let i = 0; i < pages; i += 1) {
    const body = Array.from({ length: pages > 20 ? 7 : 3 }, (_, part) => `0 -${part ? 34 : 50} Td (${part + 1}. Step ${part + 1} of page ${i + 1}) Tj ${LINES.map((line) => `0 -20 Td (${line}) Tj`).join(" ")}`).join(" ");
    const text = `BT /F1 28 Tf 70 760 Td (Pump manual, page ${i + 1}) Tj /F1 13 Tf ${body} ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  }
  let out = "%PDF-1.4\n";
  const at = objects.map((object, i) => { const start = out.length; out += `${i + 1} 0 obj\n${object}\nendobj\n`; return start; });
  const table = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((start) => `${String(start).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
const NOTE = "# Pump service\n\nBefore 🚰 ![[Files/pump.png|600]] after.\n\n![The valve|300](Files/photo.jpg \"Valve\")\n\nThe end.\n";
const MANUAL = "# Manual\n\n![[Files/manual.pdf]]\n\nSee [[Files/manual.pdf#page=3|page three]].\n";
const vault = { "Pump.md": NOTE, "Manual.md": MANUAL, "Quotes.md": "# Quotes\n\n", "Files/manual.pdf": pdf(4), "Files/long.pdf": pdf(200) };

/** Draws the two pictures in the page: a screenshot of a form (PNG) and a photo-like JPEG. */
async function pictures(page) {
  await page.evaluate(async () => {
    const put = async (path, canvas, type) => {
      const blob = await new Promise((done) => canvas.toBlob(done, type, 0.9));
      await window.pkmSpike.store.put(path, new Uint8Array(await blob.arrayBuffer()));
    };
    const form = Object.assign(document.createElement("canvas"), { width: 1200, height: 800 });
    let context = form.getContext("2d");
    context.fillStyle = "#F4F7F9"; context.fillRect(0, 0, 1200, 800);
    context.fillStyle = "#1F3A4D"; context.fillRect(0, 0, 1200, 90);
    context.fillStyle = "#fff"; context.font = "600 40px sans-serif"; context.fillText("Pump P-104 · service record", 40, 60);
    context.fillStyle = "#223"; context.font = "32px sans-serif";
    ["Customer: Novak Dairy", "Phone: +420 600 123 456", "Pressure: 2.4 bar", "Seal: replaced", "Next check: 14 March"].forEach((line, i) => context.fillText(line, 60, 180 + i * 80));
    context.strokeStyle = "#7FA6BC"; context.lineWidth = 10; context.beginPath(); context.arc(880, 380, 190, 0, 7); context.stroke();
    context.fillStyle = "#C94F3D"; context.beginPath(); context.moveTo(880, 380); context.lineTo(1010, 270); context.lineTo(890, 400); context.fill();
    await put("Files/pump.png", form, "image/png");
    const photo = (width, height) => {
      const canvas = Object.assign(document.createElement("canvas"), { width, height });
      context = canvas.getContext("2d");
      const sky = context.createLinearGradient(0, 0, width, height);
      sky.addColorStop(0, "#8FB6C9"); sky.addColorStop(0.5, "#5C7A86"); sky.addColorStop(1, "#2F3B3F");
      context.fillStyle = sky; context.fillRect(0, 0, width, height);
      let seed = 7;
      const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (let i = 0; i < 900; i += 1) {
        context.fillStyle = `hsla(${190 + random() * 60} ${20 + random() * 40}% ${25 + random() * 55}% / .35)`;
        context.beginPath(); context.ellipse(random() * width, random() * height, random() * width / 12, random() * height / 14, random() * 3, 0, 7); context.fill();
      }
      return canvas;
    };
    await put("Files/photo.jpg", photo(1600, 1067), "image/jpeg");
    await put("Files/large.jpg", photo(5472, 3648), "image/jpeg");
  });
}
const bytesOf = (page, path) => page.evaluate(async (at) => {
  const bytes = await window.pkmSpike.store.readBytes(at);
  if (!bytes) return null;
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}, path).then((found) => found && Buffer.from(found, "base64"));
const textOf = async (page, path) => (await bytesOf(page, path))?.toString("utf8");
async function until(what, find, want = true) {
  const deadline = Date.now() + 8000;
  let found;
  do {
    found = await find();
    if (typeof want === "function" ? want(found) : found === want) return found;
    await new Promise((done) => setTimeout(done, 60));
  } while (Date.now() < deadline);
  assert.fail(`${what}: ${JSON.stringify(found)?.slice(0, 500)}`);
}

async function start(name, { phone = false, dark = false, compact = false, kept = false, folder = false, objects = null } = {}) {
  const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, deviceScaleFactor: 2,
    colorScheme: dark ? "dark" : "light", hasTouch: phone, isMobile: phone, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => failures.push(`${name}: page error: ${error.message}`));
  await page.route((address) => address.protocol.startsWith("http") && address.hostname !== "127.0.0.1", (route) => route.abort());
  // One of the browser's own vaults: it has the menu that switches between them.
  const id = "a".repeat(32);
  if (kept) await context.addInitScript((id) => {
    if (!localStorage.getItem("rust-pkm.vaults")) localStorage.setItem("rust-pkm.vaults", JSON.stringify([{ id, name: "Pumps", kind: "app", writable: true, last_opened: Date.now(), location: `notes-${id}`, store: "opfs" }]));
  }, id);
  await page.goto(kept ? `${new URL(url).origin}/?vault=${id}` : url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.evaluate(async (files) => {
    for (const [path, base64] of files) await window.pkmSpike.store.put(path, Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
  }, Object.entries(objects ? { ...Object.fromEntries((await exampleNotebook(page, "2026-12-24")).map(({ path, source }) => [path, source])), ...objects } : vault).map(([path, bytes]) => [path, Buffer.from(bytes).toString("base64")]));
  if (!objects) await pictures(page);
  if (folder) {
    // The same files as a folder the person picked on their disk, which has no version history.
    await context.addInitScript(() => {
      window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("picked", { create: true });
    });
    await page.evaluate(async () => {
      const picked = await (await navigator.storage.getDirectory()).getDirectoryHandle("picked", { create: true });
      for (const path of await window.pkmSpike.store.list()) {
        const parts = path.split("/"), name = parts.pop();
        let at = picked;
        for (const part of parts) at = await at.getDirectoryHandle(part, { create: true });
        const file = await (await at.getFileHandle(name, { create: true })).createWritable();
        await file.write(await window.pkmSpike.store.readBytes(path));
        await file.close();
      }
    });
    await page.goto(new URL(url).origin);
    await page.getByRole("button", { name: "Open a folder" }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^Only read/ }).click();
    await page.waitForFunction(() => new URL(location.href).searchParams.has("dir") && window.pkmSpike?.host);
    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("region", { name: "Settings" });
    await settings.getByRole("button", { name: "Vault", exact: true }).click();
    await settings.getByRole("button", { name: "Allow editing this folder…" }).click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get("write") === "1");
  } else await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  if (compact) await page.evaluate(() => { document.documentElement.dataset.density = "compact"; });
  const shot = async (what) => { await page.waitForTimeout(250); await page.screenshot({ path: join(evidence, `${name}-${what}.png`) }); };
  const check = async (what, fn) => {
    if (options.bail && failures.length) return;
    const began = Date.now();
    try { await fn(); console.log(`PASS ${name}: ${what} (${Date.now() - began} ms)`); } catch (error) {
      failures.push(`${name}: ${what}: ${error.message ?? error}`);
      console.error(`FAIL ${name}: ${what}: ${error.stack ?? error}`);
      await page.screenshot({ path: join(evidence, `${name}-failed-${failures.length}.png`) }).catch(() => undefined);
      // The next check starts without this one's marks.
      await page.keyboard.press("Escape");
      await leaveFile(session).catch(() => undefined);
    }
  };
  const session = { page, context, shot, check, phone };
  return session;
}
async function openNote({ page, phone }, path) {
  if (phone) {
    const explorer = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
    for (let i = 0; i < 8 && !(await explorer.isVisible()); i += 1) {
      await page.getByRole("button", { name: "Back", exact: true }).first().click();
      await page.waitForTimeout(200);
    }
    await explorer.click();
  }
  await page.locator(`[data-explorer-note="${path}"]`).click();
  await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
  await page.locator(".preview .ProseMirror").waitFor();
}
/** The files of the pages the browser asked for. */
const loaded = (page) => page.evaluate(() => performance.getEntriesByType("resource").map(({ name }) => /((?:picture|pdf)-(?:page|work))/.exec(name)?.[1]).filter(Boolean));
const filePage = (page) => page.locator(".file-page:visible");
const sheet = (page) => page.locator("[data-picture-sheet]");
const tool = (page, name) => page.locator(`.file-page [data-tool="${name}"]:is(button)`).click();
const button = (page, name) => page.locator(`.file-page [data-annotate="${name}"]`);
const tabOf = (page, path) => page.locator(`.workspace-tab[data-tab-path="${path}"]`);
const noteTab = (page, path) => page.locator(`.workspace-tab[data-tab-path="${path}"] .workspace-tab-label`);
const closeTab = (page, path) => tabOf(page, path).locator(".workspace-tab-close").click();
const question = (page) => page.locator("dialog.grid-dialog");
const embedded = (page, name) => page.locator(`.ProseMirror:visible img[data-name="${name}"]`);
/** Leaves the file for its note: closes its tab, or goes Back on a phone. Unsaved marks are given up. */
async function leaveFile(session) {
  const { page, phone } = session;
  const marking = phone && await page.locator(".file-page[data-annotating]").count() > 0;
  // At a person's pace: the step before has settled.
  if (phone) { await page.waitForTimeout(200); await page.evaluate(() => history.back()); }
  else await page.locator('.workspace-tab[data-active="true"] .workspace-tab-close').click();
  if (marking) { await page.locator(".file-page:not([data-annotating])").waitFor(); await leaveFile(session); return; }
  await Promise.race([question(page).waitFor(), filePage(page).waitFor({ state: "detached" })]);
  if (await question(page).count()) await page.locator("[data-discard]").click();
  await filePage(page).waitFor({ state: "detached" });
}
/** Save is done: nothing is left to save, and nothing went wrong. */
async function saved(page) {
  await page.waitForFunction(() => { const save = document.querySelector('.file-page [data-annotate="save"]'); return save?.disabled && !/Saving/.test(save.textContent); });
  assert.equal(await page.locator(".file-page [role=alert]").count(), 0);
}
/** Opens the picture named `file` in the open note from its bar, or from the three dots on a phone. */
async function annotate({ page, phone }, file) {
  const picture = page.locator(`.media-resize:has(img[data-name="${file}"])`).first();
  await picture.locator("img").scrollIntoViewIfNeeded();
  if (phone) { await picture.locator(".embed-more").tap(); await page.locator('[data-menu-item="annotate"]').tap(); }
  else { await picture.hover(); await picture.getByRole("button", { name: "Annotate" }).click(); }
  await sheet(page).waitFor();
  await page.waitForFunction(() => document.querySelector("[data-picture-sheet] canvas")?.width > 1);
}
/** Where it is once it stops moving: a hint that comes with a tool makes the picture smaller. */
async function settled(page, locator) {
  for (let last = "", same = 0; ;) {
    const box = await locator.boundingBox(), now = JSON.stringify(box);
    same = now === last ? same + 1 : 0;
    if (same > 2) return box;
    last = now;
    await page.waitForTimeout(30);
  }
}
/** A mouse stroke through places given as parts of the box of `locator`. */
async function drag(page, locator, places, steps = 8) {
  const box = await settled(page, locator);
  const at = ([x, y]) => [box.x + box.width * x, box.y + box.height * y];
  await page.mouse.move(...at(places[0]));
  await page.mouse.down();
  for (const place of places.slice(1)) await page.mouse.move(...at(place), { steps });
  await page.mouse.up();
}
/** Frame times of an action, measured again when slow: the machine may stop for a second, a slow editor is slow each time. */
async function smooth(page, action) {
  for (let tries = 1; ; tries += 1) {
    const seen = await frames(page, action);
    if ((seen.usual <= 34 && seen.high <= 100) || tries === 3) return seen;
    console.log(`     slow, measured again: ${JSON.stringify(seen)}`);
  }
}
/** The colours of a stored picture at places given in its pixels, and its size. */
const pixels = (page, path, places) => page.evaluate(async ([at, spots]) => {
  const bytes = await window.pkmSpike.store.readBytes(at);
  const bitmap = await createImageBitmap(new Blob([bytes]));
  const canvas = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height });
  const context = canvas.getContext("2d");
  context.drawImage(bitmap, 0, 0);
  return { width: bitmap.width, height: bitmap.height, colours: spots.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data.slice(0, 3)]) };
}, [path, places]);
const close = (a, b, room = 24) => a.every((value, index) => Math.abs(value - b[index]) <= room);
/** Marks on the picture's screen canvas: how many of its pixels are drawn on. */
const inked = (page) => page.evaluate(() => {
  const canvas = document.querySelectorAll("[data-picture-sheet] canvas")[1];
  if (!canvas) return 0;
  const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
  let count = 0;
  for (let at = 3; at < data.length; at += 4) if (data[at]) count += 1;
  return count;
});

async function pictureChecks(session, name) {
  const { page, shot, check } = session;
  const original = await bytesOf(page, "Files/pump.png");
  const PUMP = "Files/pump.png";
  await check("the pages are not loaded before a file is opened", async () => {
    await openNote(session, "Pump.md");
    await page.locator('img[data-name="pump.png"]').waitFor();
    // What the page itself loaded: the service worker keeps every file for use offline.
    assert.deepEqual(await loaded(page), []);
  });
  await check("every tool draws, and Undo and Redo walk through the marks", async () => {
    await annotate(session, "pump.png");
    assert.ok((await loaded(page)).includes("picture-page"));
    assert.equal(await button(page, "save").isDisabled(), true, "nothing to save yet");
    const at = sheet(page);
    await drag(page, at, [[0.05, 0.42], [0.2, 0.445], [0.35, 0.42]]);
    const first = await inked(page);
    assert.ok(first > 0);
    await tool(page, "arrow"); await drag(page, at, [[0.5, 0.75], [0.66, 0.6]]);
    await tool(page, "box"); await page.getByRole("button", { name: "Blue", exact: true }).click(); await drag(page, at, [[0.56, 0.2], [0.92, 0.74]]);
    await tool(page, "highlighter"); await drag(page, at, [[0.05, 0.51], [0.3, 0.51]]);
    await tool(page, "text"); await page.getByRole("button", { name: "Red", exact: true }).click();
    const box = await at.boundingBox();
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.85);
    await page.keyboard.type("Too low?\nMěřit znovu");
    await tool(page, "blur");
    const all = await inked(page);
    assert.ok(all > first);
    await drag(page, at, [[0.13, 0.285], [0.36, 0.345]]);
    await page.getByText("still shows the blurred part").waitFor();
    await shot("picture-tools");
    for (let i = 0; i < 6; i += 1) await button(page, "undo").click();
    assert.equal(await inked(page), 0);
    assert.equal(await button(page, "undo").isDisabled(), true);
    for (let i = 0; i < 6; i += 1) await page.keyboard.press("Control+Shift+Z");
    assert.equal(await inked(page), all);
  });
  await check("a crop keeps a part, and Whole picture brings the rest back", async () => {
    await tool(page, "crop");
    await drag(page, sheet(page), [[0.02, 0.05], [0.98, 0.95]]);
    await shot("picture-crop");
    await page.getByRole("button", { name: "Whole picture" }).click();
    await drag(page, sheet(page), [[0, 0.1], [1, 1]]);
    await tool(page, "pen");
    const box = await sheet(page).boundingBox();
    assert.ok(Math.abs(box.width / box.height - 1200 / 720) < 0.02, `the cropped shape is shown: ${box.width / box.height}`);
  });
  await check("saving writes the same file: the note keeps its text and shows the marks at once", async () => {
    await button(page, "save").click();
    await saved(page);
    assert.equal(await tabOf(page, PUMP).count(), 1);
    await leaveFile(session);
    assert.equal(await textOf(page, "Pump.md"), NOTE, "nothing in the note was written");
    await until("the note shows the cropped picture", () => embedded(page, "pump.png").evaluate((img) => img.naturalHeight), 720);
    // The phone number was at x 60–430, y 240–270 of the original; the crop took 80 lines off the top.
    const row = Array.from({ length: 60 }, (_, i) => [180 + i * 4, 172]);
    await page.evaluate((base64) => window.pkmSpike.store.put("Files/before.png", Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))), original.toString("base64"));
    const [before, after] = [await pixels(page, "Files/before.png", row.map(([x, y]) => [x, y + 80])), await pixels(page, PUMP, row)];
    assert.deepEqual([after.width, after.height], [1200, 720]);
    const jumps = (colours) => colours.slice(1).reduce((sum, colour, i) => sum + Math.abs(colour[0] - colours[i][0]), 0);
    assert.ok(jumps(before.colours) > 1000 && jumps(after.colours) < 120, `the letters are gone: ${jumps(before.colours)} to ${jumps(after.colours)}`);
    const { colours: [line] } = await pixels(page, PUMP, [[Math.round(0.56 * 1200), 300]]);
    assert.ok(close(line, [31, 111, 235]), `the blue box is in the file: ${line}`);
    assert.equal(await bytesOf(page, "Files/pump (edited).png"), null, "no copy");
    await writeFile(join(evidence, `${name}-pump-edited.png`), await bytesOf(page, PUMP));
    await shot("picture-in-note");
  });
  await check("edit again has every mark back, and writes the same file", async () => {
    await annotate(session, "pump.png");
    assert.equal(await button(page, "redo").isDisabled(), true);
    await button(page, "undo").click();
    await button(page, "undo").click();
    await page.getByText("still shows the blurred part").waitFor({ state: "detached" });
    await button(page, "save").click();
    await saved(page);
    await leaveFile(session);
    const { height, colours } = await pixels(page, PUMP, Array.from({ length: 60 }, (_, i) => [180 + i * 4, 252]));
    assert.equal(height, 800);
    assert.ok(new Set(colours.map(([red]) => red)).size > 3, "the words the blur covered are read again: they came from the original");
  });
  await check("the version history has the original, and Restore brings back every byte of it", async () => {
    await embedded(page, "pump.png").click();
    await filePage(page).waitFor();
    const marked = await bytesOf(page, PUMP);
    assert.ok(!original.equals(marked));
    await openVersions(page);
    await page.locator('[data-version-kind="original"]').click();
    await page.locator(".file-versions .history-preview img").waitFor();
    await shot("versions");
    await restore(page);
    assert.ok(original.equals(await bytesOf(page, PUMP)), "byte for byte");
    // The marked one was kept in turn, so the restore can be undone.
    await openVersions(page);
    await page.locator(".history-revision").first().click();
    await restore(page);
    assert.ok(marked.equals(await bytesOf(page, PUMP)));
    await leaveFile(session);
  });
  await check("a picture changed elsewhere meanwhile is not written over, by Save or by Restore", async () => {
    await annotate(session, "pump.png");
    await drag(page, sheet(page), [[0.1, 0.9], [0.3, 0.9]]);
    const theirs = await bytesOf(page, "Files/photo.jpg");
    await page.evaluate(async () => window.pkmSpike.store.put("Files/pump.png", await window.pkmSpike.store.readBytes("Files/photo.jpg")));
    await button(page, "save").click();
    await page.getByRole("alert").getByText("was changed elsewhere").waitFor();
    await shot("picture-conflict");
    assert.ok(theirs.equals(await bytesOf(page, PUMP)));
    await page.getByRole("button", { name: "Save as another file" }).click();
    await tabOf(page, "Files/pump (edited).png").waitFor();
    await saved(page);
    await leaveFile(session);
    assert.ok(theirs.equals(await bytesOf(page, PUMP)));
    await until("the note shows the new file", () => textOf(page, "Pump.md"), NOTE.replace("Files/pump.png", "Files/pump (edited).png"));
    await row(page, PUMP).click().catch(async () => { await page.locator('[data-explorer-folder="Files"]').click(); await row(page, PUMP).click(); });
    await filePage(page).waitFor();
    await openVersions(page);
    await page.locator('[data-version-kind="original"]').click();
    await page.locator('[data-version="restore"]').click();
    const other = await bytesOf(page, "Files/before.png");
    await page.evaluate(async () => window.pkmSpike.store.put("Files/pump.png", await window.pkmSpike.store.readBytes("Files/before.png")));
    await page.locator('[data-version="confirm"]').click();
    await page.getByRole("alert").getByText("was changed meanwhile").waitFor();
    assert.ok(other.equals(await bytesOf(page, PUMP)));
    await page.keyboard.press("Escape");
    await leaveFile(session);
    await openNote(session, "Pump.md");
  });
  await check("a picture or a PDF never replaces a file of another kind, even at its right revision", async () => {
    const said = await page.evaluate(async () => {
      const { host, store } = window.pkmSpike;
      const read = (path) => store.readBytes(path);
      const png = await read("Files/pump.png"), jpg = await read("Files/photo.jpg"), pdf = await read("Files/manual.pdf");
      const revision = async (path) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", await read(path)))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      const out = [];
      for (const [path, bytes] of [["Quotes.md", png], ["Quotes.md", pdf], ["Files/pump.png", pdf], ["Files/manual.pdf", png]]) {
        const before = await revision(path);
        const answer = await host.replaceAttachment({ path, bytes, expectedRevision: before }).then(() => "written", (error) => error.code ?? error.message);
        out.push([path, answer, before === await revision(path)]);
      }
      await store.put("Files/kind.png", png);
      out.push(["Files/kind.png", await host.replaceAttachment({ path: "Files/kind.png", bytes: jpg, expectedRevision: await revision("Files/kind.png") }).then(() => "written", String), true]);
      return out;
    });
    assert.deepEqual(said, [["Quotes.md", "not_replaceable", true], ["Quotes.md", "not_replaceable", true], ["Files/pump.png", "not_replaceable", true], ["Files/manual.pdf", "not_replaceable", true], ["Files/kind.png", "written", true]]);
  });
  await check("Back to the original", async () => {
    const picture = page.locator('.media-resize:has(img[data-name="pump (edited).png"])');
    await picture.hover();
    await picture.locator(".embed-more").click();
    await shot("picture-menu");
    await page.locator('[data-menu-item="original-picture"]').click();
    await until("the note is as it was", () => textOf(page, "Pump.md"), NOTE);
    assert.ok(await bytesOf(page, "Files/pump (edited).png"), "the edited picture stays");
  });
  await check("a Markdown image shows its marks, and the note keeps every letter", async () => {
    await annotate(session, "photo.jpg");
    await drag(page, sheet(page), [[0.2, 0.2], [0.6, 0.6]]);
    await button(page, "save").click();
    await saved(page);
    await leaveFile(session);
    assert.equal(await textOf(page, "Pump.md"), NOTE);
    const { width, colours: [line] } = await pixels(page, "Files/photo.jpg", [[640, 427]]);
    assert.equal(width, 1600);
    assert.ok(close(line, [229, 52, 43], 40), `the line is in the file: ${line}`);
  });
}

/** Restores the version that is shown, and waits until the page shows it. */
async function restore(page) {
  await page.locator('[data-version="restore"]').click();
  const pdf = await page.locator(".annotate-pages").evaluateAll(([pages]) => { if (pages) pages.dataset.before = ""; return Boolean(pages); });
  await page.locator('[data-version="confirm"]').click();
  await page.locator(".file-versions").waitFor({ state: "detached" });
  if (pdf) await page.locator(".annotate-pages:not([data-before]) [data-page=\"1\"] .textLayer[data-ready]").waitFor({ state: "attached" });
}
async function openVersions(page) {
  // The file may just be read again, which puts the menu away.
  await until("the version history", async () => {
    if (!await page.locator('[data-menu-item="versions"]').count()) await button(page, "more").click();
    return page.locator('[data-menu-item="versions"]').click({ timeout: 600 }).then(() => true, () => false);
  });
  await page.locator(".file-versions .history-revision").first().waitFor();
}
const page1 = (page, number = 1) => page.locator(`.file-page [data-page="${number}"]`);
const words = (page, number) => page.locator(`.file-page [data-page="${number}"] .textLayer[data-ready]`);
async function openPdf({ page, phone }) {
  const embed = page.locator('[data-pdf-embed="Files/manual.pdf"]');
  await embed.locator("canvas[data-pdf-page]").waitFor({ state: "attached" });
  if (phone) { await embed.locator(".embed-more").tap(); await page.locator('[data-menu-item="annotate"]').tap(); }
  else await embed.getByRole("button", { name: "Annotate" }).click();
  await words(page, 1).waitFor({ state: "attached" });
}
/** The middle of the first or last letter of a line of the page. */
const letter = (page, number, text, end) => page.evaluate(([at, wanted, last]) => {
  const span = [...document.querySelectorAll(`.file-page [data-page="${at}"] .textLayer span`)].find((one) => one.textContent.includes(wanted));
  const range = document.createRange();
  const from = span.firstChild.data.indexOf(wanted) + (last ? wanted.length - 1 : 0);
  range.setStart(span.firstChild, from); range.setEnd(span.firstChild, from + 1);
  const box = range.getBoundingClientRect();
  return [last ? box.right - 0.5 : box.left + 0.5, box.top + box.height / 2];
}, [number, text, end]);

/** The link the card of the mark in the PDF copies. */
async function copiedLink(page) {
  if (!await button(page, "link").count()) await until("the saved mark is found", async () => {
    await page.mouse.click(...await letter(page, 1, "bolts in", false));
    return button(page, "link").isVisible();
  });
  await button(page, "link").click();
  await page.getByText("Link copied.").waitFor();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(link, /^\[\[[^[\]|]+\.pdf#page=\d+&annotation=\d+R&mark=[0-9a-f]{8}\|[^[\]|]+\]\]$/);
  return link;
}

async function pdfChecks(session, name) {
  const { page, shot, check } = session;
  const original = await bytesOf(page, "Files/manual.pdf");
  let once;
  await check("highlight, note and drawing on a PDF", async () => {
    await openNote(session, "Manual.md");
    await openPdf(session);
    await tool(page, "highlight");
    const [from, to] = [await letter(page, 1, "Wait until", false), await letter(page, 1, "seal ring", true)];
    await page.mouse.move(...from); await page.mouse.down(); await page.mouse.move(...to, { steps: 8 }); await page.mouse.up();
    await page.locator('[data-pdf-mark="highlight"] rect').nth(1).waitFor({ state: "attached" });
    assert.equal(await page.locator('[data-pdf-mark="highlight"] rect').count(), 2, "one box for each line");
    await tool(page, "note");
    await page1(page).click({ position: { x: 420, y: 130 } });
    await page.keyboard.type("Ask Jana which bolts: M4 or M5? Šroub");
    await shot("pdf-note-card");
    await page.locator('.annotate-card [data-annotate="done"]').click();
    await tool(page, "draw");
    await drag(page, page1(page), [[0.6, 0.42], [0.7, 0.38], [0.8, 0.42], [0.7, 0.46], [0.6, 0.42]]);
    await page.locator('[data-pdf-mark="ink"]').waitFor({ state: "attached" });
    await shot("pdf-marks");
    await button(page, "undo").click();
    assert.equal(await page.locator('[data-pdf-mark="ink"]').count(), 0);
    await button(page, "redo").click();
    assert.equal(await page.locator('[data-pdf-mark="ink"]').count(), 1);
  });
  await check("saving adds standard annotations after the file's own bytes", async () => {
    await button(page, "save").click();
    await page.getByText("Saved in manual.pdf").waitFor();
    once = await bytesOf(page, "Files/manual.pdf");
    assert.ok(once.length > original.length && original.equals(once.subarray(0, original.length)));
    const added = once.subarray(original.length).toString("latin1");
    for (const kind of ["Highlight", "Text", "Ink"]) assert.equal(added.split(`/Subtype /${kind}\n`).length + added.split(`/Subtype /${kind} `).length + added.split(`/Subtype /${kind}/`).length - 3, 1, kind);
    await writeFile(join(evidence, `${name}-manual-marked.pdf`), once);
    assert.equal(await button(page, "save").isDisabled(), true);
  });
  await check("a saved highlight is copied as a quote with a link to its page", async () => {
    await tool(page, "select");
    await words(page, 1).waitFor({ state: "attached" });
    await until("the saved mark is found", async () => {
      await page.mouse.click(...await letter(page, 1, "bolts in", false));
      return page.locator('[data-annotate-card="saved"]').isVisible();
    });
    await shot("pdf-saved-mark");
    await button(page, "quote").click();
    await page.getByText("Copied as a quote").waitFor();
    const quoted = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(quoted,
      `> Wait until the pressure gauge shows zero, then loosen the four bolts in the order shown. Keep the seal ring\n>\n> — [[${(await copiedLink(page)).slice(2).split("|")[0]}|manual, page 1]]\n`);
  });
  await check("the version history has the original PDF, and Restore brings back every byte of it", async () => {
    await openVersions(page);
    await page.locator(".file-versions canvas[data-pdf-page]").waitFor();
    await shot("pdf-versions");
    await page.locator('[data-version-kind="original"]').click();
    await restore(page);
    assert.ok(original.equals(await bytesOf(page, "Files/manual.pdf")), "byte for byte");
    await openVersions(page);
    await page.locator(".history-revision").first().click();
    await restore(page);
    assert.ok(once.equals(await bytesOf(page, "Files/manual.pdf")));
  });
  await check("words selected with the browser's own selection can be quoted or highlighted", async () => {
    const [from, to] = [await letter(page, 1, "Close the inlet", false), await letter(page, 1, "inlet valve", true)];
    await page.mouse.move(...from); await page.mouse.down(); await page.mouse.move(...to, { steps: 6 }); await page.mouse.up();
    await page.locator('[data-annotate-card="words"]').waitFor();
    await shot("pdf-selection");
    await button(page, "highlight").click();
    await page.locator('[data-pdf-mark="highlight"]').waitFor({ state: "attached" });
    await button(page, "undo").click();
  });
  await check("a saved mark is deleted, and a PDF changed elsewhere meanwhile is not written over", async () => {
    await page.mouse.click(...await letter(page, 1, "bolts in", false));
    await button(page, "delete").click();
    await page.evaluate(async () => {
      const bytes = await window.pkmSpike.store.readBytes("Files/manual.pdf");
      await window.pkmSpike.store.put("Files/manual.pdf", new Uint8Array([...bytes, 10]));
    });
    await button(page, "save").click();
    await page.getByRole("alert").getByText("was changed elsewhere").waitFor();
    assert.equal((await bytesOf(page, "Files/manual.pdf")).length, once.length + 1);
    await page.getByRole("button", { name: "Save as another file" }).click();
    await page.getByText("Saved as manual (marked).pdf").waitFor();
    assert.equal((await bytesOf(page, "Files/manual.pdf")).length, once.length + 1);
    await writeFile(join(evidence, `${name}-manual-deleted.pdf`), await bytesOf(page, "Files/manual (marked).pdf"));
    await leaveFile(session);
  });
  await check("words typed into a note that is there already are kept by a click elsewhere, by Save and over a conflict", async () => {
    await openNote(session, "Manual.md");
    await openPdf(session);
    await tool(page, "note");
    const field = page.locator(".annotate-card textarea"), at = { position: { x: 600, y: 300 } }, card = page.locator(".annotate-card");
    const path = "Files/manual.pdf";
    const notes = async (text) => (await bytesOf(page, path)).toString("latin1").split(`(${text})`).length - 1;
    await page1(page).click(at);
    await page.keyboard.type("One");
    await card.locator('[data-annotate="done"]').click();
    // A click elsewhere puts another card in its place.
    await page1(page).click(at);
    await field.fill("Two");
    await page1(page).click({ position: { x: 200, y: 420 } });
    await page.waitForFunction(() => document.querySelector(".annotate-card textarea")?.value === "");
    await page1(page).click(at);
    assert.equal(await field.inputValue(), "Two");
    // The same with Select, and with a click on the very same note.
    await field.fill("Three");
    await page1(page).click(at);
    assert.equal(await field.inputValue(), "Three");
    await tool(page, "select");
    await page1(page).click(at);
    await field.fill("Four");
    await page1(page).click({ position: { x: 700, y: 500 } });
    await card.waitFor({ state: "detached" });
    await page1(page).click(at);
    assert.equal(await field.inputValue(), "Four");
    // Save with the card still open, on a file changed elsewhere, and then beside it.
    await field.fill("Five");
    await page.evaluate(async (file) => { const { store } = window.pkmSpike; await store.put(file, new Uint8Array([...await store.readBytes(file), 10])); }, path);
    await button(page, "save").click();
    await page.getByRole("alert").getByText("was changed elsewhere").waitFor();
    await page1(page).click(at);
    assert.equal(await field.inputValue(), "Five", "the words are still there after a conflict");
    await field.fill("Six");
    await page.getByRole("button", { name: "Save as another file" }).click();
    await page.getByText("Saved as manual (marked) 1.pdf").waitFor();
    const copy = (await bytesOf(page, "Files/manual (marked) 1.pdf")).toString("latin1");
    assert.ok(copy.includes("(Six)") && !copy.includes("(Five)"), "the last words are in the file");
    assert.equal(await notes("Six"), 0);
    await leaveFile(session);
    // And a plain Save with the card open.
    await openPdf(session);
    await tool(page, "note");
    await page1(page).click(at);
    await page.keyboard.type("One");
    await card.locator('[data-annotate="done"]').click();
    await page1(page).click(at);
    await field.fill("Seven");
    await button(page, "save").click();
    await page.getByText("Saved in manual.pdf").waitFor();
    assert.equal(await notes("Seven"), 1);
    await leaveFile(session);
  });
  await check("a quote pasted into a note links to the page, and the link opens it", async () => {
    await page.locator(".wikilink", { hasText: "page three" }).click();
    await words(page, 3).waitFor({ state: "attached" });
    assert.equal(await page.locator(".annotate-at input").inputValue(), "3");
    await leaveFile(session);
  });
}

/** Touches by the browser's own protocol: `lines` are the ways of the fingers, step by step. */
async function touch(session, lines, hold = 16) {
  session.cdp ??= await session.context.newCDPSession(session.page);
  const at = (index) => lines.map((line, id) => ({ id, x: line[Math.min(index, line.length - 1)][0], y: line[Math.min(index, line.length - 1)][1] }));
  await session.cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
  for (let index = 1; index < Math.max(...lines.map((line) => line.length)); index += 1) {
    await session.cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(index) });
    await session.page.waitForTimeout(hold);
  }
  await session.cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  // The browser takes no tap within 300 ms of a stroke, on any page.
  await session.page.waitForTimeout(400);
}
const way = (from, to, steps = 10) => Array.from({ length: steps + 1 }, (_, i) => [from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps]);
async function pen(session, line) {
  session.cdp ??= await session.context.newCDPSession(session.page);
  const send = (type, [x, y], buttons) => session.cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, pointerType: "pen", clickCount: 1 });
  await send("mousePressed", line[0], 1);
  for (const place of line.slice(1)) await send("mouseMoved", place, 1);
  await send("mouseReleased", line[line.length - 1], 0);
}

async function phoneChecks(session, name) {
  const { page, shot, check } = session;
  await check("a finger draws on a picture, and two fingers zoom without a stroke", async () => {
    await openNote(session, "Pump.md");
    await annotate(session, "pump.png");
    const box = await sheet(page).boundingBox();
    const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
    await touch(session, [way(at(0.1, 0.42), at(0.5, 0.42))]);
    const one = await until("the stroke", () => inked(page), (count) => count > 0);
    await touch(session, [way(at(0.4, 0.5), at(0.2, 0.3)), way(at(0.6, 0.5), at(0.8, 0.7))]);
    await until("the picture is larger", async () => (await sheet(page).boundingBox()).width > box.width * 1.5);
    assert.equal(await inked(page), one, "two fingers leave no mark");
    await shot("picture-zoomed");
    await touch(session, [way(at(0.2, 0.3), at(0.42, 0.5)), way(at(0.8, 0.7), at(0.58, 0.5))]);
  });
  await check("the tools fit the phone, and each is large enough for a finger", async () => {
    for (const { width, height, x } of await page.locator(".file-page footer button, .file-page header button").evaluateAll((all) => all.filter((one) => one.offsetParent).map((one) => one.getBoundingClientRect().toJSON()))) {
      assert.ok(width >= 38 && height >= 44 && x >= 0 && x + width <= 412, `${width} by ${height} at ${x}`);
    }
    await tool(page, "arrow");
    const box = await sheet(page).boundingBox();
    const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
    await touch(session, [way(at(0.55, 0.8), at(0.66, 0.6))]);
    await tool(page, "blur");
    await touch(session, [way(at(0.13, 0.28), at(0.4, 0.35))]);
    await page.getByText("still shows the blurred part").waitFor();
    await tool(page, "text");
    await page.touchscreen.tap(...at(0.1, 0.9));
    await page.keyboard.type("Too low?");
    await shot("picture-tools");
  });
  await check("after a pen, fingers move the picture and draw nothing", async () => {
    await tool(page, "pen");
    const box = await sheet(page).boundingBox();
    const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
    const before = await inked(page);
    await pen(session, way(at(0.6, 0.2), at(0.9, 0.2)));
    const drawn = await until("the pen's stroke", () => inked(page), (count) => count > before);
    await touch(session, [way(at(0.2, 0.7), at(0.5, 0.7))]);
    assert.equal(await inked(page), drawn);
  });
  await check("saved on the phone, and the note shows it", async () => {
    await button(page, "save").tap();
    await saved(page);
    await leaveFile(session);
    assert.equal(await textOf(page, "Pump.md"), NOTE);
    await until("the mark is in the file", async () => close((await pixels(page, "Files/pump.png", [[360, 336]])).colours[0], [229, 52, 43], 60), true);
    await embedded(page, "pump.png").waitFor();
    await shot("picture-in-note");
  });
  await check("the phone's Back puts the tools away, asks about the marks, and returns to the same place", async () => {
    await page.evaluate((text) => window.pkmSpike.store.put("Tall.md", new TextEncoder().encode(text)), `# Tall\n\n${"One line of the note.\n\n".repeat(40)}![[Files/pump.png]]\n\n${"More of it.\n\n".repeat(20)}`);
    await page.reload();
    await page.getByRole("navigation", { name: "Main" }).waitFor();
    await openNote(session, "Tall.md");
    await annotate(session, "pump.png");
    const box = await sheet(page).boundingBox();
    await touch(session, [way([box.x + 40, box.y + 40], [box.x + 160, box.y + 60])]);
    const marks = await until("the stroke", () => inked(page), (count) => count > 0);
    const back = () => page.evaluate(() => history.back());
    await back();
    await page.locator(".file-page:not([data-annotating])").waitFor();
    assert.equal(await inked(page), marks, "the marks stay in sight");
    await shot("picture-reading");
    await page.waitForTimeout(150);
    await back();
    await question(page).waitFor();
    await shot("picture-unsaved");
    await question(page).getByRole("button", { name: "Keep editing" }).tap();
    assert.equal(await inked(page), marks);
    await page.waitForTimeout(150);
    await back();
    await page.locator("[data-discard]").tap();
    await filePage(page).waitFor({ state: "detached" });
    await embedded(page, "pump.png").waitFor();
    await until("the note is where it was", () => embedded(page, "pump.png").evaluate((img) => { const { top, bottom } = img.getBoundingClientRect(); return bottom > 0 && top < innerHeight; }));
    assert.equal(await textOf(page, "Tall.md").then((text) => text.includes("![[Files/pump.png]]")), true);
  });
  await check("a finger highlights, notes and draws on a PDF", async () => {
    await openNote(session, "Manual.md");
    await openPdf(session);
    await tool(page, "highlight");
    await touch(session, [way(await letter(page, 1, "Wait until", false), await letter(page, 1, "seal ring", true))]);
    await until("two lines", () => page.locator('[data-pdf-mark="highlight"] rect').count(), 2);
    await tool(page, "note");
    const box = await page1(page).boundingBox();
    await page.touchscreen.tap(box.x + box.width * 0.8, box.y + box.height * 0.1);
    await page.keyboard.type("Ask Jana: M4 or M5?");
    await shot("pdf-note-card");
    await page.locator('.annotate-card [data-annotate="done"]').tap();
    await tool(page, "draw");
    await touch(session, [[...way([box.x + 200, box.y + 330], [box.x + 260, box.y + 300]), ...way([box.x + 260, box.y + 300], [box.x + 330, box.y + 340])]]);
    await page.locator('[data-pdf-mark="ink"]').waitFor({ state: "attached" });
    await shot("pdf-marks");
    await button(page, "save").tap();
    await page.getByText("Saved in manual.pdf").waitFor();
    await writeFile(join(evidence, `${name}-manual-marked.pdf`), await bytesOf(page, "Files/manual.pdf"));
  });
  await check("one finger scrolls the PDF with Select, two fingers zoom it", async () => {
    await tool(page, "select");
    const top = () => page.locator(".annotate-stage").evaluate((stage) => stage.scrollTop);
    const before = await top();
    await touch(session, [way([200, 600], [200, 250])]);
    await until("scrolled", async () => await top() > before + 100);
    const { width } = await page1(page, 2).boundingBox();
    await touch(session, [way([180, 450], [100, 300]), way([230, 450], [320, 600])]);
    await until("larger", async () => (await page1(page, 2).boundingBox()).width > width * 1.5);
    await shot("pdf-zoomed");
    await leaveFile(session);
  });
}

/** Runs `act` and returns the longest and the usual time between two frames meanwhile, in ms. */
async function frames(page, act) {
  await page.evaluate(() => {
    window.__frames = []; let last = performance.now(); window.__watch = true;
    const next = (now) => { window.__frames.push(now - last); last = now; if (window.__watch) requestAnimationFrame(next); };
    requestAnimationFrame(next);
  });
  await act();
  const all = await page.evaluate(() => { window.__watch = false; return window.__frames.slice(1); });
  const sorted = [...all].sort((a, b) => a - b);
  return { count: all.length, usual: Math.round(sorted[Math.floor(sorted.length / 2)]), high: Math.round(sorted[Math.floor(sorted.length * 0.95)]), longest: Math.round(sorted[sorted.length - 1]) };
}

async function largeChecks(session) {
  const { page, shot, check } = session;
  await check("a 20 MP photo opens, draws and saves at full size", async () => {
    await page.evaluate(() => window.pkmSpike.store.put("Large.md", new TextEncoder().encode("# Large\n\n![[Files/large.jpg]]\n\n[[Files/long.pdf]]\n")));
    await page.reload();
    await openNote(session, "Large.md");
    const began = Date.now();
    await annotate(session, "large.jpg");
    const opened = Date.now() - began;
    const drawing = await smooth(page, async () => { for (let i = 0; i < 6; i += 1) await drag(page, sheet(page), Array.from({ length: 12 }, (_, at) => [0.1 + at * 0.07, 0.2 + i * 0.1 + (at % 2) * 0.05]), 6); });
    const box = await sheet(page).boundingBox();
    const zooming = await smooth(page, async () => {
      await page.keyboard.down("Control");
      await page.mouse.move(box.x + 300, box.y + 300);
      for (let i = 0; i < 30; i += 1) { await page.mouse.wheel(0, i < 15 ? -40 : 40); await page.waitForTimeout(16); }
      await page.keyboard.up("Control");
    });
    const saving = Date.now();
    await button(page, "save").click();
    await page.waitForFunction(() => /Save$/.test(document.querySelector('.file-page [data-annotate="save"]').textContent), null, { timeout: 30000 });
    await saved(page);
    const took = Date.now() - saving;
    console.log(`     20 MP photo: open ${opened} ms, save ${took} ms, frames while drawing ${JSON.stringify(drawing)}, while zooming ${JSON.stringify(zooming)}`);
    await leaveFile(session);
    const { width, height } = await pixels(page, "Files/large.jpg", []);
    assert.deepEqual([width, height], [5472, 3648]);
    // Generous, for a loaded test machine without a graphics card: a stroke that stutters takes far longer.
    assert.ok(drawing.usual <= 34 && drawing.high <= 100, `drawing: ${JSON.stringify(drawing)}`);
    assert.ok(opened < 6000 && took < 12000);
  });
  await check("a 200-page PDF scrolls and is marked without drawing every page", async () => {
    // A busy app hears of a page's coming and going at once, the oldest first.
    await page.evaluate(() => {
      const Watch = window.IntersectionObserver;
      window.IntersectionObserver = class extends Watch {
        constructor(tell, options) {
          super(options?.root?.classList?.contains("annotate-stage") ? (entries, own) => tell([{ isIntersecting: !entries.at(-1).isIntersecting }, ...entries], own) : tell, options);
        }
      };
    });
    const began = Date.now();
    await page.locator(".wikilink", { hasText: "long.pdf" }).click();
    await words(page, 1).waitFor({ state: "attached" });
    const opened = Date.now() - began;
    const stage = page.locator(".annotate-stage");
    const box = await stage.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const scrolling = await smooth(page, async () => { for (let i = 0; i < 60; i += 1) { await page.mouse.wheel(0, 700); await page.waitForTimeout(16); } });
    // The pages glide on while the number is typed: it stands still, and leaving it untyped goes nowhere.
    const field = page.locator(".annotate-at input");
    const top = () => stage.evaluate((one) => one.scrollTop);
    const glide = async () => { const was = await top(); await page.mouse.wheel(0, 7000); await until("the pages move", async () => await top() - was > 5000, true); };
    // A slow machine scrolls on for a while.
    const still = () => stage.evaluate((one) => new Promise((done) => {
      let last = -1, times = 0;
      const look = () => { times = one.scrollTop === last ? times + 1 : 0; last = one.scrollTop; if (times >= 20) done(); else requestAnimationFrame(look); };
      look();
    }));
    await still();
    const shown = await field.inputValue();
    await field.focus();
    await glide();
    assert.equal(await field.inputValue(), shown);
    await still();
    const left = await top();
    await field.blur();
    assert.equal(await top(), left);
    await until("the number follows again", async () => await field.inputValue() !== shown, true);
    const same = await field.inputValue();
    await field.focus();
    await glide();
    await page.keyboard.type(same);
    await page.keyboard.press("Enter");
    await until("back at the number it showed", () => field.inputValue(), same);
    await field.focus();
    await glide();
    await page.keyboard.type("180");
    await page.keyboard.press("Enter");
    await words(page, 180).waitFor({ state: "attached" });
    await page.waitForFunction(() => document.querySelector('[data-page="180"] canvas'));
    assert.ok(await page.locator(".annotate-page canvas").count() <= 6, "only pages near the window hold a picture");
    await button(page, "start").click();
    await tool(page, "highlight");
    const [from, to] = [await letter(page, 180, "Close the", false), await letter(page, 180, "housing", true)];
    const marking = await smooth(page, async () => { await page.mouse.move(...from); await page.mouse.down(); await page.mouse.move(...to, { steps: 30 }); await page.mouse.up(); });
    await page.locator('[data-pdf-mark="highlight"]').first().waitFor({ state: "attached" });
    await shot("pdf-page-180");
    const saving = Date.now();
    await button(page, "save").click();
    await page.getByText("Saved in long.pdf").waitFor({ timeout: 20000 });
    const saved = Date.now() - saving;
    assert.equal(await field.inputValue(), "180", "the place is kept after saving");
    console.log(`     200 pages: open ${opened} ms, save ${saved} ms, frames while scrolling ${JSON.stringify(scrolling)}, while highlighting ${JSON.stringify(marking)}`);
    assert.ok(scrolling.usual <= 34 && scrolling.high <= 120, `scrolling: ${JSON.stringify(scrolling)}`);
    assert.ok(marking.usual <= 34 && marking.high <= 120, `marking: ${JSON.stringify(marking)}`);
    await leaveFile(session);
  });
}

/** Nothing lies over the app, and every button of the page is inside it, however wide the panel is. */
async function fits(page) {
  assert.equal(await page.evaluate(() => document.querySelectorAll("dialog[open]").length), 0, "no window over the app");
  const seen = await filePage(page).evaluate((root) => {
    const room = root.closest(".doc-scroll").getBoundingClientRect(), box = root.getBoundingClientRect();
    const out = [...root.querySelectorAll("header button, footer button")].map((one) => [one.title || one.textContent, one.getBoundingClientRect()])
      .filter(([, one]) => one.width && (one.left < box.left - 0.5 || one.right > box.right + 0.5 || one.top < box.top || one.bottom > box.bottom + 0.5)).map(([name]) => name);
    return { out, inside: box.left >= room.left - 1 && box.right <= room.right + 1 && box.bottom <= room.bottom + 1, filled: box.height / room.height, wide: root.scrollWidth - root.clientWidth };
  });
  assert.deepEqual(seen.out, []);
  assert.ok(seen.inside && seen.filled > 0.98 && seen.wide <= 0, JSON.stringify(seen));
}
const panels = (page) => page.evaluate(() => [".side-open", "aside.ctx"].map((name) => { const one = document.querySelector(name); return Boolean(one?.getClientRects().length && one.getBoundingClientRect().width > 100); }));
const store = (page, path, text) => page.evaluate(([at, value]) => window.pkmSpike.store.put(at, new TextEncoder().encode(value)), [path, text]);
const row = (page, path) => page.locator(`[data-explorer-note="${path}"]`);
async function command(page, path, id) {
  await row(page, path).click({ button: "right" });
  await page.locator(`[data-explorer-command="${id}"]`).click();
}

async function tabChecks(session) {
  const { page, shot, check } = session;
  const both = "# Both\n\n![[Files/pump.png]]\n\n![[Files/photo.jpg]]\n\n[[Files/manual.pdf#page=2]]\n";
  const fresh = async (path, text) => {
    await store(page, path, text);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    if (!await row(page, "Files/pump.png").count()) await page.locator('[data-explorer-folder="Files"]').click();
    await openNote(session, path);
  };
  /** Save meets a file that was changed elsewhere, and goes into another one. */
  const saveAsAnother = async (path) => {
    await page.evaluate(async (at) => { const { store } = window.pkmSpike; await store.put(at, new Uint8Array([...await store.readBytes(at), 0])); }, path);
    await button(page, "save").click();
    await page.getByRole("button", { name: "Save as another file" }).click();
    await page.waitForFunction((name) => document.querySelector(".file-page header b").textContent !== name && !/Saving/.test(document.querySelector('.file-page [data-annotate="save"]').textContent), path.split("/").pop());
  };
  const stroke = async (places = [[0.2, 0.2], [0.6, 0.6]]) => {
    await drag(page, sheet(page), places);
    return until("the stroke", () => inked(page), (count) => count > 0);
  };
  await check("a picture opens in its own tab between both side panels, and reading and marking are one page", async () => {
    await fresh("Both.md", both);
    if (!(await panels(page))[1]) await page.locator("aside.right-rail button").first().click();
    assert.deepEqual(await panels(page), [true, true]);
    await embedded(page, "pump.png").click();
    await filePage(page).waitFor();
    await tabOf(page, "Files/pump.png").and(page.locator('[data-active="true"]')).waitFor();
    await page.locator('[data-picture-sheet="file"]').waitFor();
    assert.deepEqual(await panels(page), [true, true]);
    await fits(page);
    await shot("reading");
    await page.getByRole("button", { name: "Zoom in" }).click();
    await until("larger", () => page.locator(".annotate-zoom output").textContent(), "150 %");
    const before = await settled(page, sheet(page));
    await button(page, "start").click();
    await page.locator('[data-picture-sheet="marks"]').waitFor();
    assert.equal(await page.locator(".annotate-zoom output").textContent(), "150 %", "the zoom stays");
    const after = await settled(page, sheet(page));
    assert.ok(Math.abs(after.width - before.width) < before.width * 0.2, `${before.width} to ${after.width}`);
    await fits(page);
    await page.getByRole("button", { name: "Zoom out" }).click();
    await shot("annotating");
    // The left panel is used while the tools are out: nothing is modal.
    await row(page, "Files/photo.jpg").hover();
    await button(page, "done").click();
    await page.locator(".file-page:not([data-annotating])").waitFor();
  });
  await check("the file's own tab is used again, and the arrows go through the note's pictures", async () => {
    await noteTab(page, "Both.md").click();
    await embedded(page, "pump.png").click();
    await filePage(page).waitFor();
    assert.equal(await tabOf(page, "Files/pump.png").count(), 1);
    assert.equal(await page.locator("[data-viewer-count]").textContent(), "1 of 2");
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await tabOf(page, "Files/photo.jpg").waitFor();
    assert.equal(await tabOf(page, "Files/pump.png").count(), 0, "the same tab shows the next one");
    await page.keyboard.press("ArrowLeft");
    await tabOf(page, "Files/pump.png").waitFor();
    await closeTab(page, "Files/pump.png");
    await embedded(page, "pump.png").waitFor();
  });
  await check("the tools fit a narrow panel, light and dark", async () => {
    await embedded(page, "pump.png").click();
    await button(page, "start").click();
    await page.locator('[data-picture-sheet="marks"]').waitFor();
    for (const width of [1440, 1180, 1024, 900]) {
      await page.setViewportSize({ width, height: 800 });
      await settled(page, sheet(page));
      await fits(page);
      if (width < 1200) await shot(`narrow-${width}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "dark" });
    await stroke();
    await fits(page);
    await shot("annotating-dark");
    await page.emulateMedia({ colorScheme: "light" });
  });
  await check("unsaved marks survive another tab, with their steps, and the tab says so", async () => {
    const marks = await inked(page);
    const tab = tabOf(page, "Files/pump.png");
    await tab.locator(".tab-unsaved").waitFor();
    await noteTab(page, "Both.md").click();
    await embedded(page, "pump.png").waitFor();
    await tab.locator(".tab-unsaved").waitFor();
    await shot("other-tab");
    await tab.locator(".workspace-tab-label").click();
    await page.locator('[data-picture-sheet="marks"]').waitFor();
    assert.equal(await until("the marks", () => inked(page), (count) => count > 0), marks);
    await button(page, "undo").click();
    assert.equal(await inked(page), 0);
    await button(page, "redo").click();
    // Opened again from the note, it is the same tab with the same marks.
    await noteTab(page, "Both.md").click();
    await embedded(page, "pump.png").click();
    await filePage(page).waitFor();
    assert.equal(await until("the marks", () => inked(page), (count) => count > 0), marks);
    assert.equal(await tab.count(), 1);
    // A file opened from the explorer does not take the place of the marks.
    await openNote(session, "Quotes.md");
    assert.equal(await tab.count(), 1);
    await tab.locator(".workspace-tab-label").click();
  });
  await check("closing the tab, the window or the vault asks about unsaved marks", async () => {
    const leaves = () => page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    const marks = await until("the marks", () => inked(page), (count) => count > 0);
    const clean = await bytesOf(page, "Files/pump.png"), photo = await bytesOf(page, "Files/photo.jpg");
    assert.equal(await leaves(), false, "the browser asks");
    await closeTab(page, "Files/pump.png");
    await question(page).waitFor();
    await shot("unsaved");
    await question(page).getByRole("button", { name: "Keep editing" }).click();
    assert.equal(await inked(page), marks);
    // From another tab, too.
    await noteTab(page, "Both.md").click();
    await closeTab(page, "Files/pump.png");
    await question(page).waitFor();
    await page.keyboard.press("Escape");
    await question(page).waitFor({ state: "detached" });
    assert.equal(await tabOf(page, "Files/pump.png").count(), 1);
    await page.locator(".vault-trigger").click();
    await page.locator(".vault-choices").getByRole("button", { name: "Welcome screen" }).click();
    await question(page).waitFor();
    await question(page).getByRole("button", { name: "Keep editing" }).click();
    await page.keyboard.press("Escape");
    assert.equal(await tabOf(page, "Files/pump.png").count(), 1);
    await closeTab(page, "Files/pump.png");
    await page.locator("[data-save-marks]").click();
    await tabOf(page, "Files/pump.png").waitFor({ state: "detached" });
    assert.equal(await textOf(page, "Both.md"), both);
    await until("the marks are in the file", async () => !(await bytesOf(page, "Files/pump.png")).equals(clean));
    await embedded(page, "pump.png").waitFor();
    assert.equal(await leaves(), true, "nothing left to ask about");
    await annotate(session, "photo.jpg");
    await stroke();
    await closeTab(page, "Files/photo.jpg");
    await page.locator("[data-discard]").click();
    await tabOf(page, "Files/photo.jpg").waitFor({ state: "detached" });
    assert.ok(photo.equals(await bytesOf(page, "Files/photo.jpg")));
    await embedded(page, "photo.jpg").waitFor();
    // Several tabs at once are asked about together.
    await annotate(session, "photo.jpg");
    await stroke();
    await noteTab(page, "Both.md").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Close others" }).click();
    await question(page).waitFor();
    await question(page).getByRole("button", { name: "Keep editing" }).click();
    assert.equal(await tabOf(page, "Files/photo.jpg").count(), 1);
    await closeTab(page, "Files/photo.jpg");
    await page.locator("[data-discard]").click();
    await tabOf(page, "Files/photo.jpg").waitFor({ state: "detached" });
  });
  await check("a copy saved after the note's tab was left still gets into the note, beside what was written meanwhile", async () => {
    await fresh("Later.md", "# Later\n\nA line.\n\n![[Files/pump.png|400]]\n");
    await annotate(session, "pump.png");
    await stroke([[0.1, 0.7], [0.5, 0.7]]);
    await closeTab(page, "Later.md");
    await openNote(session, "Quotes.md");
    await store(page, "Later.md", "# Later\n\nWritten elsewhere.\n\nA line.\n\n![[Files/pump.png|400]]\n");
    await tabOf(page, "Files/pump.png").locator(".workspace-tab-label").click();
    await saveAsAnother("Files/pump.png");
    const edited = await page.locator(".file-page header b").textContent();
    await until("the note", () => textOf(page, "Later.md"), `# Later\n\nWritten elsewhere.\n\nA line.\n\n![[Files/${edited}|400]]\n`);
    assert.equal(await textOf(page, "Quotes.md"), vault["Quotes.md"], "no other note is touched");
    await leaveFile(session);
  });
  await check("a note that lost the picture meanwhile is left alone, and the app says so", async () => {
    await fresh("Gone.md", "# Gone\n\n![[Files/photo.jpg]]\n");
    await annotate(session, "photo.jpg");
    await stroke();
    await store(page, "Gone.md", "# Gone\n\nNo picture now.\n");
    await saveAsAnother("Files/photo.jpg");
    await page.getByRole("alert").getByText("the note still shows the other picture").waitFor();
    await shot("note-changed");
    assert.equal(await textOf(page, "Gone.md"), "# Gone\n\nNo picture now.\n");
    assert.ok(await bytesOf(page, "Files/photo (edited).jpg"), "the marks are in a file");
    await leaveFile(session);
  });
  await check("a file renamed meanwhile keeps its marks, is saved under its new name, and keeps its history", async () => {
    await fresh("Name.md", "# Name\n\n![[Files/pump.png]]\n");
    const before = await bytesOf(page, "Files/pump.png");
    await annotate(session, "pump.png");
    const marks = await stroke([[0.1, 0.3], [0.5, 0.3]]);
    await command(page, "Files/pump.png", "rename");
    const field = page.locator("[data-explorer-inline]");
    await field.fill("station");
    await field.press("Enter");
    await tabOf(page, "Files/station.png").waitFor();
    assert.equal(await until("the marks", () => inked(page), (count) => count > 0), marks);
    await until("the note follows", () => textOf(page, "Name.md"), "# Name\n\n![[Files/station.png]]\n");
    await button(page, "save").click();
    await saved(page);
    assert.equal(await textOf(page, "Name.md"), "# Name\n\n![[Files/station.png]]\n");
    assert.ok(!before.equals(await bytesOf(page, "Files/station.png")));
    assert.equal(await bytesOf(page, "Files/pump.png"), null, "nothing is written under the old name");
    // What was kept under the old name is found under the new one.
    await openVersions(page);
    assert.equal(await page.locator('[data-version-kind="original"]').count(), 1);
    await page.keyboard.press("Escape");
    await leaveFile(session);
  });
  await check("a file deleted meanwhile keeps its tab and its marks, and Save makes another file", async () => {
    await fresh("Name.md", "# Name\n\n![[Files/station.png]]\n");
    await annotate(session, "station.png");
    await stroke([[0.1, 0.8], [0.5, 0.8]]);
    await command(page, "Files/station.png", "delete");
    await page.getByRole("alert").getByText("Its marks are still here").waitFor();
    await shot("deleted");
    assert.equal(await bytesOf(page, "Files/station.png"), null);
    assert.ok(await inked(page) > 0);
    await button(page, "save").click();
    await saved(page);
    const path = `Files/${await page.locator(".file-page header b").textContent()}`;
    assert.notEqual(path, "Files/station.png", "the deleted file does not come back");
    assert.equal(await bytesOf(page, "Files/station.png"), null);
    assert.ok(await bytesOf(page, path), path);
    await until("the note", () => textOf(page, "Name.md"), `# Name\n\n![[${path}]]\n`);
    await leaveFile(session);
    // One without marks closes its tab, as every deleted file does.
    await row(page, path).click();
    await filePage(page).waitFor();
    await command(page, path, "delete");
    await tabOf(page, path).waitFor({ state: "detached" });
  });
  await check("a file and its folder deleted by another program do not come back with the marks", async () => {
    const path = "Attachments/photo (edited).jpg";
    await page.evaluate(async (at) => { const { store } = window.pkmSpike; await store.put(at, await store.readBytes("Files/photo.jpg")); }, path);
    await fresh("Alone.md", `# Alone\n\n![[${path}]]\n`);
    await annotate(session, "photo (edited).jpg");
    await stroke([[0.1, 0.8], [0.5, 0.8]]);
    // Nothing tells the app.
    await page.evaluate((at) => window.pkmSpike.store.remove(at), path);
    assert.equal(await bytesOf(page, path), null, "the test's own deletion");
    await button(page, "save").click();
    const another = page.getByRole("button", { name: "Save as another file" });
    await Promise.race([another.waitFor(), saved(page)]);
    if (await another.isVisible()) await another.click();
    await saved(page);
    const paths = await page.evaluate(() => window.pkmSpike.store.list());
    assert.deepEqual(paths.filter((one) => one.startsWith("Attachments/")), [], "the folder stays deleted");
    assert.ok(paths.includes("photo (edited) 2.jpg"), paths.join(", "));
    await leaveFile(session);
  });
  await check("a PDF keeps its page, zoom and unsaved marks over another tab, in a narrow panel too", async () => {
    await fresh("Both.md", both);
    await page.locator(".wikilink", { hasText: "page=2" }).or(page.locator(".wikilink", { hasText: "manual" })).first().click();
    await words(page, 2).waitFor({ state: "attached" });
    await fits(page);
    await shot("pdf-reading");
    await button(page, "start").click();
    assert.equal(await page.locator(".annotate-at input").inputValue(), "2", "the page stays");
    await tool(page, "draw");
    await drag(page, page1(page, 2), [[0.2, 0.3], [0.5, 0.35], [0.7, 0.3]]);
    await page.locator('[data-pdf-mark="ink"]').waitFor({ state: "attached" });
    // The end of page 1 is still in view: the number is that of the page being read, from the first moment.
    await page.locator('[data-page="2"]').evaluate((sheet) => {
      let box = sheet.parentElement;
      while (box.scrollTop === 0) box = box.parentElement;
      box.scrollTop -= 40;
    });
    await page.waitForTimeout(200);
    assert.equal(await page.locator(".annotate-at input").inputValue(), "2");
    await noteTab(page, "Both.md").click();
    await page.locator(".preview .ProseMirror").waitFor();
    await page.evaluate(() => {
      window.numbers = [];
      window.numberWatch = new MutationObserver(() => { const at = document.querySelector(".annotate-at input"); if (at) window.numbers.push(at.value); });
      window.numberWatch.observe(document.body, { subtree: true, childList: true, attributes: true });
    });
    await tabOf(page, "Files/manual.pdf").locator(".workspace-tab-label").click();
    await page.locator('[data-page="2"] [data-pdf-mark="ink"]').waitFor({ state: "attached" });
    assert.deepEqual([...new Set(await page.evaluate(() => { window.numberWatch.disconnect(); return window.numbers; }))], ["2"], "the number does not jump");
    assert.equal(await page.locator(".annotate-at input").inputValue(), "2");
    await page.setViewportSize({ width: 1024, height: 800 });
    await settled(page, page1(page, 2));
    await fits(page);
    assert.equal(await page.locator(".annotate-at input").inputValue(), "2", "the page stays in a narrower panel");
    await page.emulateMedia({ colorScheme: "dark" });
    await shot("pdf-narrow-dark");
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await button(page, "save").click();
    await page.getByText("Saved in manual.pdf").waitFor();
    await leaveFile(session);
  });
}

/** Where the original cannot be stored, its file is never written over: the marks go into a copy, and the app says why. */
async function copyChecks(session, { none }) {
  const { page, shot, check } = session;
  const why = page.locator(".file-page .annotate-notices").getByText("original could not be stored in the version history here");
  /** The browser refuses every new version of a picture or a PDF, as one with a full disk does. */
  if (!none) await page.evaluate(() => {
    const create = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = async function (options) {
      const stream = await create.call(this, options);
      const write = stream.write.bind(stream);
      // A version is a file named by its hash. Those of notes are small and still fit.
      if (/^[0-9a-f]{64}$/.test(this.name)) stream.write = (data) => data.length > 1500 ? Promise.reject(new DOMException("full", "QuotaExceededError")) : write(data);
      return stream;
    };
  });
  const label = none ? "no version history" : "a version that cannot be stored";
  await check(`${label}: a picture is saved as a copy, with the reason, and the copy goes on being written`, async () => {
    const original = await bytesOf(page, "Files/pump.png");
    await openNote(session, "Pump.md");
    await annotate(session, "pump.png");
    await drag(page, sheet(page), [[0.1, 0.4], [0.6, 0.4]]);
    if (none) await page.getByText("No version history is kept for this vault here").waitFor();
    await button(page, "save").click();
    await tabOf(page, "Files/pump (edited).png").waitFor();
    await saved(page);
    await why.waitFor();
    await shot(none ? "copy-no-history" : "copy-not-stored");
    assert.ok(original.equals(await bytesOf(page, "Files/pump.png")), "the original keeps every byte");
    await until("the note shows the copy", () => textOf(page, "Pump.md"), NOTE.replace("Files/pump.png", "Files/pump (edited).png"));
    const first = await bytesOf(page, "Files/pump (edited).png");
    await drag(page, sheet(page), [[0.1, 0.6], [0.6, 0.6]]);
    await button(page, "save").click();
    await saved(page);
    assert.ok(!first.equals(await bytesOf(page, "Files/pump (edited).png")));
    assert.equal(await bytesOf(page, "Files/pump (edited) 1.png"), null);
    await leaveFile(session);
  });
  await check(`${label}: a PDF is saved as a copy, with the reason, and the copy goes on being written`, async () => {
    const original = await bytesOf(page, "Files/manual.pdf");
    await openNote(session, "Manual.md");
    await openPdf(session);
    const note = async (y, text) => {
      await tool(page, "note");
      await page1(page).click({ position: { x: 420, y } });
      await page.keyboard.type(text);
      await page.locator('.annotate-card [data-annotate="done"]').click();
      await button(page, "save").click();
    };
    await note(130, "First");
    await tabOf(page, "Files/manual (marked).pdf").waitFor();
    await why.waitFor();
    assert.ok(original.equals(await bytesOf(page, "Files/manual.pdf")), "the original keeps every byte");
    await note(230, "Second");
    await page.getByText("Saved in manual (marked).pdf").waitFor();
    assert.equal(await bytesOf(page, "Files/manual (marked) 1.pdf"), null);
    assert.ok((await bytesOf(page, "Files/manual (marked).pdf")).toString("latin1").includes("(Second)"));
    if (none) { await button(page, "more").click(); assert.equal(await page.locator('[data-menu-item="versions"]').count(), 0, "no history is offered"); await page.keyboard.press("Escape"); }
    await leaveFile(session);
  });
}

const WRAPPER = "---\ntype: File\nfile: \"[[Files/manual.pdf]]\"\n---\n# Pump manual\n\nMy own words about it, kept as typed.\n";
/** The list of a PDF's annotations in its File object, and links to them from any note, in an object notebook. */
async function linkChecks(session) {
  const { page, check, phone } = session;
  /** In both themes. */
  const shot = async (what) => {
    for (const colorScheme of phone ? ["light", "dark"] : ["dark", "light"]) {
      await page.emulateMedia({ colorScheme });
      await session.shot(`${what}-${colorScheme}`);
    }
  };
  const press = (locator) => phone ? locator.tap() : locator.click();
  const show = async (path) => {
    // The app's own way to a note, whatever panel is in sight.
    // Right after a reload nobody hears the keys yet.
    await until("the switcher", async () => { await page.keyboard.press("Control+k"); return page.getByRole("combobox").last().waitFor({ timeout: 700 }).then(() => true, () => false); });
    await page.getByRole("combobox").last().fill(path.split("/").pop().replace(".md", ""));
    await press(page.locator(`[role="option"]:has-text("${path.split("/").pop().replace(".md", "")}")`).first());
    await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
  };
  const list = page.locator(".pdf-annotations:visible");
  const lit = page.locator(".annotate-lit");
  const inView = async () => {
    await lit.first().waitFor({ state: "attached" });
    const [mark, room] = [await lit.first().boundingBox(), await page.locator(".annotate-stage").boundingBox()];
    assert.ok(mark.y > room.y && mark.y + mark.height < room.y + room.height, `${JSON.stringify(mark)} in ${JSON.stringify(room)}`);
  };
  const back = () => phone ? page.evaluate(() => history.back()) : page.locator('.workspace-tab[data-active="true"] .workspace-tab-close').click();
  let link;
  await check("a PDF without annotations has no list", async () => {
    await show("Files/Pump manual.md");
    await page.locator('[data-pdf-embed="Files/manual.pdf"] canvas[data-pdf-page]').waitFor();
    assert.equal(await list.count(), 0);
  });
  await check("saved marks are listed in the File object at once: page, kind, words or comment", async () => {
    const embed = page.locator('[data-pdf-embed="Files/manual.pdf"]');
    if (phone) { await embed.locator(".embed-more").tap(); await page.locator('[data-menu-item="annotate"]').tap(); }
    else await embed.getByRole("button", { name: "Annotate" }).click();
    const field = page.locator(".annotate-at input");
    await field.fill("3"); await field.press("Enter");
    await words(page, 3).waitFor({ state: "attached" });
    await tool(page, "highlight");
    const line = [await letter(page, 3, "Wait until", false), await letter(page, 3, "seal ring", true)];
    if (phone) await touch(session, [way(...line)]);
    else { await page.mouse.move(...line[0]); await page.mouse.down(); await page.mouse.move(...line[1], { steps: 8 }); await page.mouse.up(); }
    await page.locator('[data-pdf-mark="highlight"]').waitFor({ state: "attached" });
    await tool(page, "note");
    const box = await page1(page, 3).boundingBox();
    const at = [box.x + box.width * 0.8, box.y + box.height * 0.16];
    if (phone) await page.touchscreen.tap(...at); else await page.mouse.click(...at);
    await page.keyboard.type("Ask Jana which bolts");
    await press(page.locator('.annotate-card [data-annotate="done"]'));
    await press(button(page, "save"));
    await page.getByText("Saved in manual.pdf").waitFor();
    if (phone) { await press(button(page, "done")); await page.waitForTimeout(300); }
    await back();
    await list.waitFor();
    assert.deepEqual((await list.locator(".pdf-annotation").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim()).sort(), [
      "Page 3 · Highlight Wait until the pressure gauge shows zero, then loosen the four bolts in the order shown. Keep the seal ring",
      "Page 3 · Note Ask Jana which bolts"].sort());
    assert.equal(await textOf(page, "Files/Pump manual.md"), WRAPPER, "the note itself is not written");
    await list.scrollIntoViewIfNeeded();
    await shot("list");
  });
  await check("a click on one opens the PDF there and lights it up", async () => {
    await press(list.locator(".pdf-annotation", { hasText: "Wait until" }));
    await filePage(page).waitFor();
    await inView();
    assert.equal(await lit.count(), 2, "one box for each line");
    await shot("shown");
    link = await (async () => { await press(button(page, "link")); await page.getByText("Link copied.").waitFor(); return page.evaluate(() => navigator.clipboard.readText()); })();
    await press(page.locator('.annotate-card [data-annotate="done"]'));
    assert.equal(await lit.count(), 0);
    await back();
    await list.waitFor();
    await press(list.locator("li", { hasText: "Wait until" }).locator("[data-copy-link]"));
    await list.getByText("Link copied.").waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), link, "the same link from both places");
    assert.match(link, /^\[\[Files\/manual\.pdf#page=3&annotation=\d+R&mark=[0-9a-f]{8}\|manual, page 3: Wait until the pressure gauge shows zero, then…\]\]$/);
  });
  await check("the link in another note opens the PDF itself at the annotation", async () => {
    await page.evaluate(([at, text]) => window.pkmSpike.store.put(at, new TextEncoder().encode(text)), ["Notes/Service.md", `---\ntype: Note\n---\n# Service\n\nFirst see ${link}.\n\nThen the [manual](../Files/manual.pdf#${link.split("#")[1].split("|")[0]}).\n`]);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await show("Notes/Service.md");
    await page.locator(".preview .wikilink").first().waitFor();
    await shot("link-in-note");
    for (const text of ["manual, page 3", "manual"]) {
      await press(page.locator(".preview").locator(".wikilink, a").filter({ hasText: text }).last());
      await filePage(page).waitFor();
      await inView();
      if (text === "manual, page 3") await shot("link-shown");
      await back();
      await filePage(page).waitFor({ state: "detached" });
      await page.locator('.note-header[data-path="Notes/Service.md"]').waitFor({ state: "attached" });
    }
  });
  await check("an annotation that is gone: the PDF opens at its page and says so, and another one is never shown for it", async () => {
    await page.evaluate(async () => {
      const { host } = window.pkmSpike;
      const [original] = (await host.attachmentVersions("Files/manual.pdf")).filter(({ kind }) => kind === "original");
      await host.replaceAttachment({ path: "Files/manual.pdf", bytes: await host.readAttachmentVersion("Files/manual.pdf", original.revision), expectedRevision: (await host.readAttachment("Files/manual.pdf")).revision });
    });
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await show("Notes/Service.md");
    await press(page.locator(".preview .wikilink").first());
    await page.getByText("This annotation is no longer in manual.pdf. Page 3 is shown instead.").waitFor();
    assert.equal(await page.locator(".annotate-at input").inputValue(), "3");
    assert.equal(await lit.count(), 0);
    await shot("gone");
    assert.equal(await textOf(page, "Files/Pump manual.md"), WRAPPER);
  });
}

const wanted = (what) => !options.only || options.only === what;
if (wanted("desktop")) {
  const session = await start("desktop");
  await pictureChecks(session, "desktop");
  await session.context.close();
}
if (wanted("pdf")) {
  const session = await start("desktop");
  await pdfChecks(session, "desktop");
  await session.context.close();
}
if (wanted("tabs")) {
  const session = await start("tabs", { kept: true });
  await tabChecks(session);
  await session.context.close();
}
if (wanted("copies")) {
  for (const none of [true, false]) {
    const session = await start(none ? "none" : "full", none ? { folder: true } : {});
    await copyChecks(session, { none });
    await session.context.close();
  }
}
if (wanted("links")) {
  for (const phone of [false, true]) {
    const session = await start(phone ? "links-phone" : "links", { phone, dark: phone, objects: { "Files/manual.pdf": pdf(4), "Files/Pump manual.md": WRAPPER } });
    await linkChecks(session);
    await session.context.close();
  }
}
if (wanted("phone")) {
  const session = await start("phone", { phone: true, dark: true, compact: true });
  await phoneChecks(session, "phone");
  await session.context.close();
}
if (wanted("large")) {
  const session = await start("large");
  await largeChecks(session);
  await session.context.close();
}
await browser.close();
server.close();
for (const failure of failures) console.error(`FAILED ${failure}`);
console.log(failures.length ? `${failures.length} failed` : "All annotate checks passed.");
process.exit(failures.length ? 1 : 0);
