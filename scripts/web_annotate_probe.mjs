#!/usr/bin/env node
// Marks on pictures and PDFs in the built web app, on a synthetic vault: every
// tool, Undo and Redo, the edited picture beside its original, "Edit again" and
// the way back, a blur that takes the pixels out, the PDF's own annotations,
// quotes with a link to a page, fingers and a pen on a phone, a file changed
// elsewhere that is not written over, and a 20 MP photo and a 200-page PDF.
// Screenshots and the saved files go to test-results/annotate/.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_annotate_probe.mjs [--only desktop|phone|large]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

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

async function start(name, { phone = false, dark = false, compact = false } = {}) {
  const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, deviceScaleFactor: 2,
    colorScheme: dark ? "dark" : "light", hasTouch: phone, isMobile: phone, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => failures.push(`${name}: page error: ${error.message}`));
  await page.route((address) => address.protocol.startsWith("http") && address.hostname !== "127.0.0.1", (route) => route.abort());
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.evaluate(async (files) => {
    for (const [path, base64] of files) await window.pkmSpike.store.put(path, Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
  }, Object.entries(vault).map(([path, bytes]) => [path, Buffer.from(bytes).toString("base64")]));
  await pictures(page);
  await page.reload();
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
      // The next check starts from the note, without the editor.
      for (let i = 0; i < 3 && await page.locator("dialog.annotate").count(); i += 1) {
        await page.keyboard.press("Escape");
        await page.locator('[data-annotate="discard"]').click({ timeout: 500 }).catch(() => undefined);
      }
    }
  };
  return { page, context, shot, check, phone };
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
/** The editors' own files the page asked for. */
const loaded = (page) => page.evaluate(() => performance.getEntriesByType("resource").map(({ name }) => /(annotate-(?:picture|pdf|parts))/.exec(name)?.[1]).filter(Boolean));
const editor = (page) => page.locator("dialog.annotate");
const sheet = (page) => page.locator("[data-picture-sheet]");
const tool = (page, name) => page.locator(`dialog.annotate [data-tool="${name}"]:is(button)`).click();
const button = (page, name) => page.locator(`dialog.annotate [data-annotate="${name}"]`);
async function closed(page) { await editor(page).waitFor({ state: "detached" }); }
/** Opens the picture named `file` in the open note from its bar, or from the three dots on a phone. */
async function annotate({ page, phone }, file) {
  const picture = page.locator(`.media-resize:has(img[data-name="${file}"])`).first();
  await picture.locator("img").scrollIntoViewIfNeeded();
  if (phone) { await picture.locator(".embed-more").tap(); await page.locator('[data-menu-item="annotate"]').tap(); }
  else { await picture.hover(); await picture.getByRole("button", { name: "Annotate" }).click(); }
  await sheet(page).waitFor();
  await page.waitForFunction(() => document.querySelector("[data-picture-sheet] canvas")?.width > 1);
}
/** A mouse stroke through places given as parts of the box of `locator`. */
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
  const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
  let count = 0;
  for (let at = 3; at < data.length; at += 4) if (data[at]) count += 1;
  return count;
});

