#!/usr/bin/env node
// Captures are files named by the time, and people see their titles: the way a
// new user meets it, on a desktop and a phone, light and dark. Two captures in
// one minute, every place that names a note, the file name in Explorer and the
// rename field, finishing with one Undo to the exact bytes, and a title
// changed while the note still waits.
//
//   node scripts/web_capture_names_probe.mjs [--shots DIR] [--only NAME]
import { openScreen } from "./web_phone.mjs";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { shots: { type: "string" }, only: { type: "string" } } });
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(new URL("../", import.meta.url).pathname);
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
if (values.shots) await mkdir(values.shots, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  if (!file.startsWith(`${dist}/`) || !(await stat(file).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;
const browser = await playwright.chromium.launch();
let checks = 0;
const ok = (value, message) => { assert.ok(value, message); checks += 1; };
const same = (got, wanted, message) => { assert.deepEqual(got, wanted, message); checks += 1; };

const TITLE = "Ask Jan: what does the 3/4 inch on the pump mean?";
const NAMED = "Ask Jan- what does the 3-4 inch on the pump mean-";
const NUMBER = /\d{12}/;

async function run({ name, width, height, dark = false }) {
  if (values.only && !name.includes(values.only)) return;
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light", hasTouch: phone, isMobile: phone, deviceScaleFactor: values.shots ? 2 : 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (step) => { if (values.shots) { await page.waitForTimeout(400); await page.screenshot({ path: join(values.shots, `${name}-${step}.png`) }); } };
  /** Every note, by its bytes. */
  const all = () => page.evaluate(async () => {
    const out = {};
    for (const path of await window.pkmSpike.store.list()) {
      if (path.startsWith(".")) continue;
      const bytes = await window.pkmSpike.store.readBytes(path);
      if (bytes) out[path] = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    }
    return out;
  });
  const until = async (what, check) => {
    const end = Date.now() + 20_000;
    while (Date.now() < end) {
      // A check that waits for something itself may not use up the whole time.
      const value = await Promise.race([check().catch(() => false), page.waitForTimeout(2_000).then(() => false)]);
      if (value) return value;
      await page.waitForTimeout(100);
    }
    await shot("stuck");
    throw new Error(`${name}: timed out waiting for ${what}`);
  };
  const start = async () => { await page.reload(); await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 }); };
  const toInbox = async () => {
    if (phone) await openScreen(page, "Inbox"); else await page.locator(".inbox-open").first().click();
    const inbox = page.locator("section.inbox-view:visible");
    await inbox.locator(".inbox-head").waitFor();
    return inbox;
  };
  /** What a person can read on the screen must not hold a capture's number. */
  const noNumber = async (what, place) => {
    const text = await place.evaluate((element) => [element.innerText, ...[...element.querySelectorAll("[title], [aria-label]")].flatMap((one) => [one.title, one.ariaLabel])].join("\n"));
    ok(!NUMBER.test(text), `${name}: ${what} shows a number: ${text.match(/.*\d{12}.*/)?.[0]}`);
  };
  /** Opens a note by its title from the search, as a person does. */
  const find = async (words) => {
    if (phone) {
      await openScreen(page, "Home");
      await page.getByRole("button", { name: "Find a note" }).first().click();
      const list = page.locator(".mobile-search:visible");
      await page.getByRole("textbox", { name: "Search notes" }).fill(words);
      const best = list.locator(".mobile-search-hit[data-best]", { hasText: words });
      await best.waitFor();
      return { list, best };
    }
    await page.locator(".inbox-open").first().waitFor();
    await page.keyboard.press("Control+k");
    const list = page.locator("dialog.switcher");
    await list.getByRole("combobox").fill(words);
    const best = list.locator('li[role="option"]', { hasText: words }).first();
    await best.waitFor();
    return { list, best };
  };
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
    await page.evaluate(() => window.pkmSpike.store.put("Pump house.md", new TextEncoder().encode("# Pump house\n\nEverything about the pump.\n")));
    await start();

    // Two captures with the same words, one after the other.
    let inbox = await toInbox();
    const box = inbox.getByRole("textbox", { name: "Capture something" });
    const save = inbox.getByRole("button", { name: "Save to Inbox" });
    const rows = inbox.locator('ul[aria-label^="To process"] .inbox-row');
    for (const [index, body] of ["For the [[Pump house]].", "Said twice."].entries()) {
      await box.fill(`${TITLE}\n${body}`);
      await save.click();
      await until(`capture ${index + 1}`, async () => await rows.count() === index + 1);
    }
    const captures = Object.keys(await all()).filter((path) => path.startsWith("Inbox/")).sort();
    same(captures.length, 2, `${name}: two captures are two files: ${captures}`);
    for (const path of captures) ok(/^Inbox\/\d{12}( \d+)?\.md$/.test(path), `${name}: named by the time: ${path}`);
    for (const path of captures) ok((await all())[path].includes(`title: "${TITLE}"`) || (await all())[path].includes(`title: '${TITLE}'`), `${name}: the title is as it was typed`);
    same(await rows.locator(".inbox-title").allInnerTexts(), [TITLE, TITLE], `${name}: the Inbox shows the titles`);
    await noNumber("the Inbox", inbox);
    await shot("1-inbox");
    const linked = Object.entries(await all()).find(([path, text]) => path.startsWith("Inbox/") && text.includes("[[Pump house]]"))[0];
    const stem = linked.slice("Inbox/".length, -3);
    await page.evaluate((link) => window.pkmSpike.store.put("Pump house.md", new TextEncoder().encode(`# Pump house\n\nEverything about the pump. Still open: [[${link}]]\n`)), stem);
    await start();

    // Search finds it by its title.
    const { list, best } = await find("Ask Jan");
    ok((await best.innerText()).includes(TITLE), `${name}: the search names the title`);
    await noNumber("the search", list);
    await shot("2-search");
    // A link and a backlink.
    if (phone) await page.goBack(); else await page.keyboard.press("Escape");
    // Its key does nothing while the last one is still closing.
    await list.waitFor({ state: "detached" });
    await (await find("Pump house")).best.click();
    const link = page.locator(".wikilink:visible", { hasText: "Ask Jan" }).first();
    await until("the link's words", async () => await link.innerText() === TITLE);
    if (!phone) {
      const back = page.locator(".ctx-backlink", { hasText: "Ask Jan" }).first();
      await back.waitFor();
      await noNumber("the backlinks", back);
      await page.locator(".ctx-row", { hasText: TITLE }).first().waitFor();
    }
    await noNumber("the note", page.locator("main:visible, .phone-shell:visible").first());
    await shot("3-link");
    if (!phone) {
      // The link's own menu goes by the file, whatever words the link shows.
      await link.click({ button: "right" });
      await noNumber("the link's menu", page.getByRole("menu").first());
      await page.getByRole("menuitem", { name: "Open in side panel" }).click();
      const side = page.locator(".beside-editor");
      await until("the capture beside the note", async () => /For the\s+Pump house/.test(await side.innerText()));
      await noNumber("the side panel", side.locator(".beside-head"));
      await side.getByRole("button", { name: "Close second editor" }).click();
    }
    await link.click();
    if (!phone) {
      const tab = page.locator(`[data-workspace-tab="file:${linked}"]`);
      await until("the tab's title", async () => (await tab.innerText()).includes(TITLE));
      await noNumber("the tabs", page.locator(".workspace-tabs, [role=tablist]").first());
      const recent = page.locator(`[data-side-section="recent"] [data-open-path="${linked}"]`);
      await until("Recent", async () => (await recent.innerText()).includes(TITLE));
      await noNumber("Recent", recent);
    }
    if (!phone) await until("the words around the backlink", async () => (await page.locator(".ctx-snippet").first().innerText()).includes(`Still open: ${TITLE}`));
    await page.locator(`.note-header[data-path="${linked}"]`).first().waitFor({ state: "attached" });
    await until("the open note's title", async () => (await page.locator("body").innerText()).includes(TITLE));
    await shot("4-open");
    if (!phone) {
      // The file name shows where files are meant.
      const file = page.locator(`[data-explorer-note="${linked}"]`);
      if (!await file.count()) await page.locator('nav[aria-label="Files"]').getByText("Inbox", { exact: true }).first().click();
      await until("the file in Explorer", async () => (await file.innerText()).includes(stem));
      await file.click({ button: "right" });
      await page.getByRole("menuitem", { name: /^Rename/ }).click();
      same(await page.locator('input:visible[value], input:visible').evaluateAll((fields, wanted) => fields.some((field) => field.value.replace(/\.md$/, "") === wanted), stem), true, `${name}: the rename field holds the file name`);
      await shot("5-rename");
      await page.keyboard.press("Escape");
      // The graph.
      await page.getByRole("button", { name: "Flake", exact: true }).first().click();
      const graph = page.locator(".graph-view");
      await graph.locator(`.graph-node[data-id="${linked}"], [aria-label="Open ${TITLE}"]`).first().waitFor();
      await noNumber("the graph", graph);
      await shot("6-graph");
      ok(!errors.length, `${name}: ${errors}`);
    }

    // Finished: the note is called by its title, the links lead to it, one Undo takes all of it back.
    const before = await all();
    inbox = await toInbox();
    const row = inbox.locator(`.inbox-row[data-path="${linked}"]`);
    await row.getByRole("button", { name: `Process ${TITLE}` }).click();
    await until("the finished note", async () => (await all())[`Inbox/${NAMED}.md`]?.includes("processed: true"));
    // The links are written right after the note itself.
    await until("the link to the finished note", async () => (await all())["Pump house.md"].includes(`[[${NAMED}]]`));
    const after = await all();
    ok(!(linked in after), `${name}: the number is gone`);
    ok(after["Pump house.md"].includes(`[[${NAMED}]]`), `${name}: the link leads to it: ${after["Pump house.md"]}`);
    const other = captures.find((path) => path !== linked);
    same(after[other], before[other], `${name}: the other capture is as it was`);
    await shot("7-finished");
    if (!phone) await page.locator(`[data-workspace-tab="file:Inbox/${NAMED}.md"]`).waitFor();
    // The second gets the same title, numbered.
    await inbox.locator(`.inbox-row[data-path="${other}"]`).getByRole("button", { name: `Process ${TITLE}` }).click();
    await until("the numbered note", async () => `Inbox/${NAMED} 2.md` in await all());
    await inbox.locator("[data-inbox-undo]").click();
    await inbox.getByText("Undone.").waitFor();
    same(await all(), after, `${name}: one Undo takes the whole step back, to the byte`);

    // A title changed in the Inbox is only a title.
    await inbox.locator(`.inbox-row[data-path="${other}"] .inbox-title`).click();
    if (await page.getByRole("button", { name: "Open note" }).count()) await page.getByRole("button", { name: "Open note" }).first().click();
    await page.locator("[data-document-title]:visible").click();
    const field = page.getByRole("textbox", { name: "Title", exact: true });
    same(await field.inputValue(), TITLE, `${name}: the title is edited, not the number`);
    await field.fill("Ask Jan about the pump");
    await field.press("Enter");
    await until("the new title", async () => /^title: Ask Jan about the pump$/m.test((await all())[other] ?? ""));
    await until("the title on the page", async () => (await page.locator("[data-document-title]:visible").innerText()) === "Ask Jan about the pump");
    await shot("8-title");
    inbox = await toInbox();
    await inbox.locator(`.inbox-row[data-path="${other}"]`, { hasText: "Ask Jan about the pump" }).waitFor();
    same(errors, [], `${name}: no errors`);
  } catch (error) { await shot("failed").catch(() => undefined); throw error; } finally { await context.close(); }
}

try {
  const results = await Promise.allSettled([
    run({ name: "desktop-light", width: 1440, height: 900 }),
    run({ name: "desktop-dark", width: 1440, height: 900, dark: true }),
    run({ name: "phone-light", width: 412, height: 915 }),
    run({ name: "phone-dark", width: 412, height: 915, dark: true }),
  ]);
  const failed = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
  for (const error of failed) console.error(error);
  if (failed.length) process.exitCode = 1; else console.log(`capture names: ${checks} checks passed`);
} finally { await browser.close(); server.close(); }
