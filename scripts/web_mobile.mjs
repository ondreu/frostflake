#!/usr/bin/env node
// Phone layout in Chromium: bottom dock and Home's tiles, one-view navigation,
// the note's bottom bar and sheets, system back, the three-state toolbar, byte-safe edit,
// search panel and history back. Screenshots go to test-results, not
// the repository.
//
//   npm --prefix apps/web run build
//   node scripts/web_mobile.mjs [--browser chromium]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { homeMenu, openCreate, openPhoneSettings, openScreen } from "./web_phone.mjs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({ options: { browser: { type: "string", default: "chromium" } } });
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const fixture = JSON.parse(await readFile(join(root, "scripts/fixtures/web_fixture.json"), "utf8")).files;
const outDir = join(root, "test-results", "web-mobile");
const notePath = "Daily/2026-12-05.md";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function serve() {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
  const server = createServer(async (request, response) => {
    const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
    if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
    createReadStream(path).pipe(response);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

async function openPhone(browser, url, width = 412, height = 915, dark = false) {
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: 1, isMobile: true, hasTouch: true,
    colorScheme: dark ? "dark" : "light",
  });
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error));
  page.on("dialog", (dialog) => { page.errors.push(new Error(`Unexpected dialog: ${dialog.message()}`)); void dialog.dismiss(); });
  await page.goto(`${url}?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike);
  await page.locator(".phone-shell").waitFor();
  return { context, page };
}

async function bytes(page, path) {
  return Buffer.from(await page.evaluate(async (path) => Array.from((await window.pkmSpike.store.read(path)).bytes), path));
}

async function waitForBytes(page, path, wanted) {
  const expected = Buffer.from(wanted);
  const deadline = Date.now() + 10_000;
  for (;;) {
    const actual = await bytes(page, path);
    if (actual.equals(expected)) return actual;
    if (Date.now() >= deadline) throw new Error(`${path} has ${JSON.stringify(actual.toString("utf8"))}, wanted ${JSON.stringify(expected.toString("utf8"))}`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

async function importFixture(page) {
  await page.evaluate(async (files) => {
    for (const [path, text] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
  }, fixture);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
}

function dockExplorer(page) {
  return page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
}

async function openNote(page) {
  const explorer = dockExplorer(page);
  if (await explorer.count()) await explorer.click();
  const files = page.locator('nav[aria-label="Files"]');
  await files.waitFor();
  const parts = notePath.split("/");
  for (let depth = 1; depth < parts.length; depth += 1) {
    const folder = files.locator(`button[title="${parts.slice(0, depth).join("/")}"]`);
    if ((await folder.getAttribute("aria-expanded")) !== "true") await folder.click();
  }
  await files.locator(`button[title="${notePath}"]`).click();
  await page.locator(`.phone-doc .note-header[data-path="${notePath}"]`).waitFor({ state: "attached" });
}

/** Chooses an entry of the note screen's more menu (the bottom bar's three dots). */
async function chooseMenu(page, role, name) {
  const more = page.locator('button.phone-icon[aria-label="More"]');
  await more.click();
  await page.getByRole("menu", { name: "More" }).getByRole(role, { name, exact: true }).click();
}

// The Source field is directly editable (user decision, December 20, 2026):
// select the text and type over it; the field saves on blur.
async function selectText(page, text, replacement) {
  const markdown = page.getByRole("textbox", { name: "Markdown", exact: true });
  await markdown.evaluate((field, text) => {
    const start = field.value.indexOf(text);
    if (start < 0) throw new Error(`Missing ${text}`);
    field.focus();
    field.setSelectionRange(start, start + text.length);
  }, text);
  await page.keyboard.insertText(replacement);
}

async function save(page) {
  await page.getByRole("textbox", { name: "Markdown", exact: true }).evaluate((field) => field.blur());
  await page.waitForFunction(() => document.querySelector("textarea.source-input")?.dataset.state === "clean"
    && document.querySelector("p.status")?.textContent === "Saved.", null, { timeout: 10_000 });
}

const { server, url } = await serve();
const browser = await browserType.launch();
const workspace = await mkdtemp(join(tmpdir(), "pkm-web-mobile-"));
try {
  await mkdir(outDir, { recursive: true });
  const { context, page } = await openPhone(browser, url);
  await importFixture(page);
  await dockExplorer(page).click();
  assert.equal(await page.locator(".phone-list").count(), 1, "the explorer dock opens the note list");
  assert.ok(await page.locator(".phone-list nav[aria-label='File explorer']").count() || await page.locator(".phone-list nav[aria-label='Files']").count(), "the note list is visible");

  // The dock: Home, Explorer, the add button, Tasks and Daily; the other screens are tiles on Home.
  const dock = page.getByRole("navigation", { name: "Main" });
  // Inbox and Tasks gain their counts once the notes load, so the labels are
  // compared without them.
  const dockLabels = async () => (await dock.getByRole("button").allTextContents()).map((text) => text.replace(/\d+$/, ""));
  assert.deepEqual(await dockLabels(), ["Home", "Explorer", "", "Tasks", "Daily"]);
  const addBox = await dock.getByRole("button", { name: "Add", exact: true }).boundingBox();
  assert.ok(Math.abs(addBox.x + addBox.width / 2 - 206) <= 2 && addBox.width >= 48, `the add button is in the middle: ${JSON.stringify(addBox)}`);
  const badge = async (name) => Number(await dock.getByRole("button", { name: new RegExp(`^${name}`) }).locator("em.badge").textContent({ timeout: 10_000 }));
  await openScreen(page, "Home");
  const tiles = page.locator(".phone-tiles");
  assert.deepEqual((await tiles.getByRole("button").allTextContents()).map((text) => text.replace(/\d+$/, "")), ["Inbox", "Flake"], "no AI tile before a model is set up (web_ai_workspace_probe.mjs covers it with one)");
  const inboxCount = Number(await tiles.getByRole("button", { name: /^Inbox/ }).locator("em.badge").textContent({ timeout: 10_000 }));
  assert.ok(inboxCount > 0, `the Inbox badge counts the unprocessed captures: ${inboxCount}`);
  assert.ok(await badge("Tasks") > 0, "the Tasks badge counts open tasks");
  assert.equal(await dock.getByRole("button", { name: /^Daily/ }).locator("em.badge").count(), 0, "Daily has no badge");
  assert.equal(await page.locator(".phone-list .inbox-open, .phone-list .daily-open, .phone-list .tasks-open").evaluateAll(
    (rows) => rows.filter((row) => getComputedStyle(row).display !== "none").length), 0, "the explorer leaves Inbox, Tasks and Daily to the dock and Home");

  // Inbox: the captures the badge counts, as the desktop view lists them.
  await openScreen(page, "Inbox");
  assert.equal(await dock.getByRole("button", { name: "Home", exact: true }).getAttribute("aria-current"), "page", "a tile's screen belongs to Home");
  await page.locator(".phone-tab .inbox-view").waitFor();
  await page.locator(".phone-tab .inbox-row").first().waitFor();
  assert.equal(await page.locator(".phone-tab .inbox-row").count(), inboxCount);

  // Daily: today's note, created on the first visit, in one file.
  const today = await page.evaluate(() => {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  });
  const todayPath = `Daily/${today}.md`;
  await dock.getByRole("button", { name: /^Daily/ }).click();
  assert.equal(await dock.getByRole("button", { name: /^Daily/ }).getAttribute("aria-current"), "page");
  const day = page.locator(`.phone-tab .daily-editor[data-date="${today}"]`);
  await day.waitFor();
  assert.equal(await day.getAttribute("data-path"), todayPath);
  const dated = `---\ndate: ${today}\n---\n`;
  assert.equal((await bytes(page, todayPath)).toString("utf8"), dated, "today's note is in the store, with its date alone");
  assert.equal(await page.evaluate(async (today) => (await window.pkmSpike.store.list()).filter((path) => path.includes(today)).length, today), 1);
  assert.equal(await page.getByRole("group", { name: "Dates" }).count(), 1, "the header has a scrollable date strip");
  await page.screenshot({ path: join(outDir, "phone-daily.png") });
  // Typing saves, and the phone shows the status in the view.
  // The tab does not bring up the keyboard over the dock; a tap starts writing.
  assert.equal(await page.evaluate(() => document.activeElement?.closest(".ProseMirror") ?? null), null);
  await day.locator(".ProseMirror").click();
  await page.waitForFunction(() =>
    document.activeElement?.closest(".ProseMirror") !== null);
  await page.locator(".phone-tools").waitFor();
  assert.equal(await dock.isVisible(), false, "the toolbar takes the dock's place while writing");
  await page.keyboard.type("Phone note");
  await page.keyboard.press("Escape");
  await waitForBytes(page, todayPath, Buffer.from(`${dated}Phone note\n`));
  await page.locator(".daily-status").getByText("Saved.").waitFor();
  // Hearth is a choice of the phone's home page, one step back closes each sheet.
  await homeMenu(page, "Home page");
  await page.getByRole("menuitemradio", { name: "Hearth", exact: true }).click();
  await page.locator(".phone-tab .hearth").waitFor();
  assert.equal(await page.locator(".phone-tiles").count(), 1, "Hearth carries the tiles too");
  await homeMenu(page, "Home page");
  await page.getByRole("menuitemradio", { name: "Quick access", exact: true }).click();
  await page.locator(".phone-quick").waitFor();
  await dockExplorer(page).click();
  await page.locator(".phone-list").waitFor();

  // List -> note -> list through the back button and history.
  await openNote(page);
  assert.equal(await page.locator(".phone-doc .note-header").count(), 1);
  assert.equal(await page.getByRole("navigation", { name: "Main" }).count(), 0, "the note screen has no dock");
  await page.getByRole("button", { name: "Back" }).click();
  await page.locator(".phone-list").waitFor();
  await page.screenshot({ path: join(outDir, "phone-list-light.png") });

  // A browser/Android history back reaches the same place as the top-bar button.
  await openNote(page);
  await page.goBack();
  await page.locator(".phone-list").waitFor();

  // Back right after a note that was open already is chosen again: the list stays, also on a slow phone.
  const slow = await page.context().newCDPSession(page);
  await slow.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  for (let round = 0; round < 3; round += 1) {
    await openNote(page);
    await page.goBack();
    await page.waitForTimeout(900);
    assert.equal(await page.locator(".phone-list").count(), 1, "Back leaves the note for good");
  }
  await slow.send("Emulation.setCPUThrottlingRate", { rate: 1 });

  // Back closes a sheet and stays on the screen; from a tab it goes the way it came, then Home.
  await openNote(page);
  await page.locator('button.phone-icon[aria-label="More"]').click();
  await page.getByRole("menu", { name: "More" }).waitFor();
  await page.goBack();
  await page.getByRole("menu", { name: "More" }).waitFor({ state: "detached" });
  assert.equal(await page.locator(".phone-doc").count(), 1, "back closed only the sheet");
  await page.goBack();
  await page.locator(".phone-list").waitFor();
  await dock.getByRole("button", { name: /^Tasks/ }).click();
  await page.goBack();
  await page.locator(".phone-list").waitFor();
  await page.goBack();
  await page.locator(".phone-quick").waitFor();

  // Quick capture keeps unsent text over a close and a reload, then saves it to the Inbox.
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const thought = page.getByRole("textbox", { name: "Capture", exact: true });
  await thought.fill("Buy milk\nand bread");
  await page.goBack();
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  assert.equal(await thought.inputValue(), "Buy milk\nand bread", "the unsent capture is still there");
  await page.getByRole("button", { name: "Save to Inbox" }).click();
  await thought.waitFor({ state: "detached" });
  const captured = [];
  for (const path of await page.evaluate(() => window.pkmSpike.store.list())) {
    // Named by its time; its words are in it.
    if (/^Inbox\/\d{12}( \d+)?\.md$/.test(path) && (await bytes(page, path)).includes("title: Buy milk")) captured.push(path);
  }
  assert.equal(captured.length, 1, `one capture was saved: ${captured}`);
  assert.match((await bytes(page, captured[0])).toString("utf8"), /and bread/);
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("pkm-capture-draft")).length), 0, "the draft is gone once saved");

  // Settings is in Home's menu and fits the phone.
  await openPhoneSettings(page);
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.waitFor();
  const appearance = settings.getByRole("button", { name: "Appearance" });
  const tabHeight = await appearance.evaluate((button) => button.getBoundingClientRect().height);
  assert.ok(tabHeight >= 44, `settings tab is ${tabHeight}px tall`);
  await appearance.click();
  await settings.getByRole("group", { name: "Theme" }).waitFor();
  await settings.getByRole("button", { name: "Back to settings sections" }).click();
  await appearance.waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent.trim() === "Appearance");
  await settings.getByRole("button", { name: "Close settings" }).click();
  await settings.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "More");

  // List -> note -> search panel -> back to the note.
  await openNote(page);
  assert.equal(await page.locator(".ProseMirror:focus").count(), 0, "opening a note to read does not bring up the keyboard");
  // Without an AI model the bar's second place is Search; it is in More either way.
  assert.equal(await page.locator(".phone-bar").getByRole("button", { name: "Search", exact: true }).count(), 1);
  await chooseMenu(page, "menuitem", "Search");
  await page.locator(".mobile-search").waitFor();
  await page.getByLabel("Search notes").fill("cafe");
  const accentHit = page.locator(".mobile-search-hit").first();
  await accentHit.waitFor();
  assert.match(await accentHit.textContent(), /café/i);
  const fieldBox = await page.locator(".phone-find-field").boundingBox();
  await page.waitForFunction(() => {
    const hits = [...document.querySelectorAll(".mobile-search-hit")].map((hit) => hit.getBoundingClientRect().top);
    return hits.length > 1 && hits[0] === Math.max(...hits);
  });
  const best = await accentHit.boundingBox();
  assert.ok(best.y + best.height <= fieldBox.y + 1 && best.y + best.height > fieldBox.y - 40, "the best result sits right above the field");
  await page.getByLabel("Search notes").fill("Zoë");
  const bodyHit = page.locator(".mobile-search-hit").filter({ has: page.locator("mark", { hasText: "Zoë" }) }).first();
  await bodyHit.waitFor();
  assert.match(await bodyHit.textContent(), /2026-12-05/);
  await page.getByRole("button", { name: "Back" }).click();
  await page.locator(`.phone-doc .note-header[data-path="${notePath}"]`).waitFor({ state: "attached" });

  // Source mode: the toolbar appears with focus and does not overlap the field.
  await chooseMenu(page, "menuitemradio", "Source");
  // The editable field (not the placeholder shown while its chunk loads).
  await page.locator("textarea.source-input[data-state]").waitFor();
  await page.getByRole("textbox", { name: "Markdown", exact: true }).focus();
  const toolbar = page.locator("[data-markdown-toolbar]");
  await toolbar.waitFor();
  const metrics = await page.evaluate(() => {
    const field = document.querySelector('textarea');
    const bar = document.querySelector("[data-markdown-toolbar]");
    return { field: field.getBoundingClientRect().toJSON(), bar: bar.getBoundingClientRect().toJSON() };
  });
  assert.ok(metrics.bar.top >= metrics.field.bottom - 1, `toolbar overlaps the textarea: ${JSON.stringify(metrics)}`);

  // The toolbar's three states: the handle opens one step and closes from
  // full; a swipe up or down moves one step; a short drag changes nothing.
  assert.equal(await toolbar.getAttribute("data-state"), "compact");
  const handle = toolbar.getByRole("button", { name: /Show (more|all|fewer) tools/ });
  assert.equal(await handle.getAttribute("aria-expanded"), "false");
  const rowCount = () => toolbar.locator(".tool-row").count();
  const toolCount = () => toolbar.locator(".tool-row button").count();
  assert.equal(await rowCount(), 1);
  const compactTools = await toolCount();
  await handle.click();
  assert.equal(await toolbar.getAttribute("data-state"), "half");
  assert.equal(await handle.getAttribute("aria-expanded"), "true");
  assert.equal(await rowCount(), 2);
  assert.ok(await toolCount() > compactTools, "half shows more tools");
  await handle.click();
  assert.equal(await toolbar.getAttribute("data-state"), "full");
  assert.equal(await rowCount(), 1, "full is one grid");
  assert.equal(await toolCount(), 14, "full shows every tool");
  await handle.click();
  assert.equal(await toolbar.getAttribute("data-state"), "compact");
  const swipe = async (dy) => {
    // The toolbar slides between its states; a finger meets it where it has come to rest.
    await toolbar.evaluate((node) => Promise.allSettled(node.getAnimations().map((animation) => animation.finished)));
    const box = await toolbar.boundingBox();
    const x = box.x + 40;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + dy / 2, { steps: 4 });
    await page.mouse.move(x, y + dy, { steps: 4 });
    await page.mouse.up();
  };
  await swipe(-12);
  assert.equal(await toolbar.getAttribute("data-state"), "compact", "a short drag changes nothing");
  await swipe(-60);
  assert.equal(await toolbar.getAttribute("data-state"), "half");
  await swipe(-60);
  assert.equal(await toolbar.getAttribute("data-state"), "full");
  await swipe(60);
  assert.equal(await toolbar.getAttribute("data-state"), "half");
  await swipe(60);
  assert.equal(await toolbar.getAttribute("data-state"), "compact");

  // Edit and save; every byte outside the replaced range stays identical, but for
  // the day the first edit of a daily note writes into it.
  const before = await bytes(page, notePath);
  await selectText(page, "Thursday", "Thursday note");
  await save(page);
  const expected = Buffer.from(before);
  const needle = Buffer.from("Thursday");
  const at = expected.indexOf(needle);
  assert.ok(at >= 0, "the note contains the edited text");
  const dayLine = Buffer.from(`date: ${notePath.match(/\d{4}-\d{2}-\d{2}/)[0]}\r\n`), close = expected.indexOf("\r\n---\r\n") + 2;
  const wanted = Buffer.concat([expected.subarray(0, close), dayLine, expected.subarray(close, at), Buffer.from("Thursday note"), expected.subarray(at + needle.length)]);
  const after = await waitForBytes(page, notePath, wanted);
  assert.equal(after.length, expected.length + 5 + dayLine.length);
  assert.equal(sha256(after), sha256(wanted));
  assert.equal(await page.locator(".phone-doc .note-header").count(), 1, "the note stays open after saving");

  // Screenshots at deviceScaleFactor 1.
  await page.emulateMedia({ colorScheme: "light" });
  await page.screenshot({ path: join(outDir, "phone-light.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.screenshot({ path: join(outDir, "phone-dark.png") });
  await context.close();

  // New objects on the phone: the dock's add button (the sidebar's own
  // button stays hidden), the explorer's Files / Tags / Databases switch, and a
  // sheet that creates a Person from the fixture's synthetic type.
  const objects = await openPhone(browser, url);
  await importFixture(objects.page);
  const home = objects.page;
  await dockExplorer(home).click();
  await home.locator('nav[aria-label="Files"]').waitFor();
  assert.equal(await home.locator(".phone-list .new-object-row:visible").count(), 0,
    "the add button is in the dock, not in the list");
  const switcher = home.getByRole("group", { name: "Explorer mode" });
  assert.deepEqual(await switcher.getByRole("button").allTextContents(), ["Files", "Tags", "Databases"]);
  await switcher.getByRole("button", { name: "Tags", exact: true }).tap();
  const phoneTags = home.getByRole("navigation", { name: "Tags", exact: true });
  await phoneTags.locator('[data-tag="journal"]').waitFor();
  assert.equal(await phoneTags.locator('[data-tag="task"]').count(), 0, "the vault's task mark is not a tag to look at");
  assert.equal(await switcher.getByRole("button", { name: "Tags", exact: true }).getAttribute("aria-pressed"), "true");
  await switcher.getByRole("button", { name: "Databases" }).click();
  // A folder notebook lists its .base files under Databases; the fixture has none yet.
  await home.locator('nav[aria-label="Databases"]').getByText(/No databases yet/).waitFor();
  await switcher.getByRole("button", { name: "Files" }).click();
  await home.locator('nav[aria-label="Files"] button[title="Archive"]').waitFor();
  await home.screenshot({ path: join(process.env.SHOTS ?? outDir, "objects-phone.png") });
  await (await openCreate(home)).getByRole("menuitem", { name: "Person", exact: true }).click();
  const graceNote = "People/Untitled person.md";
  await home.locator(`.phone-doc .note-header[data-path="${graceNote}"]`).waitFor({ state: "attached" });
  assert.equal(await home.getByRole("dialog", { name: "New object" }).count(), 0,
    "the phone type pick creates at once, with no form");
  await home.waitForFunction(() => window.getSelection()?.toString() === "Untitled person", null, { timeout: 15_000 });
  await home.screenshot({ path: join(process.env.SHOTS ?? outDir, "objects-phone-new.png") });
  const grace = (await bytes(home, graceNote)).toString("utf8");
  assert.match(grace, /^---\ntype: Person\n/);
  assert.match(grace, /\ncompany:\n/, "empty values stay for the properties card");
  assert.match(grace, /\nmet:\n/);
  assert.match(grace, /\nactive: true\n/);
  assert.match(grace, /\n# Untitled person\n/);
  await home.getByText("Created People/Untitled person.md.").waitFor();
  assert.deepEqual(objects.page.errors, []);
  await objects.context.close();

  // A drawing fills the phone's screen, and a touch drag with the rectangle
  // tool adds a rectangle that is saved (touch events go through CDP, so they
  // are real touch pointers, with pointerType "touch").
  const drawingPhone = await openPhone(browser, url);
  const drawingPage = drawingPhone.page;
  await importFixture(drawingPage);
  const PHONE_DRAWING = "Drawings/Pump.excalidraw.md";
  await dockExplorer(drawingPage).click();
  const phoneFiles = drawingPage.locator('nav[aria-label="Files"]');
  await phoneFiles.waitFor();
  const drawingsFolder = phoneFiles.locator('button[title="Drawings"]');
  if ((await drawingsFolder.getAttribute("aria-expanded")) !== "true") await drawingsFolder.click();
  await phoneFiles.locator(`button[title="${PHONE_DRAWING}"]`).click();
  const phoneEditor = drawingPage.locator(`.phone-doc .drawing-editor[data-path="${PHONE_DRAWING}"]`);
  await phoneEditor.locator(".excalidraw").waitFor();
  await new Promise((done) => setTimeout(done, 1500));
  const editorBox = await phoneEditor.boundingBox();
  const viewport = drawingPage.viewportSize();
  assert.ok(editorBox.height >= 0.8 * viewport.height, `the drawing is ${Math.round(editorBox.height)}px of a ${viewport.height}px screen`);
  const rectangles = async () => {
    const text = Buffer.from(await bytes(drawingPage, PHONE_DRAWING)).toString("utf8");
    const scene = JSON.parse((await drawingPage.evaluate(([path, text]) => window.pkmSpike.core.drawingRead(path, text), [PHONE_DRAWING, text])).scene);
    return scene.elements.filter((element) => !element.isDeleted && element.type === "rectangle").length;
  };
  const rectanglesBefore = await rectangles();
  // The radio input sits under its icon (its label takes the tap), so the tap is forced.
  await phoneEditor.locator('[data-testid="toolbar-rectangle"]').tap({ force: true });
  const cdp = await drawingPage.context().newCDPSession(drawingPage);
  const from = { x: editorBox.x + editorBox.width * 0.2, y: editorBox.y + editorBox.height * 0.45 };
  const to = { x: editorBox.x + editorBox.width * 0.55, y: editorBox.y + editorBox.height * 0.6 };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
  for (let step = 1; step <= 10; step += 1) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: from.x + ((to.x - from.x) * step) / 10, y: from.y + ((to.y - from.y) * step) / 10 }],
    });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  const deadline = Date.now() + 10_000;
  while ((await rectangles()) !== rectanglesBefore + 1) {
    if (Date.now() >= deadline) throw new Error(`the touch drag saved no rectangle (${rectanglesBefore} before)`);
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.notDeepEqual(await bytes(drawingPage, PHONE_DRAWING), Buffer.from(fixture[PHONE_DRAWING]), "the drawing was saved");
  assert.deepEqual(drawingPage.errors, []);
  await drawingPhone.context.close();

  // Graph on the phone is one tap from Home: the canvas and the toolbar open
  // at 412 px, and no toolbar control covers the note counter.
  const graphPhone = await openPhone(browser, url);
  await importFixture(graphPhone.page);
  await openScreen(graphPhone.page, "Flake");
  const graph = graphPhone.page.locator(".glacier-graph");
  await graph.waitFor();
  await graph.locator(".graph-stage").waitFor();
  await graph.locator(".graph-node").first().waitFor();
  await graph.locator(".base-count").waitFor();
  const layout = await graphPhone.page.evaluate(() => {
    const bar = document.querySelector(".glacier-graph .graph-tools");
    const count = bar.querySelector(".base-count");
    const box = (element) => {
      const bounds = element.getBoundingClientRect();
      return { x: bounds.x, y: bounds.y, right: bounds.right, bottom: bounds.bottom };
    };
    const counter = box(count);
    const overlaps = [...bar.querySelectorAll("button, summary")].filter((element) => {
      const control = box(element);
      return counter.x < control.right && control.x < counter.right && counter.y < control.bottom && control.y < counter.bottom;
    }).map((element) => element.getAttribute("aria-label") ?? element.textContent.trim());
    return { bar: box(bar), counter, overlaps, width: window.innerWidth };
  });
  assert.deepEqual(layout.overlaps, [], `graph toolbar covers the counter: ${JSON.stringify(layout)}`);
  assert.ok(layout.bar.x >= 0 && layout.bar.right <= layout.width, `graph toolbar fits ${layout.width} px: ${JSON.stringify(layout.bar)}`);
  assert.ok(layout.counter.right <= layout.width, `graph counter fits ${layout.width} px`);
  for (const [theme, density] of [["light", "comfortable"], ["dark", "compact"]]) {
    await graphPhone.page.evaluate(([nextTheme, nextDensity]) => {
      document.documentElement.dataset.theme = nextTheme;
      document.documentElement.dataset.density = nextDensity;
    }, [theme, density]);
    await graph.screenshot({ path: join(outDir, `phone-graph-${theme}-${density}.png`), animations: "disabled" });
  }
  assert.deepEqual(graphPhone.page.errors, []);
  await graphPhone.context.close();

  // No horizontal scroll at 360 px.
  const narrow = await openPhone(browser, url, 360, 800);
  await importFixture(narrow.page);
  const scrollWidth = await narrow.page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
  assert.ok(scrollWidth <= 360, `horizontal scroll at 360 px: ${scrollWidth}`);
  await narrow.context.close();

  // Slash menu on the phone: open it in the empty daily note, check that the
  // card fits the viewport, and pick an item by touch.
  const slash = await openPhone(browser, url);
  await importFixture(slash.page);
  await slash.page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: /^Daily/ }).click();
  const slashDay = slash.page.locator(".daily-editor");
  await slashDay.locator(".ProseMirror").click();
  await slash.page.waitForFunction(() =>
    document.activeElement?.closest(".ProseMirror") !== null);
  await slash.page.keyboard.type("/task");
  const card = slash.page.locator('[data-slash-kind="items"]');
  await card.waitFor();
  const box = await card.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 412, `the card fits 412 px: ${JSON.stringify(box)}`);
  await card.screenshot({ path: join(outDir, "slash-phone.png") });
  await card.getByRole("option", { name: /^Task —/ }).tap();
  const taskSheet = slash.page.locator("dialog.task-dialog[open]");
  await taskSheet.getByLabel("Task name").fill("Call Ada");
  await taskSheet.locator('button[type="submit"]').tap();
  await waitForBytes(slash.page, todayPath, Buffer.from(`${dated}- [ ] Call Ada #task\n`));
  assert.deepEqual(slash.page.errors, []);
  await slash.context.close();

  // A table file, the Grid of a note's table and a drawing use the phone's whole width.
  const wide = await openPhone(browser, url);
  await wide.page.evaluate(async () => {
    const rows = "Item,Place,Price,Count,Total\n" + Array.from({ length: 40 }, (_, at) => `Thing ${at},Shed,${at},2,${at * 2}\n`).join("");
    for (const [path, text] of [["Budget.csv", rows], ["Table.md", `# Table\n\n\`\`\`csv\n${rows}\`\`\`\n`]]) await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
  });
  await wide.page.reload();
  await wide.page.locator(".phone-shell").waitFor();
  const openFile = async (path) => {
    await wide.page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).tap();
    await wide.page.locator(`[data-explorer-note="${path}"]`).tap();
  };
  const fills = async (selector, what) => {
    await wide.page.locator(selector).first().waitFor();
    await wide.page.waitForTimeout(400);
    const box = await wide.page.locator(selector).first().boundingBox();
    assert.deepEqual([Math.round(box.x), Math.round(box.width)], [0, 412], `${what} fills the width`);
    await wide.page.screenshot({ path: join(outDir, `wide-${what}.png`) });
  };
  await openFile("Budget.csv");
  await fills(":has(> .sheet-grid)", "table");
  await wide.page.locator(":has(> .sheet-grid)").evaluate((element) => { element.scrollTop = 600; });
  const heading = await wide.page.locator(":has(> .sheet-grid) thead th").first().boundingBox();
  const wrap = await wide.page.locator(":has(> .sheet-grid)").boundingBox();
  assert.ok(Math.abs(heading.y - wrap.y) < 2, "the column letters stay in view");
  await wide.page.getByRole("button", { name: "Back", exact: true }).first().tap();
  await openFile("Table.md");
  await wide.page.locator(".note-table button").filter({ hasText: "Grid" }).first().tap();
  await fills(".markdown-grid", "grid");
  await wide.page.getByRole("button", { name: "Close grid" }).tap();
  await wide.page.locator(".note-table").first().waitFor();
  await wide.page.evaluate(() => { document.querySelector(".ProseMirror h1").scrollIntoView(); });
  await wide.page.getByText("Table", { exact: true }).last().click();
  await wide.page.keyboard.press("End");
  await wide.page.keyboard.press("Enter");
  await wide.page.keyboard.type("/drawing", { delay: 40 });
  await wide.page.waitForTimeout(400);
  await wide.page.keyboard.press("Enter");
  await fills(".drawing-canvas", "drawing");
  await fills(".drawing-canvas .App-bottom-bar", "drawing-menu");
  await fills(".drawing-canvas .App-toolbar--mobile", "drawing-tools");
  assert.deepEqual(wide.page.errors, []);
  await wide.context.close();

  const errors = [...page.errors];
  assert.deepEqual(errors, [], `page errors: ${errors.map((error) => error.message).join("; ")}`);
  console.log(JSON.stringify({ passed: true, notePath, bytes: after.length, sha256: sha256(after), screenshots: [join(outDir, "phone-light.png"), join(outDir, "phone-dark.png")] }));
} finally {
  await browser.close();
  server.close();
  await rm(workspace, { recursive: true, force: true });
}