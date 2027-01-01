#!/usr/bin/env node
// Editor polish (brief 2026-12-20): one browser probe for the user's eleven
// findings on the note editor, on the OPFS store, at 1440x900 and 412x915,
// in light and dark. Every edit is checked byte for byte against the stored
// note (BOM, CRLF and untouched bytes kept). Synthetic notes only.
//
//   node scripts/web_editor_polish_probe.mjs [--browser chromium]
//
// Run after the web build. PROBE_DIST overrides the dist path; screenshots
// go to test-results/editor-polish (PROBE_EVIDENCE overrides it).
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({ options: { browser: { type: "string", default: "chromium" } } });
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = process.env.PROBE_DIST ?? join(root, "apps/web/dist");
const evidence = process.env.PROBE_EVIDENCE ?? join(root, "test-results", "editor-polish");
await mkdir(evidence, { recursive: true });
const playwright = createRequire(join(root, "apps/web/package.json"))("playwright");
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;

// Synthetic notes. Tour.md is the main note; its BOM and CRLF must survive.
const TOUR = "\uFEFF---\r\ntags: [demo]\r\nstatus: draft\r\n---\r\n# Tour\r\n\r\n"
  + "A paragraph with plain words and code here.\r\n\r\n"
  + "> A quote line\r\n\r\n"
  + "- one\r\n- two\r\n- three\r\n\r\n"
  + "```js\r\nlet a = 1;\r\n```\r\n\r\n"
  + "```artifact html title=Card height=200\r\n<p>Hello</p>\r\n```\r\n\r\n"
  + "Another %%>%%anchored part%%A margin note%% here.\r\n\r\n"
  + "---\r\n\r\nEnd.\r\n";
let LONG = "# Long\n\n";
for (let i = 0; i < 160; i += 1) {
  LONG += `Paragraph ${i} with **bold**, \`code\` and a [[Link ${i}]] #tag${i % 7}.\n\n- item ${i}\n  - nested ${i}\n- [ ] task ${i}\n\n`;
  if (i % 10 === 0) LONG += "```js\nlet x = " + i + ";\n```\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n";
}
const FIELD = "\uFEFF# Field\r\n\r\n-   ### Café ###\r\n1) ## Water\r\n- [x] ## Wildlife\r\n\r\nFiles here.\r\n";
const SEED = { "Field.md": FIELD, "Tour.md": TOUR, "Long.md": LONG, "Views/Books.base": "views: []\n" };

const report = { browser: options.browser, runs: [], screenshots: [] };
const decode = (bytes) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
const read = (page, path) => page.evaluate(async (at) => Array.from((await window.pkmSpike.store.read(at)).bytes), path)
  .then((bytes) => decode(new Uint8Array(bytes)));
async function waitForText(page, path, wanted, what) {
  let last = "";
  for (let tries = 0; tries < 80; tries += 1) {
    last = await read(page, path);
    if (last === wanted) return;
    await page.waitForTimeout(100);
  }
  assert.equal(last, wanted, `${what}: the stored bytes`);
}
async function shot(page, name) {
  const path = join(evidence, `${name}.png`);
  await page.screenshot({ path });
  report.screenshots.push(path);
}

async function open(browser, { viewport, theme, phone }) {
  const context = await browser.newContext({ viewport, colorScheme: theme, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(String(error)));
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30_000 });
  await page.evaluate(async (files) => {
    await Promise.all(Object.entries(files).map(([path, text]) => window.pkmSpike.store.put(path, new TextEncoder().encode(text))));
  }, SEED);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30_000 });
  return { context, page };
}

async function openNote(page, path, phone) {
  if (phone) {
    // From an open note, go back to the list first.
    // While typing, the writing bar stands where the dock is.
    const typing = page.getByRole("button", { name: "Hide keyboard", exact: true });
    if (await typing.isVisible()) { await typing.click(); await typing.waitFor({ state: "hidden" }); }
    const back = page.locator(".phone-doc").getByRole("button", { name: "Back" });
    if (await back.count() && await back.first().isVisible()) await back.first().click();
    const explorer = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
    if (await explorer.count()) await explorer.click();
  }
  const files = page.locator('nav[aria-label="Files"]');
  await files.locator(`button[title="${path}"]`).click();
  await page.locator(`.note-header[data-path="${path}"]`).first().waitFor({ state: "attached" });
  await page.locator(".preview .ProseMirror .unit").first().waitFor();
}

