#!/usr/bin/env node
// The two exports in the native desktop window (tauri-driver, WebKitWebDriver):
// a note as a PDF, read back with PDF.js, and the whole vault as one ZIP, read
// back with unzip. The save dialog is answered through PKM_TEST_SAVE_FILE. The
// vault is synthetic, opened read-only, and byte for byte the same afterwards.
//
//   node scripts/desktop_export.mjs apps/desktop/src-tauri/target/debug/pkm-desktop
import { ARRIVE } from "./desktop_still.mjs";
import { files, sample } from "./pdf_export_vault.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const [desktopBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary, "usage: desktop_export.mjs PKM_DESKTOP");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const evidence = join(root, "test-results", "desktop-export");

/** A PNG with a soft gradient. */
function png(width, height) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set([90 + 100 * y / height, 150 + 60 * x / width, 190], y * (width * 3 + 1) + 1 + x * 3);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head.set([8, 2], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}
const pause = (time) => new Promise((done) => setTimeout(done, time));

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-export-")), vault = join(workspace, "vault"), out = join(workspace, "saved");
let session;
try {
  const written = { "build/out.js": Buffer.from("1;"), "dist/app.css": Buffer.from("a{}") };
  for (const [path, value] of Object.entries(files)) {
    const name = path.replace("lake.jpg", "lake.png");
    written[name] = typeof value === "string" ? Buffer.from(path === "Field guide.md" ? sample.replace("lake.jpg", "lake.png") : value) : png(value.width, value.height);
  }
  for (const [path, bytes] of Object.entries(written)) {
    await mkdir(dirname(join(vault, path)), { recursive: true });
    await writeFile(join(vault, path), bytes);
  }
  await mkdir(evidence, { recursive: true });
  const wrapper = join(workspace, "pkm-desktop-export");
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_TEST_SAVE_FILE='${out}'\nexec '${desktopBinary}' '${vault}'\n`);
  await chmod(wrapper, 0o755);
  session = (await webdriver("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } } })).sessionId;
  const call = (method, path, body) => webdriver(method, `/session/${session}${path}`, body);
  const run = (script, ...args) => call("POST", "/execute/sync", { script, args });
  const until = async (script, seconds = 15) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await pause(100)) { const value = await run(script).catch(() => null); if (value) return value; }
    throw new Error(`Timed out waiting for ${script}; the window says: ${await run("return document.querySelector('[data-pdf-status]')?.innerText ?? document.body.innerText")}; ${JSON.stringify(await run("return window.__pageErrors"))}`);
  };
  const click = async (selector) => {
    const element = (await call("POST", "/element", { using: "css selector", value: selector }))[ELEMENT];
    await run(`${ARRIVE} arguments[0].scrollIntoView({ block: "center" });`, { [ELEMENT]: element });
    await call("POST", `/element/${element}/click`, {});
  };
  const shot = async (name) => writeFile(join(evidence, `${name}.png`), Buffer.from(await call("GET", "/screenshot"), "base64"));

  const note = `nav[aria-label="Files"] button[title="Field guide.md"]`;
  await until(`return !!document.querySelector('${note}')`, 30);
  await run(`window.__pageErrors = [];
    for (const kind of ["error", "unhandledrejection"]) window.addEventListener(kind, (event) => window.__pageErrors.push(String(event.message ?? event.reason)));
    document.addEventListener("securitypolicyviolation", (event) => window.__pageErrors.push("refused: " + event.violatedDirective + " " + event.blockedURI));`);
  await click(note);
  await until("return !!document.querySelector('.preview .ProseMirror .katex, .preview .katex')");
  await run("document.querySelector('[data-export-pdf]').closest('details').open = true");
  await click("[data-export-pdf]");
  await until(`return !!document.querySelector('.pdf-scroll[aria-busy="false"] .pdf-sheet')`, 40);
  await pause(300);
  await shot("pdf");
  const seen = await run("return document.querySelectorAll('[data-pdf-page-view]').length");
  await click("[data-pdf-save]");
  await until(`return /is saved/.test(document.querySelector("[data-pdf-status]").textContent)`, 25);
  const pdfFile = join(evidence, "sample.pdf");
  await writeFile(pdfFile, await readFile(out));
  await rename(out, join(workspace, "first.pdf"));

  const pdfjs = await import(pathToFileURL(createRequire(join(root, "apps/desktop/package.json")).resolve("pdfjs-dist/legacy/build/pdf.mjs")));
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await readFile(pdfFile)), verbosity: 0 }).promise;
  let words = "", links = 0, shifted = 0, letters = 0, inPicture;
  for (let index = 1; index <= pdf.numPages; index++) {
    const page = await pdf.getPage(index);
    const { items } = await page.getTextContent();
    words += items.map((item) => item.str).join("");
    inPicture ??= items.find((item) => item.str.startsWith("Arrive"))?.height;
    links += (await page.getAnnotations()).length;
    // The numbers between letters are where the page differs from the font's own spacing, in thousandths.
    const drawn = await page.getOperatorList();
    drawn.fnArray.forEach((fn, at) => { if (fn === pdfjs.OPS.showText) for (const part of drawn.argsArray[at][0]) if (typeof part === "number") shifted += Math.abs(part); else letters++; });
  }
  assert.equal(pdf.numPages, seen, "the pages of the preview");
  for (const part of ["Příliš žluťoučký kůň", "return thickness * 10", "Night below", "Never walk alone", "bearing layer"]) assert.ok(words.includes(part), `can be copied: ${part}`);
  assert.ok(links >= 3, "links");
  assert.ok(inPicture > 5, `words in a diagram have their size: ${inPicture} pt`);
  assert.ok(shifted / letters < 9, `letters stand where the font puts them, not on whole screen pixels: ${(shifted / letters).toFixed(1)} off on average`);
  await run(`[...document.querySelectorAll("button")].find((button) => button.textContent === "Close" && button.closest(".u-dialog, dialog, [role=dialog]")).click()`);

  await run(`document.querySelector('button[aria-label="Settings"], button[title="Settings"]').click()`);
  await until(`const tab = [...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "Vault" && button.closest("[aria-label=Settings]")); tab?.click(); return !!tab`);
  await until(`const go = [...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "Export…"); go?.click(); return !!go`);
  await until("return !!document.querySelector('[data-export-done]')", 30);
  await run("document.querySelector('[data-export-done]').scrollIntoView({ block: 'center' })");
  await shot("vault");
  const zip = join(workspace, "all.zip");
  await rename(out, zip);
  const names = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).trim().split("\n").filter((name) => !name.endsWith("/")).sort();
  assert.deepEqual(names, Object.keys(written).sort(), "every file, build and dist too");
  for (const [path, bytes] of Object.entries(written)) {
    assert.ok(execFileSync("unzip", ["-p", zip, path], { maxBuffer: 1 << 26 }).equals(bytes), `in the ZIP: ${path}`);
    assert.ok((await readFile(join(vault, path))).equals(bytes), `unchanged: ${path}`);
  }
  assert.deepEqual(await run("return window.__pageErrors"), [], "page errors");
  console.log(`desktop export: ${pdf.numPages} pages with ${links} links, letters ${(shifted / letters).toFixed(1)}/1000 em off the font's spacing, ${names.length} files in the ZIP, passed.`);
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
