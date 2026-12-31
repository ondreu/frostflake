// Empty lines between blocks: made with Enter, with + in a block's menu and by
// moving the last block lower; kept in the note, shown when it is opened again,
// and never written for a note that is only read.
//
//   node scripts/web_empty_lines_probe.mjs [--dist apps/web/dist] [--shots DIR] [--only WORDS]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const option = (name) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
const dist = resolve(option("--dist") ?? process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const shots = option("--shots") && resolve(option("--shots"));
const only = option("--only");
if (shots) await mkdir(shots, { recursive: true });
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch(process.env.PKM_BROWSER_EXECUTABLE ? { executablePath: process.env.PKM_BROWSER_EXECUTABLE } : {});
const seed = {
  "Trip.md": "# Trip\n\nFirst line.\n\n![[Books.base]]\n\n![[Diary.md]]\n\nLast line.\n",
  "Wide.md": "# Wide\r\n\r\nOne.\r\n\r\n\r\n\r\nTwo.\r\n\r\n- a\r\n\r\n- b\r\n\r\n\r\nEnd.\r\n\r\n\r\n",
  "Books.base": "views:\n  - type: table\n    name: Books\n",
  "Diary.md": "# Diary\n\nA quiet day.\n",
};
const failures = [];
let passed = 0;
async function open(store) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  context.setDefaultTimeout(5000);
  await context.addInitScript((values) => { if (!localStorage.getItem("pkm-settings")) localStorage.setItem("pkm-settings", JSON.stringify(values)); }, { home: "quick" });
  const page = await context.newPage();
  page.on("pageerror", (error) => { failures.push(`page error: ${error.message}`); console.error(`FAIL page error: ${error.message}`); });
  await page.goto(`${origin}/?store=${store}`);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
  await page.evaluate(async (files) => { for (const [path, text] of Object.entries(files)) await window.pkmSpike.store.put(path, typeof text === "string" ? new TextEncoder().encode(text) : new Uint8Array(text)); }, seed);
  await page.reload();
  await page.locator('[data-explorer-note="Trip.md"]').waitFor({ timeout: 30000 });
  return page;
}
async function check(name, run, store = "opfs") {
  if (only && !name.includes(only)) return;
  let page;
  try { page = await open(store); await run(page); passed += 1; console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${String(error.message ?? error).split("\n").slice(0, 6).join(" | ")}`); if (shots) await page?.screenshot({ path: join(shots, `FAIL-${failures.length}.png`) }).catch(() => {}); }
  finally { await page?.context().close(); }
}
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), animations: "disabled" }); };
const openNote = async (page, path) => { await page.locator(`[data-explorer-note="${path}"]`).click(); await page.locator(".ProseMirror:visible").first().waitFor(); };
const text = (page, path) => page.evaluate(async (at) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(await window.pkmSpike.store.readBytes(at)), path);
const until = async (get, what) => { let last; for (let n = 0; n < 75; n++) { last = await get(); if (last === true) return; await new Promise((done) => setTimeout(done, 80)); } assert.fail(`${what}: ${JSON.stringify(last)}`); };
const holds = (page, path, wanted) => until(async () => { const now = await text(page, path); return now === wanted || now; }, `${path} should be ${JSON.stringify(wanted)}, is`);
/** The blocks as a reader sees them: their words, "" for an empty line. The place to type at the end is left out. */
const shown = (page) => page.evaluate(() => {
  const rows = [...document.querySelectorAll(".ProseMirror")].find((each) => each.offsetParent).children;
  const words = [...rows].map((row) => row.querySelector(".embed, [data-embed], .base-embed, table, iframe, .atom") || row.matches("[data-atom]") ? "*" : row.textContent.replace(/(Add tag)?(Properties · \d+)?$/, "").replace(/^•/, "").trim());
  while (words.length && !words[words.length - 1]) words.pop();
  return words;
});
const block = (page, words) => page.locator(".ProseMirror:visible > *", { hasText: words }).last();
async function blockCommand(page, words, name) {
  const row = block(page, words);
  await row.hover();
  await row.locator(".block-grip").first().click();
  await page.locator(".block-menu").getByRole("menuitem", { name, exact: true }).click();
}
const click = async (page, words) => { await block(page, words).locator("text=" + words).first().click(); await page.keyboard.press("End"); };

await Promise.all([
  check("an empty line made with Enter is there after the note is closed and opened", async (page) => {
    await openNote(page, "Trip.md");
    await click(page, "First line.");
    await page.keyboard.press("Enter");
    await holds(page, "Trip.md", seed["Trip.md"].replace("First line.\n", "First line.\n\n"));
    await openNote(page, "Diary.md");
    await openNote(page, "Trip.md");
    await until(async () => { const rows = await shown(page); return rows[1] === "First line." && rows[2] === "" && rows[3] !== "" || rows; }, "the empty line is shown again");
    await shot(page, "enter");
  }),
  check("+ in a block's menu makes an empty line between two embeds, and Undo takes it away", async (page) => {
    await openNote(page, "Trip.md");
    const embed = page.locator(".ProseMirror:visible > *").nth(2);
    await embed.hover();
    await embed.locator(".block-grip").first().click();
    await shot(page, "menu");
    await page.locator(".block-menu").getByRole("menuitem", { name: "Add an empty line below" }).click();
    await holds(page, "Trip.md", seed["Trip.md"].replace("base]]\n", "base]]\n\n"));
    await shot(page, "embeds");
    await page.keyboard.press("Control+z");
    await holds(page, "Trip.md", seed["Trip.md"]);
    await page.keyboard.press("Control+Shift+z");
    await holds(page, "Trip.md", seed["Trip.md"].replace("base]]\n", "base]]\n\n"));
    await page.reload();
    await openNote(page, "Trip.md");
    await until(async () => { const rows = await shown(page); return rows.length === 6 && rows[3] === "" || rows; }, "the line is back");
  }),
  check("the last block goes lower, by its menu and by the keyboard, and back up", async (page) => {
    await openNote(page, "Trip.md");
    // Drawing the base above moves the last line away from under the pointer, and its handle goes with the hover.
    await page.locator(".ProseMirror:visible").getByText("4 files").waitFor();
    await blockCommand(page, "Last line.", "Move down");
    await holds(page, "Trip.md", seed["Trip.md"].replace("\nLast", "\n\nLast"));
    await click(page, "Last line.");
    await page.keyboard.press("Alt+Shift+ArrowDown");
    await holds(page, "Trip.md", seed["Trip.md"].replace("\nLast", "\n\n\nLast"));
    await shot(page, "lower");
    await page.keyboard.press("Alt+Shift+ArrowUp");
    await page.keyboard.press("Alt+Shift+ArrowUp");
    await holds(page, "Trip.md", seed["Trip.md"]);
  }),
  check("the last block is dragged under its place", async (page) => {
    await openNote(page, "Trip.md");
    // Until the base above is drawn the last line has not got its place.
    await page.locator(".ProseMirror:visible").getByText("4 files").waitFor();
    const row = block(page, "Last line.");
    await row.hover();
    const grip = await row.locator(".block-grip").first().boundingBox(), box = await row.boundingBox();
    await page.mouse.move(grip.x + 5, grip.y + 8);
    await page.mouse.down();
    await page.mouse.move(grip.x + 8, box.y + box.height + 20, { steps: 6 });
    await page.mouse.move(grip.x + 8, box.y + box.height + 40, { steps: 4 });
    await shot(page, "drag");
    await page.mouse.up();
    await holds(page, "Trip.md", seed["Trip.md"].replace("\nLast", "\n\nLast"));
  }),
  check("a note with empty lines shows them, and reading it changes no byte", async (page) => {
    await openNote(page, "Wide.md");
    await until(async () => { const rows = await shown(page); return JSON.stringify(rows) === JSON.stringify(["Wide", "One.", "", "", "Two.", "a", "b", "", "End."]) || rows; }, "the lines of the note");
    await click(page, "One.");
    await page.waitForTimeout(1500);
    await openNote(page, "Diary.md");
    assert.equal(await text(page, "Wide.md"), seed["Wide.md"]);
  }),
  check("deleted empty lines go from the note, and typing keeps the others", async (page) => {
    await openNote(page, "Wide.md");
    await click(page, "Two.");
    await page.keyboard.press("Home");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("x");
    await holds(page, "Wide.md", seed["Wide.md"].replace("One.\r\n\r\n\r\n\r\nTwo.", "One.\r\n\r\n\r\nxTwo."));
  }),
  check("two empty lines and new text under them are written as they are seen", async (page) => {
    await openNote(page, "Diary.md");
    await click(page, "A quiet day.");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Later.");
    await holds(page, "Diary.md", "# Diary\n\nA quiet day.\n\n\n\nLater.\n");
  }),
  check("the place to type after a new block is not written, a line made with Enter there is", async (page) => {
    await openNote(page, "Trip.md");
    await click(page, "First line.");
    await page.keyboard.press("Enter");
    await page.keyboard.type("---");
    await page.keyboard.press("Enter");
    const made = (gap) => seed["Trip.md"].replace("First line.\n\n", `First line.\n\n---\n\n${gap}`);
    await holds(page, "Trip.md", made(""));
    await page.keyboard.press("Enter");
    await holds(page, "Trip.md", made("\n"));
    await page.keyboard.type("Typed.");
    await holds(page, "Trip.md", made("\nTyped.\n\n").replace("---\n\n\nTyped", "---\n\n\nTyped"));
  }),
  check("a paragraph that is only a comment is no empty line: moving past it keeps it", async (page) => {
    const source = "one\n\n%%c%%\n\ntwo\n";
    await page.evaluate((text) => window.pkmSpike.store.put("Diary.md", new TextEncoder().encode(text)), source);
    await openNote(page, "Diary.md");
    await click(page, "two");
    await page.keyboard.press("Alt+Shift+ArrowUp");
    await holds(page, "Diary.md", "one\n\ntwo\n\n%%c%%\n");
    await page.keyboard.press("Alt+Shift+ArrowUp");
    await holds(page, "Diary.md", "two\n\none\n\n%%c%%\n");
  }),
  check("a block moves past the place to type under a new divider, which is not written", async (page) => {
    await page.evaluate(() => window.pkmSpike.store.put("Diary.md", new TextEncoder().encode("one\n\ntwo\n\nthree\n")));
    await openNote(page, "Diary.md");
    await click(page, "one");
    await page.keyboard.press("Enter");
    await page.keyboard.type("---");
    await page.keyboard.press("Enter");
    await holds(page, "Diary.md", "one\n\n---\n\ntwo\n\nthree\n");
    await blockCommand(page, "two", "Move up");
    await holds(page, "Diary.md", "one\n\ntwo\n\n---\n\nthree\n");
  }),
  check("a line just emptied is passed as one, before and after it is saved", async (page) => {
    await page.evaluate(() => window.pkmSpike.store.put("Diary.md", new TextEncoder().encode("one\n\nx\n\ntwo\n\nthree\n")));
    await openNote(page, "Diary.md");
    await click(page, "x");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Alt+Shift+ArrowUp");
    await holds(page, "Diary.md", "one\n\ntwo\n\n\nthree\n");
  }),
  check("a change from elsewhere brings its own empty lines and writes nothing", async (page) => {
    await openNote(page, "Wide.md");
    await click(page, "End.");
    for (const next of ["# Wide\n\nOne.\n\nTwo.\n\nEnd.\n", "# Wide\n\nOne.\n\n\n\n\nTwo.\n\nMore.\n\n\nEnd.\n\nAfter.\n"]) {
      await page.evaluate(async (source) => {
        const { host } = window.pkmSpike;
        const now = await host.readNote("Wide.md");
        await host.editNote({ path: "Wide.md", revision: now.revision, patches: [{ startByte: 0, endByte: new TextEncoder().encode(now.source).length, replacement: source }] });
        window.dispatchEvent(new Event("focus"));
      }, next);
      await openNote(page, "Diary.md");
      await openNote(page, "Wide.md");
      const rows = next.trim().split("\n").slice(0).reduce((all, line, i, lines) => line ? [...all, line.replace("# ", "")] : lines[i - 1] === "" ? [...all, ""] : all, []);
      await until(async () => { const now = await shown(page); return JSON.stringify(now) === JSON.stringify(rows) || now; }, "the lines of the other version");
      await page.waitForTimeout(700);
      assert.equal(await text(page, "Wide.md"), next);
    }
  }),
]);
await browser.close();
server.close();
console.log(`${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