async function setView(page, name, phone) {
  if (phone) {
    const more = page.locator('button.phone-icon[aria-label="More"]');
    await more.click();
    await page.getByRole("menu", { name: "More" }).getByRole("menuitemradio", { name, exact: true }).click();
  } else {
    await page.getByLabel("View options", { exact: true }).click();
    await page.getByRole("group", { name: "View" }).getByRole("button", { name, exact: true }).click();
  }
}

/** Puts the caret at the end of the given text inside a unit. */
async function caretAfter(page, unit, text) {
  await unit.evaluate((node, text) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
      const at = current.textContent.indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(current, at + text.length);
      range.collapse(true);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      node.closest(".ProseMirror").focus();
      return;
    }
    throw new Error(`Missing ${text}`);
  }, text);
}

async function selectWithin(page, unit, text) {
  await unit.evaluate((node, text) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
      const at = current.textContent.indexOf(text);
      if (at < 0) continue;
      node.closest(".ProseMirror").focus();
      const range = document.createRange();
      range.setStart(current, at);
      range.setEnd(current, at + text.length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return;
    }
    throw new Error(`Missing ${text}`);
  }, text);
  await page.waitForTimeout(50);
}

const unit = (page, kind, text) => page.locator(`.preview .ProseMirror > .unit[data-unit="${kind}"]`, { hasText: text }).first();

async function blockMenu(page, target) {
  await target.hover();
  const grip = target.getByRole("button", { name: "Block options" });
  await grip.click();
  const menu = page.getByRole("menu").last();
  await menu.waitFor();
  const items = (await menu.getByRole("menuitem").allTextContents()).map((text) => text.replace("›", "").trim());
  return { grip, menu, items };
}

