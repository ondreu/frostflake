// The rig of the block editor probe: serves the built web app, seeds synthetic
// notes, and drives the editor the way a person does (mouse and keyboard only).
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".json": "application/json" };

/** The built app on a local port. */
export async function serve(dist = process.env.PROBE_DIST ?? join(root, "apps/web/dist")) {
  const server = createServer(async (request, response) => {
    const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
    if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
    createReadStream(path).pipe(response);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${server.address().port}/?store=opfs`, close: () => server.close() };
}

export function browserType(name = "chromium") {
  const type = createRequire(join(root, "apps/web/package.json"))("playwright")[name];
  assert.ok(type, `Unknown browser ${name}`);
  return type;
}

const UNITS = ".preview .ProseMirror > *";

/** One open vault in a page, with the note under test. */
export class Rig {
  constructor(page, phone) { this.page = page; this.phone = phone; this.path = null; this.errors = []; page.on("pageerror", (error) => this.errors.push(String(error))); }

  static async open(browser, url, notes, { phone = false, viewport = phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, theme = "light", density, scale = 1, settings } = {}) {
    const context = await browser.newContext({ viewport, colorScheme: theme, deviceScaleFactor: scale,
      permissions: browser.browserType().name() === "chromium" ? ["clipboard-read", "clipboard-write"] : [],
      ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const rig = new Rig(page, phone);
    await page.goto(url);
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30_000 });
    await page.evaluate(async (files) => {
      for (const [path, text] of Object.entries(files)) await window.pkmSpike.store.put(path, typeof text === "string" ? new TextEncoder().encode(text) : Uint8Array.from(text));
    }, notes);
    if (density || settings) await page.evaluate((own) => localStorage.setItem("pkm-settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("pkm-settings") ?? "{}"), ...own })), { ...(density ? { density } : {}), ...settings });
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30_000 });
    return rig;
  }

  close() { return this.page.context().close(); }

  async note(path) {
    const { page } = this;
    if (this.phone) {
      // Back stands under the keyboard's bar until the keyboard is gone.
      const hide = page.getByRole("button", { name: "Hide keyboard" });
      if (this.path && await hide.count()) await hide.click();
      // Back goes through the notes that were open, then to the list.
      for (let i = 0; this.path && i < 9 && !(await page.locator('nav[aria-label="Files"]').isVisible()); i += 1) {
        await page.getByRole("button", { name: "Back" }).first().click();
        await page.waitForTimeout(300);
      }
      const explorer = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
      if (await explorer.count()) await explorer.click();
    }
    await page.locator(`nav[aria-label="Files"] button[title="${path}"]`).click();
    await page.locator(`.note-header[data-path="${path}"]`).first().waitFor({ state: "attached" });
    await page.locator(".preview .ProseMirror .unit").first().waitFor();
    await page.waitForTimeout(80);
    this.path = path;
  }

  async source(path = this.path) {
    const bytes = await this.page.evaluate(async (at) => Array.from((await window.pkmSpike.store.read(at)).bytes), path);
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(new Uint8Array(bytes));
  }

  /** Waits until the stored note is `wanted`, then checks that it stays so. */
  async saved(wanted, what = "the stored bytes") {
    let last = "";
    for (let tries = 0; tries < 60; tries += 1) {
      last = await this.source();
      if (last === wanted) break;
      await this.page.waitForTimeout(60);
    }
    assert.equal(last, wanted, what);
  }

  /** What the reader sees: each block's kind and text (controls left out), and the caret. */
  look() {
    return this.page.evaluate((units) => {
      const clean = (node) => {
        const copy = node.cloneNode(true);
        copy.querySelectorAll(".block-controls, .u-marker, figcaption, .props-fold, .ProseMirror-trailingBreak, .phone-note-chips").forEach((each) => each.remove());
        return copy;
      };
      const blocks = Array.from(document.querySelectorAll(units)).map((node) => {
        const unit = node.matches(".unit") ? node : node.querySelector(".unit") ?? node;
        const kind = unit.dataset.unit ?? "?";
        const heading = unit.querySelector("h1,h2,h3,h4,h5,h6");
        const box = unit.querySelector("input[type=checkbox]");
        const type = kind === "heading" ? heading?.tagName.toLowerCase() : kind === "list_item" ? (box ? (box.checked ? "done" : "task") : /\d/.test(unit.querySelector(".u-marker")?.textContent ?? "") ? "number" : "bullet") : kind;
        return { type, text: clean(unit).textContent, html: clean(unit.querySelector("h1,h2,h3,h4,h5,h6,p,.u-text,blockquote,code") ?? unit).innerHTML };
      });
      return blocks;
    }, UNITS);
  }

  /** `type:text` per block, the empty paragraph kept for typing at the end left out. */
  async lines() {
    const blocks = await this.look();
    while (blocks.length && blocks.at(-1).type === "paragraph" && !blocks.at(-1).text) blocks.pop();
    return blocks.map((block) => `${block.type}:${block.text}`);
  }

  async shows(wanted, what = "the blocks on the page") {
    let last;
    for (let tries = 0; tries < 40; tries += 1) {
      last = await this.lines();
      if (JSON.stringify(last) === JSON.stringify(wanted)) return;
      await this.page.waitForTimeout(50);
    }
    assert.deepEqual(last, wanted, what);
  }

  /** The caret as [block index, offset in its text], or null. */
  caret() {
    return this.page.evaluate((units) => {
      const selection = getSelection();
      if (!selection.rangeCount || !selection.isCollapsed) return null;
      const blocks = Array.from(document.querySelectorAll(units));
      const index = blocks.findIndex((block) => block.contains(selection.anchorNode));
      if (index < 0) return null;
      const range = document.createRange();
      const host = blocks[index].querySelector("h1,h2,h3,h4,h5,h6,p,.u-text,blockquote,code") ?? blocks[index];
      range.setStart(host, 0);
      range.setEnd(selection.anchorNode, selection.anchorOffset);
      return [index, range.toString().length];
    }, UNITS);
  }

  block(index) { return this.page.locator(UNITS).nth(index); }

  /** The screen point of a character edge in the `index`th block. */
  async point(index, offset) {
    return this.page.evaluate(([units, index, offset]) => {
      const block = document.querySelectorAll(units)[index];
      block.scrollIntoView({ block: "nearest" });
      const host = block.querySelector("h1,h2,h3,h4,h5,h6,p,.u-text,blockquote,code") ?? block;
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      let left = offset < 0 ? host.textContent.length : offset;
      let last = null;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        last = node;
        if (left <= node.length) break;
        left -= node.length;
      }
      if (!last) { const box = host.getBoundingClientRect(); return { x: box.left + 3, y: box.top + box.height / 2 }; }
      const range = document.createRange();
      range.setStart(last, Math.min(left, last.length));
      range.collapse(true);
      let box = range.getBoundingClientRect();
      if (!box.height) { range.selectNodeContents(last); box = range.getBoundingClientRect(); }
      return { x: box.left, y: box.top + box.height / 2 };
    }, [UNITS, index, offset]);
  }

  /** Clicks a place in the text; -1 is the end. */
  async click(index, offset = -1) {
    const at = await this.point(index, offset);
    if (this.phone) await this.page.touchscreen.tap(at.x, at.y);
    else await this.page.mouse.click(at.x, at.y);
    await this.page.waitForTimeout(30);
    // The browser may land one character off a glyph edge: put it exactly.
    for (let tries = 0; tries < 4; tries += 1) {
      const now = await this.caret();
      const want = offset < 0 ? (await this.look())[index].text.length : offset;
      if (!now || now[0] !== index || now[1] === want) break;
      await this.page.keyboard.press(now[1] < want ? "ArrowRight" : "ArrowLeft");
      await this.page.waitForTimeout(10);
    }
  }

  async drag(from, to) {
    const a = await this.point(...from);
    const b = await this.point(...to);
    await this.page.mouse.move(a.x, a.y);
    await this.page.mouse.down();
    await this.page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 6 });
    await this.page.mouse.move(b.x, b.y, { steps: 6 });
    await this.page.mouse.up();
    await this.page.waitForTimeout(40);
  }

  type(text, delay = 0) { return this.page.keyboard.type(text, { delay }); }
  async press(...keys) { for (const key of keys) await this.page.keyboard.press(key); }
  wait(ms) { return this.page.waitForTimeout(ms); }

  /** A real clipboard paste. */
  async paste(text, html) {
    await this.page.evaluate(async ([text, html]) => {
      const data = { "text/plain": new Blob([text], { type: "text/plain" }) };
      if (html) data["text/html"] = new Blob([html], { type: "text/html" });
      await navigator.clipboard.write([new ClipboardItem(data)]);
    }, [text, html]);
    await this.press("ControlOrMeta+v");
  }
  clipboard() { return this.page.evaluate(() => navigator.clipboard.readText()); }

  /** An IME composition through the browser's own input pipeline (Chromium). */
  async compose(steps, commit) {
    this.cdp ??= await this.page.context().newCDPSession(this.page);
    for (const text of steps) {
      await this.cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
      await this.wait(30);
    }
    await this.cdp.send("Input.insertText", { text: commit });
  }

  /** Runs `job` while recording every text a frame showed in the note. */
  async watching(job) {
    await this.page.evaluate(() => {
      const root = document.querySelector(".preview .ProseMirror");
      const seen = new Set();
      const read = () => {
        const copy = root.cloneNode(true);
        copy.querySelectorAll(".block-controls").forEach((node) => node.remove());
        for (const node of copy.children) seen.add(node.textContent);
        window.__watch.frame = requestAnimationFrame(read);
      };
      window.__watch = { seen, frame: requestAnimationFrame(read) };
    });
    await job();
    await this.wait(60);
    return this.page.evaluate(() => { cancelAnimationFrame(window.__watch.frame); return Array.from(window.__watch.seen); });
  }
}