async function pictureChecks(session, name) {
  const { page, shot, check } = session;
  const original = await bytesOf(page, "Files/pump.png");
  const EDITED = "Files/pump (edited).png";
  await check("the editors are not loaded before one is opened", async () => {
    await openNote(session, "Pump.md");
    await page.locator('img[data-name="pump.png"]').waitFor();
    // What the page itself loaded: the service worker keeps every file for use offline.
    assert.deepEqual(await loaded(page), []);
  });
  await check("every tool draws, and Undo and Redo walk through the marks", async () => {
    await annotate(session, "pump.png");
    assert.ok((await loaded(page)).includes("annotate-picture"));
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
  await check("saving makes a file beside the original, and only the embed's name changes in the note", async () => {
    await button(page, "save").click();
    await closed(page);
    await until("the note shows the edited picture", () => textOf(page, "Pump.md"), NOTE.replace("Files/pump.png", "Files/pump (edited).png"));
    assert.ok(original.equals(await bytesOf(page, "Files/pump.png")), "the original keeps every byte");
    await page.locator('img[data-name="pump (edited).png"]').waitFor();
    // The phone number was at x 60–430, y 240–270 of the original; the crop took 80 lines off the top.
    const row = Array.from({ length: 60 }, (_, i) => [180 + i * 4, 172]);
    const [before, after] = [await pixels(page, "Files/pump.png", row.map(([x, y]) => [x, y + 80])), await pixels(page, EDITED, row)];
    assert.deepEqual([after.width, after.height], [1200, 720]);
    const jumps = (colours) => colours.slice(1).reduce((sum, colour, i) => sum + Math.abs(colour[0] - colours[i][0]), 0);
    assert.ok(jumps(before.colours) > 1000 && jumps(after.colours) < 120, `the letters are gone: ${jumps(before.colours)} to ${jumps(after.colours)}`);
    const { colours: [line] } = await pixels(page, EDITED, [[Math.round(0.56 * 1200), 300]]);
    assert.ok(close(line, [31, 111, 235]), `the blue box is in the file: ${line}`);
    await writeFile(join(evidence, `${name}-pump-edited.png`), await bytesOf(page, EDITED));
    await shot("picture-in-note");
  });
  await check("edit again has every mark back, and writes the same file", async () => {
    await annotate(session, "pump (edited).png");
    assert.equal(await button(page, "redo").isDisabled(), true);
    await button(page, "undo").click();
    await button(page, "undo").click();
    await page.getByText("still shows the blurred part").waitFor({ state: "detached" });
    await button(page, "save").click();
    await closed(page);
    const { height, colours } = await pixels(page, EDITED, Array.from({ length: 60 }, (_, i) => [180 + i * 4, 252]));
    assert.equal(height, 800);
    assert.ok(new Set(colours.map(([red]) => red)).size > 3, "the words the blur covered are read again: they came from the original");
    assert.equal(await bytesOf(page, "Files/pump (edited) 1.png"), null);
  });
  await check("an edited picture changed elsewhere meanwhile is not written over", async () => {
    await annotate(session, "pump (edited).png");
    await drag(page, sheet(page), [[0.1, 0.9], [0.3, 0.9]]);
    const theirs = await bytesOf(page, "Files/photo.jpg");
    await page.evaluate(async () => window.pkmSpike.store.put("Files/pump (edited).png", await window.pkmSpike.store.readBytes("Files/photo.jpg")));
    await button(page, "save").click();
    await page.getByRole("alert").getByText("was changed elsewhere").waitFor();
    await shot("picture-conflict");
    assert.ok(theirs.equals(await bytesOf(page, EDITED)));
    await page.getByRole("button", { name: "Save as another file" }).click();
    await closed(page);
    assert.ok(theirs.equals(await bytesOf(page, EDITED)));
    await until("the note shows the new file", () => textOf(page, "Pump.md"), NOTE.replace("Files/pump.png", "Files/pump (edited) 1.png"));
  });
  await check("Back to the original", async () => {
    const picture = page.locator('.media-resize:has(img[data-name="pump (edited) 1.png"])');
    await picture.hover();
    await picture.locator(".embed-more").click();
    await shot("picture-menu");
    await page.locator('[data-menu-item="original-picture"]').click();
    await until("the note is as it was", () => textOf(page, "Pump.md"), NOTE);
    assert.ok(await bytesOf(page, "Files/pump (edited) 1.png"), "the edited picture stays");
  });
  await check("a Markdown image keeps its words, width and title", async () => {
    await annotate(session, "photo.jpg");
    await drag(page, sheet(page), [[0.2, 0.2], [0.6, 0.6]]);
    await button(page, "save").click();
    await closed(page);
    await until("the note", () => textOf(page, "Pump.md"), NOTE.replace("(Files/photo.jpg", "(Files/photo%20%28edited%29.jpg"));
    await page.locator('img[data-name="photo (edited).jpg"]').waitFor();
    assert.equal((await pixels(page, "Files/photo (edited).jpg", [])).width, 1600);
  });
  await check("marks that are not saved are not lost without a question", async () => {
    await annotate(session, "pump.png");
    await drag(page, sheet(page), [[0.2, 0.2], [0.6, 0.6]]);
    await page.keyboard.press("Escape");
    await page.getByRole("alertdialog").waitFor();
    await shot("picture-unsaved");
    await page.getByRole("button", { name: "Keep editing" }).click();
    assert.ok(await inked(page) > 0);
    await button(page, "close").click();
    await button(page, "discard").click();
    await closed(page);
  });
}

const page1 = (page, number = 1) => page.locator(`dialog.annotate [data-page="${number}"]`);
const words = (page, number) => page.locator(`dialog.annotate [data-page="${number}"] .textLayer[data-ready]`);
async function openPdf({ page, phone }) {
  const embed = page.locator('[data-pdf-embed="Files/manual.pdf"]');
  await embed.locator("canvas[data-pdf-page]").waitFor({ state: "attached" });
  if (phone) { await embed.locator(".embed-more").tap(); await page.locator('[data-menu-item="annotate"]').tap(); }
  else await embed.getByRole("button", { name: "Annotate" }).click();
  await words(page, 1).waitFor({ state: "attached" });
}
/** The middle of the first or last letter of a line of the page. */
const letter = (page, number, text, end) => page.evaluate(([at, wanted, last]) => {
  const span = [...document.querySelectorAll(`dialog.annotate [data-page="${at}"] .textLayer span`)].find((one) => one.textContent.includes(wanted));
  const range = document.createRange();
  const from = span.firstChild.data.indexOf(wanted) + (last ? wanted.length - 1 : 0);
  range.setStart(span.firstChild, from); range.setEnd(span.firstChild, from + 1);
  const box = range.getBoundingClientRect();
  return [last ? box.right - 0.5 : box.left + 0.5, box.top + box.height / 2];
}, [number, text, end]);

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
    await button(page, "done").click();
    await tool(page, "draw");
    await drag(page, page1(page), [[0.6, 0.62], [0.7, 0.58], [0.8, 0.62], [0.7, 0.66], [0.6, 0.62]]);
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
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
      "> Wait until the pressure gauge shows zero, then loosen the four bolts in the order shown. Keep the seal ring\n>\n> — [[Files/manual.pdf#page=1|manual, page 1]]\n");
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
    await button(page, "close").click();
    await closed(page);
  });
  await check("a quote pasted into a note links to the page, and the link opens it", async () => {
    await page.locator(".wikilink", { hasText: "page three" }).click();
    await page.getByText("3 of 4").waitFor();
    await page.locator("[data-annotate-open]").click();
    await words(page, 3).waitFor({ state: "attached" });
    assert.equal(await page.locator(".annotate-at input").inputValue(), "3");
    await button(page, "close").click();
    await closed(page);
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
    for (const { width, height, x } of await page.locator("dialog.annotate footer button, dialog.annotate header button").evaluateAll((all) => all.filter((one) => one.offsetParent).map((one) => one.getBoundingClientRect().toJSON()))) {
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
    await closed(page);
    await until("the note", () => textOf(page, "Pump.md"), NOTE.replace("Files/pump.png", "Files/pump (edited).png"));
    await page.locator('img[data-name="pump (edited).png"]').waitFor();
    await shot("picture-in-note");
  });
  await check("the phone's Back asks before it leaves marks", async () => {
    await annotate(session, "pump.png".replace(".png", " (edited).png"));
    const box = await sheet(page).boundingBox();
    await touch(session, [way([box.x + 40, box.y + 40], [box.x + 160, box.y + 60])]);
    await page.evaluate(() => document.querySelector("dialog.annotate").dispatchEvent(new Event("cancel", { cancelable: true })));
    await button(page, "discard").tap();
    await closed(page);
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
    await button(page, "done").tap();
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
    await button(page, "close").tap();
    await closed(page);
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
    await editor(page).waitFor({ state: "detached", timeout: 30000 });
    const saved = Date.now() - saving;
    console.log(`     20 MP photo: open ${opened} ms, save ${saved} ms, frames while drawing ${JSON.stringify(drawing)}, while zooming ${JSON.stringify(zooming)}`);
    const { width, height } = await pixels(page, "Files/large (edited).jpg", []);
    assert.deepEqual([width, height], [5472, 3648]);
    // Generous, for a loaded test machine without a graphics card: a stroke that stutters takes far longer.
    assert.ok(drawing.usual <= 34 && drawing.high <= 100, `drawing: ${JSON.stringify(drawing)}`);
    assert.ok(opened < 6000 && saved < 12000);
  });
  await check("a 200-page PDF scrolls and is marked without drawing every page", async () => {
    await page.locator(".wikilink", { hasText: "long.pdf" }).click();
    await page.getByText("1 of 200").waitFor();
    const began = Date.now();
    await page.locator("[data-annotate-open]").click();
    await words(page, 1).waitFor({ state: "attached" });
    const opened = Date.now() - began;
    const stage = page.locator(".annotate-stage");
    const box = await stage.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const scrolling = await smooth(page, async () => { for (let i = 0; i < 60; i += 1) { await page.mouse.wheel(0, 700); await page.waitForTimeout(16); } });
    const field = page.locator(".annotate-at input");
    await field.fill("180");
    await field.press("Enter");
    await words(page, 180).waitFor({ state: "attached" });
    await page.waitForFunction(() => document.querySelector('[data-page="180"] canvas'));
    assert.ok(await page.locator(".annotate-page canvas").count() <= 6, "only pages near the window hold a picture");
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
    await button(page, "close").click();
    await closed(page);
  });
}

const wanted = (what) => !options.only || options.only === what;
if (wanted("desktop")) {
  const session = await start("desktop");
  await pictureChecks(session, "desktop");
  await pdfChecks(session, "desktop");
  await session.context.close();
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