async function run(browser, config) {
  const { name, phone } = config;
  const { context, page } = await open(browser, config);
  const result = { name, checks: [] };
  const done = (finding, detail = "") => result.checks.push(`${finding}${detail ? `: ${detail}` : ""}`);
  try {
    await openNote(page, "Tour.md", phone);
    let tour = TOUR;
    // 9 (first render). The artifact embed changes height once it loads; a
    // comment card below it must follow its anchor without any interaction.
    if (!phone) {
      // A narrow free margin uses the marker + sheet fallback instead of a
      // squeezed rail; a wide one keeps the card level with its anchor.
      await page.locator(".comment-rail [data-comment-card], .comment-marker").first().waitFor();
      await page.locator(".preview .embed-window").first().waitFor();
      if (await page.locator(".comment-rail [data-comment-card]").count()) {
        await page.waitForFunction(() => {
          const anchor = document.querySelector("[data-comment-at]")?.getBoundingClientRect();
          const card = document.querySelector(".comment-rail [data-comment-card]")?.getBoundingClientRect();
          return anchor && card && Math.abs(card.top - anchor.top) <= 24;
        }, null, { timeout: 3000 }).catch(async () => {
          const where = await page.evaluate(() => ({
            anchor: document.querySelector("[data-comment-at]")?.getBoundingClientRect().top,
            card: document.querySelector(".comment-rail [data-comment-card]")?.getBoundingClientRect().top,
          }));
          throw new Error(`the comment card must follow its anchor after the note settles: ${JSON.stringify(where)}`);
        });
      }
    }
    await shot(page, `${name}-note`);

    // 1, 2. A grip in the left gutter, never over the text; a compact menu
    // tailored per block; Edit source only where the block needs it.
    const paragraph = unit(page, "paragraph", "plain words");
    if (!phone) {
      // Hundreds of handles that only look absent made a long note slow in WebKit: they are hidden until needed, and Tab still reaches them.
      const ready = () => page.locator(".preview .block-tools").evaluateAll((all) => all.filter((each) => getComputedStyle(each).display !== "none").length);
      await page.mouse.move(2, 2);
      await page.waitForFunction(() => [...document.querySelectorAll(".preview .block-tools")].every((each) => getComputedStyle(each).display === "none"));
      await page.keyboard.press("Tab");
      assert.equal(await ready(), await page.locator(".preview .block-tools").count(), "with Tab every handle can be reached");
      await page.mouse.move(4, 4);
      await page.waitForFunction(() => [...document.querySelectorAll(".preview .block-tools")].filter((each) => getComputedStyle(each).display !== "none").length <= 1);
    }
    const { grip, items: paragraphItems } = await blockMenu(page, paragraph);
    const geometry = await paragraph.evaluate((node) => {
      const grip = node.querySelector('[aria-label="Block options"]').getBoundingClientRect();
      const text = node.querySelector("p").getBoundingClientRect();
      return { gripRight: grip.right, textLeft: text.left };
    });
    assert.ok(geometry.gripRight <= geometry.textLeft + 1, `the grip sits left of the text: ${JSON.stringify(geometry)}`);
    assert.equal(await grip.getAttribute("aria-haspopup"), "menu");
    assert.deepEqual(paragraphItems.slice(0, 3), ["Turn into", "Add an empty line below", "Duplicate"], `menu order: ${paragraphItems}`);
    assert.match(paragraphItems.at(-1), /^Delete/);
    const deleteFill = await page.getByRole("menu").last().getByRole("menuitem").last()
      .evaluate((node) => getComputedStyle(node).backgroundColor);
    assert.match(deleteFill, /rgba\(0, 0, 0, 0\)|transparent/, "Delete is quiet until hovered or focused");
    assert.ok(!paragraphItems.includes("Edit source"), "a paragraph has no Edit source");
    await shot(page, `${name}-block-menu`);
    await page.keyboard.press("Escape");
    for (const [kind, text] of [["quote", "A quote line"], ["list_item", "two"]]) {
      const { items } = await blockMenu(page, unit(page, kind, text));
      assert.ok(!items.includes("Edit source"), `${kind} has no Edit source: ${items}`);
      await page.keyboard.press("Escape");
    }
    const fence = page.locator('.preview .ProseMirror > .unit[data-unit="fence"]', { hasText: "let a = 1" }).first();
    const { items: fenceItems } = await blockMenu(page, fence);
    assert.ok(fenceItems.includes("Edit source"), `a code block offers Edit source: ${fenceItems}`);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator('.preview button[aria-label="Edit source"]').count(), 0, "no separate source button");
    // The grip is keyboard-reachable: focus it and open the menu with Enter.
    await page.keyboard.press("Tab"); // brings the handles back for the keyboard
    await page.waitForTimeout(150); // Tab may scroll to what it reached, and a scroll closes a menu
    await grip.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menu").last().waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem", null, { timeout: 2000 })
      .catch(() => { throw new Error("opening the block menu must move focus to its first item"); });
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), "Add an empty line below", "arrow keys move through the menu");
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "detached" });
    assert.ok(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") === "Block options"), "Escape returns focus to the grip");
    done("1-2 block handle and menu", `paragraph [${paragraphItems.join(", ")}]; code [${fenceItems.join(", ")}]`);

    // 8. An HTML embed is a clean window: no label, no height text.
    const embed = page.locator('.preview .unit[data-unit="fence"] .embed-window').first();
    await embed.waitFor();
    const embedText = await embed.evaluate((node) => node.closest(".unit").innerText);
    assert.ok(!/HTML embed/.test(embedText) && !/Height\s*=?\s*\d/.test(embedText), `embed chrome: ${JSON.stringify(embedText)}`);
    const { items: embedItems } = await blockMenu(page, embed.locator("xpath=ancestor::*[contains(@class,'unit')][1]"));
    assert.ok(embedItems.some((item) => /^Height/.test(item)) || embedItems.includes("Edit source"), `embed settings live in the menu: ${embedItems}`);
    await page.keyboard.press("Escape");
    await shot(page, `${name}-embed`);
    done("8 clean embed window", embedItems.join(", "));

    // 6. Typing at the end of a quote writes into the quote.
    const quote = unit(page, "quote", "A quote line");
    await caretAfter(page, quote, "A quote line");
    await page.keyboard.type(" typed");
    tour = tour.replace("> A quote line\r\n", "> A quote line typed\r\n");
    await waitForText(page, "Tour.md", tour, "typing in a quote");
    done("6 typing in a quote");

    // 5. Code is never bold (user, December 23): bold over it alone writes nothing; clearing removes the code.
    const plain = unit(page, "paragraph", "plain words");
    await selectWithin(page, plain, "code");
    await page.keyboard.press("ControlOrMeta+e");
    tour = tour.replace("and code here", "and `code` here");
    await waitForText(page, "Tour.md", tour, "inline code");
    await selectWithin(page, plain, "code");
    await page.keyboard.press("ControlOrMeta+b");
    await page.waitForTimeout(600);
    await waitForText(page, "Tour.md", tour, "no bold on inline code");
    await selectWithin(page, plain, "code");
    await page.keyboard.press("ControlOrMeta+\\");
    tour = tour.replace("and `code` here", "and code here");
    await waitForText(page, "Tour.md", tour, "clear formatting");
    done("5 inline code marks");

    // 4. Tab and Shift+Tab indent a list item; focus stays in the editor.
    const two = unit(page, "list_item", "two");
    await caretAfter(page, two, "two");
    await page.keyboard.press("Tab");
    tour = tour.replace("- two\r\n", "  - two\r\n");
    await waitForText(page, "Tour.md", tour, "Tab indents");
    assert.ok(await page.evaluate(() => !!document.activeElement?.closest(".ProseMirror")), "focus stays in the editor");
    await page.keyboard.press("Shift+Tab");
    tour = tour.replace("  - two\r\n", "- two\r\n");
    await waitForText(page, "Tour.md", tour, "Shift+Tab outdents");
    done("4 Tab indent and outdent");

    // 7. The slash menu offers Base and lists the existing .base files.
    const end = unit(page, "paragraph", "End.");
    await caretAfter(page, end, "End.");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/base");
    await page.locator(".slash-menu").waitFor();
    assert.ok((await page.locator(".slash-menu").innerText()).includes("Base"), "the slash menu lists Base");
    await page.keyboard.press("Enter");
    await page.locator('.slash-menu[data-slash-kind="bases"]').waitFor();
    const bases = await page.locator(".slash-menu .slash-item").allTextContents();
    assert.ok(bases.some((text) => text.includes("Books")), `existing bases: ${bases}`);
    await shot(page, `${name}-slash-base`);
    await page.keyboard.press("Escape");
    await page.locator(".slash-menu").waitFor({ state: "detached" });
    // Take the typed "/base" and the new paragraph back out: the note
    // returns to its exact bytes.
    for (let i = 0; i < 6; i += 1) await page.keyboard.press("Backspace");
    await waitForText(page, "Tour.md", tour, "removing the slash text");
    done("7 slash Base", bases.join(", "));

    // 9. Comments float beside their anchors (desktop), from a margin marker (phone).
    if (phone) {
      const marker = page.locator(".comment-marker").first();
      await marker.waitFor();
      await marker.click();
      await page.locator(".comment-sheet").waitFor();
      await shot(page, `${name}-comment-sheet`);
      await page.keyboard.press("Escape");
      done("9 comment margin marker and sheet");
    } else {
      const card = page.locator(".comment-rail [data-comment-card]").first();
      if (await card.count()) {
        await page.waitForTimeout(300);
        const offset = await page.evaluate(() => {
          const anchor = document.querySelector("[data-comment-at]").getBoundingClientRect();
          const card = document.querySelector(".comment-rail [data-comment-card]").getBoundingClientRect();
          return { delta: Math.abs(card.top - anchor.top), cardLeft: card.left, anchorRight: anchor.right };
        });
        assert.ok(offset.delta <= 24, `the card is level with its anchor: ${JSON.stringify(offset)}`);
        assert.ok(offset.cardLeft >= offset.anchorRight, "the card sits beside the text, not over it");
        assert.equal(await page.locator(".context-panel .comments, aside .comments-panel").count(), 0, "not in the right panel");
        await shot(page, `${name}-comments`);
        done("9 floating comments", `card ${offset.delta.toFixed(1)} px from its anchor`);
      } else {
        const marker = page.locator(".comment-marker").first();
        await marker.waitFor();
        await marker.click();
        await page.locator(".comment-sheet").waitFor();
        await page.keyboard.press("Escape");
        await shot(page, `${name}-comments-${name.includes("desktop") ? "narrow-margin" : "marker"}`);
        done("9 comment margin marker and sheet in a narrow margin");
      }
    }

    // 10. Properties: collapsed under the title by default, Obsidian-like open.
    if (!phone) {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      const settings = page.getByRole("region", { name: "Settings" });
      await settings.getByRole("button", { name: "Editor", exact: true }).click();
      await settings.getByRole("group", { name: "Properties placement" }).getByRole("button", { name: "Below title" }).click();
      await settings.getByRole("button", { name: "Close settings" }).click();
    }
    // On the phone one chip under the title opens them in a bottom sheet.
    const fold = phone ? page.getByRole("dialog", { name: "Properties", exact: true }) : page.locator(".props-fold").first();
    const opener = phone ? page.locator("[data-phone-properties]") : fold.locator("summary");
    await opener.waitFor();
    if (phone) assert.equal(await fold.count(), 0, "closed by default");
    else assert.equal(await fold.evaluate((node) => node.open), false, "collapsed by default");
    assert.match(await opener.innerText(), /Properties\s*·\s*2/);
    if (!phone) {
      const order = await page.evaluate(() => {
        const title = document.querySelector('.preview .unit[data-unit="heading"]').getBoundingClientRect();
        const fold = document.querySelector(".preview .props-fold").getBoundingClientRect();
        return { title: title.top, fold: fold.top };
      });
      assert.ok(order.fold > order.title, `the title sits above the properties: ${JSON.stringify(order)}`);
    }
    await opener.click();
    await fold.locator(".prop-type").first().waitFor();
    assert.ok(await fold.locator(".prop-key").count() >= 2, "one row per key");
    await shot(page, `${name}-properties`);
    if (phone) { await page.goBack(); await fold.waitFor({ state: "detached" }); }
    else await opener.click();
    assert.equal(await read(page, "Tour.md"), tour, "opening the properties writes nothing");
    done("10 properties fold");

    // 3. Source view: the editor's font and column, editable, byte-exact.
    // Looked at in the first task after the view stands there: its colours come with it, not a moment later.
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector(".source-layer")) return;
        observer.disconnect();
        setTimeout(() => { window.firstColours = document.querySelectorAll(".source-layer [class^='sx-']").length; });
      });
      observer.observe(document, { subtree: true, childList: true });
    });
    await setView(page, "Source", phone);
    const field = page.locator("textarea.source-input[data-state]");
    await field.waitFor();
    const look = await page.evaluate(() => {
      const field = getComputedStyle(document.querySelector("textarea.source-input"));
      const layer = getComputedStyle(document.querySelector(".source-layer"));
      return { font: field.fontFamily, border: field.borderTopWidth, readOnly: document.querySelector("textarea.source-input").readOnly,
        weights: [field.fontWeight, layer.fontWeight], sizes: [field.fontSize, layer.fontSize] };
    });
    assert.equal(look.readOnly, false, "Source is directly editable");
    assert.equal(look.weights[0], look.weights[1], `the coloured layer and the field share one weight (caret alignment): ${look.weights}`);
    assert.equal(look.sizes[0], look.sizes[1]);
    assert.equal(look.border, "0px", "no boxed field");
    assert.ok(await page.locator(".source-layer .sx-heading, .source-layer [class^='sx-']").count() > 0, "Markdown syntax colouring");
    assert.ok(await page.evaluate(() => window.firstColours) > 0, "the source is never shown without its colours");
    // The BOM is kept but never shown: Backspace at the very start changes nothing.
    assert.ok(!(await field.inputValue()).startsWith("\uFEFF"), "the field does not show the BOM");
    await field.evaluate((node) => { node.focus(); node.setSelectionRange(0, 0); });
    await page.keyboard.press("Backspace");
    await field.evaluate((node) => node.blur());
    await page.waitForTimeout(300);
    assert.equal(await read(page, "Tour.md"), tour, "Backspace at the start keeps the BOM");
    await field.evaluate((node) => {
      const at = node.value.indexOf("End.") + 4;
      node.focus();
      node.setSelectionRange(at, at);
    });
    await page.keyboard.type(" Source");
    await field.evaluate((node) => node.blur());
    tour = tour.replace("End.", "End. Source");
    await waitForText(page, "Tour.md", tour, "typing in Source");
    assert.ok(tour.startsWith("\uFEFF") && !/[^\r]\n/.test(tour), "BOM and CRLF kept");
    await shot(page, `${name}-source`);
    await setView(page, "Preview", phone);
    done("3 editable Source view", look.font.split(",")[0]);

    await openNote(page, "Field.md", phone);
    const headings = page.locator(".preview .ProseMirror .u-item .u-heading");
    await headings.first().waitFor();
    assert.deepEqual(await headings.allTextContents(), ["Café", "Water", "Wildlife"]);
    await caretAfter(page, headings.first(), "Café");
    await page.keyboard.type(" map");
    const fieldNote = FIELD.replace("Café", "Café map");
    await waitForText(page, "Field.md", fieldNote, "closing marks and list spacing");
    await caretAfter(page, unit(page, "paragraph", "Files here."), "Files here.");
    await page.keyboard.type(" /upload");
    const upload = page.locator('[data-slash-id="upload"]');
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), phone ? upload.tap() : upload.click()]);
    assert.ok(chooser.isMultiple());
    await chooser.setFiles(["one", "two"].map((text) => ({ name: "Field.txt", mimeType: "text/plain", buffer: Buffer.from(text) })));
    const linked = fieldNote.replace("Files here.", "Files here. [[Attachments/Field.txt]] [[Attachments/Field 1.txt]]");
    await waitForText(page, "Field.md", linked, "slash upload at the caret");
    await shot(page, `${name}-list-headings`);
    done("List headings and slash uploads");

    // 11. Smoothness: scrolling a long note while the caret is in it moves
    // no caret and commits nothing; the frame times are recorded.
    await openNote(page, "Long.md", phone);
    await page.locator(".preview .ProseMirror > .unit[data-unit=paragraph]").first().click();
    const scroll = await page.evaluate(async () => {
      // The click itself puts the caret there with the next picture.
      for (let wait = 0; wait < 3; wait += 1) await new Promise(requestAnimationFrame);
      let element = document.querySelector(".preview");
      while (element && !(element.scrollHeight > element.clientHeight + 10 && /(auto|scroll)/.test(getComputedStyle(element).overflowY))) element = element.parentElement;
      const scroller = element ?? document.scrollingElement;
      const caret = document.querySelector(".smooth-caret");
      let caretMoves = 0;
      const observer = new MutationObserver((records) => { caretMoves += records.length; });
      if (caret) observer.observe(caret, { attributes: true });
      const frames = [];
      let last = performance.now();
      await new Promise((resolve) => {
        const step = (now) => {
          frames.push(now - last);
          last = now;
          scroller.scrollTop += 24;
          if (frames.length > 240 || scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      observer.disconnect();
      frames.shift();
      const sorted = [...frames].sort((a, b) => a - b);
      const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
      return { frames: frames.length, p50: pick(0.5), p95: pick(0.95), caretMoves, caret: !!caret };
    });
    assert.equal(scroll.caretMoves, 0, `scrolling must not re-place the caret every frame: ${JSON.stringify(scroll)}`);
    assert.ok(scroll.p95 < 100, `scroll frame p95 under 100 ms: ${JSON.stringify(scroll)}`);
    result.scroll = scroll;
    done("11 scroll", `p50 ${scroll.p50.toFixed(1)} ms, p95 ${scroll.p95.toFixed(1)} ms over ${scroll.frames} frames`);

    assert.deepEqual(page.errors, []);
    result.passed = true;
  } catch (error) {
    await shot(page, `${name}-failure`).catch(() => undefined);
    throw error;
  } finally {
    report.runs.push(result);
    await context.close();
  }
}

const browser = await browserType.launch();
try {
  const only = process.env.PROBE_ONLY;
  for (const theme of ["light", "dark"]) {
    if (only && !only.endsWith(theme)) continue;
    if (!only || only.startsWith("desktop")) await run(browser, { name: `desktop-${theme}`, viewport: { width: 1440, height: 900 }, theme, phone: false });
    if (!only || only.startsWith("phone")) await run(browser, { name: `phone-${theme}`, viewport: { width: 412, height: 915 }, theme, phone: true });
  }
  // prefers-reduced-motion: the caret and the comment cards do not animate.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30_000 });
  const motion = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.className = "smooth-caret";
    document.body.append(probe);
    const style = getComputedStyle(probe);
    const result = { animation: style.animationName, transition: style.transitionDuration };
    probe.remove();
    return result;
  });
  assert.equal(motion.animation, "none", `reduced motion: ${JSON.stringify(motion)}`);
  report.reducedMotion = motion;
  await context.close();
} finally {
  await browser.close();
  server.close();
}
console.log(JSON.stringify(report, null, 2));
console.log("Editor polish probe passed.");
