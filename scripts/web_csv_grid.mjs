#!/usr/bin/env node
// The CSV Grid used as a spreadsheet, on the real web build: typing in the
// cell, moving and filling by the pointer, whole rows and columns, references
// and functions while a formula is written, a total in an empty cell, frozen
// rows and columns, inline Markdown, the table in the note, and the convert
// dialog. On a desktop and on a phone. Synthetic files only; screenshots are
// evidence, not committed fixtures.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = join(root, "test-results", "csv-grid");
const file = "Costs.csv";
const csv = ["Item,Qty,Price,Total", "**Pump**,2,3,=B2*C2", "Fan,3,4,=B3*C3", "\"Desk, oak\",10,2,=B4*C4", "", ""].join("\r\n").replace(/\r\n$/, "");
const notePath = "Trip.md";
const fence = "Item,Qty\n**Pump**,2\nFan,3\n";
const note = `# Trip\n\nBefore.\n\n\`\`\`csv\n${fence}\`\`\`\n\nAfter.\n\n| Name | Cost |\n| --- | --- |\n| Bus | 4 |\n| Train | 9 |\n`;
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const found = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  if (!found.startsWith(`${dist}${sep}`) || !(await stat(found).catch(() => null))?.isFile()) return response.writeHead(404).end();
  response.writeHead(200, { "content-type": mime[extname(found)] ?? "application/octet-stream" });
  createReadStream(found).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}/`;
await mkdir(evidence, { recursive: true });
const browser = await playwright.chromium.launch();
const failures = [];
const [part, parts] = (process.argv.find((arg) => arg.startsWith("--part="))?.slice("--part=".length) ?? "1/1").split("/").map(Number);
let count = 0;
const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice("--only=".length);
const desktop = { viewport: { width: 1440, height: 900 } };
const phone = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

async function check(name, device, path, text, run, theme) {
  count += 1;
  if ((only && !name.includes(only)) || count % parts !== part % parts) return;
  const context = await browser.newContext(device);
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const page = await context.newPage();
    page.setDefaultTimeout(4_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    if (theme) await page.addInitScript((next) => {
      const key = "pkm-settings";
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), ...next }));
    }, theme);
    await page.goto(base + "?store=opfs");
    await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
    await put(page, path, text);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
    await open(page, path);
    await run(page, async (shot) => { await page.waitForTimeout(150); await page.screenshot({ path: join(evidence, `${shot}.png`) }); });
    assert.deepEqual(errors, [], "no page errors");
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL ${name}: ${(error?.message ?? String(error)).split("\n").slice(0, 40).join("\n").slice(0, 900)}`);
    await context.pages()[0]?.screenshot({ path: join(evidence, `FAIL ${name.replace(/[^a-z0-9]+/gi, "-").slice(0, 60)}.png`) }).catch(() => undefined);
  } finally { await context.close(); }
}
const put = (page, path, text) => page.evaluate(([path, bytes]) => window.pkmSpike.store.put(path, Uint8Array.from(bytes)),
  [path, Array.from(new TextEncoder().encode(text))]);
async function open(page, path) {
  const explorer = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
  if (await explorer.count()) await explorer.click();
  const entry = page.locator(`nav[aria-label="Files"] button[title="${path}"]`);
  if (!await entry.isVisible().catch(() => false)) await page.getByRole("button", { name: /^(Files|Explorer|Browse)$/ }).first().click().catch(() => undefined);
  await entry.click();
  await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
}
const source = (page, path = file) => page.evaluate((path) => window.pkmSpike.host.readNote(path).then((note) => note.source), path);
async function saved(page, wanted, path = file) {
  let last;
  for (let i = 0; i < 60; i += 1) {
    last = await source(page, path);
    if (typeof wanted === "string" ? last === wanted : wanted(last)) return last;
    await page.waitForTimeout(50);
  }
  assert.equal(last, typeof wanted === "string" ? wanted : "what the test waits for");
}
const lines = (...rows) => rows.join("\r\n") + "\r\n";
const start = ["Item,Qty,Price,Total", "**Pump**,2,3,=B2*C2", "Fan,3,4,=B3*C3", "\"Desk, oak\",10,2,=B4*C4"];
const cell = (page, address) => page.locator(`[data-grid-cell="${address}"]`);
const shown = async (page) => (await page.locator('td[aria-selected="true"]').evaluateAll((all) => all.map((one) => one.dataset.gridCell))).join(" ");
const middle = async (locator) => { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
async function drag(page, from, to, steps = 6) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps });
}
/** A finger down on one point, over to another, and up. */
async function swipe(page, from, to) {
  const client = await page.context().newCDPSession(page);
  const send = (type, points) => client.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y]) => ({ x, y })) });
  await send("touchStart", [from]);
  for (let i = 1; i <= 6; i += 1) await send("touchMove", [[from[0] + (to[0] - from[0]) * i / 6, from[1] + (to[1] - from[1]) * i / 6]]);
  await send("touchEnd", []);
}

await check("typing shows in the cell and in the bar, and there is no Edit button", desktop, file, lines(...start), async (page, shot) => {
  const [button, head] = [await page.locator(".grid-column-trigger").first().boundingBox(), await cell(page, "A1").boundingBox()];
  assert.ok(button.y >= head.y && button.y + button.height <= head.y + head.height, "the column button fits its cell");
  await cell(page, "A3").click();
  await page.keyboard.type("Fan2");
  assert.equal(await cell(page, "A3").locator("input").inputValue(), "Fan2");
  assert.equal(await page.getByLabel("Formula bar", { exact: true }).locator("input").or(page.locator(".cell-bar input")).first().inputValue(), "Fan2");
  await shot("typing-desktop");
  await page.keyboard.press("ArrowRight");
  await saved(page, lines(start[0], start[1], "Fan2,3,4,=B3*C3", start[3]));
  assert.equal(await page.getByLabel("Cell reference").textContent(), "B3", "an arrow ends typing and moves on");
  await page.keyboard.press("F2");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("1");
  assert.equal(await cell(page, "B3").locator("input").inputValue(), "13", "F2 moves the caret inside the cell");
  await page.keyboard.press("Escape");
  await cell(page, "B3").dblclick();
  assert.equal(await cell(page, "B3").locator("input").inputValue(), "3");
  await page.keyboard.press("Escape");
  await page.keyboard.press("F2");
  await page.locator(".cell-bar input").fill("6");
  assert.equal(await cell(page, "B3").innerText(), "6", "what is selected in the bar is replaced, not typed next to");
  await page.keyboard.press("Escape");
  await page.locator(".cell-bar input").click();
  await page.keyboard.press("End");
  await page.keyboard.type("5");
  assert.equal(await cell(page, "B3").innerText(), "35", "typed in the bar, seen in the cell");
  await page.keyboard.press("Enter");
  await saved(page, lines(start[0], start[1], "Fan2,35,4,=B3*C3", start[3]));
  await page.waitForFunction(() => document.querySelector('[data-grid-cell="D3"]')?.textContent === "140");
  assert.equal(await page.getByRole("button", { name: "Edit", exact: true }).count(), 0);
  await cell(page, "A1").click();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await saved(page, lines(...start));
  await page.keyboard.press("Control+y");
  await saved(page, lines(start[0], start[1], "Fan2,3,4,=B3*C3", start[3]));
});

await check("a selection is dragged to move it, and asks before it replaces cells", desktop, file, lines(...start), async (page, shot) => {
  await cell(page, "B2").click();
  await cell(page, "B4").click({ modifiers: ["Shift"] });
  const box = await cell(page, "B3").boundingBox();
  const to = await cell(page, "F3").boundingBox();
  await drag(page, [box.x + 2, box.y + box.height / 2], [to.x + 2, to.y + to.height / 2]);
  assert.equal(await page.locator("td[data-goal]").count(), 3, "the place it goes to is outlined");
  await shot("move-desktop");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await source(page), lines(...start), "Escape leaves everything");
  await drag(page, [box.x + 2, box.y + box.height / 2], [to.x + 2, to.y + to.height / 2]);
  await page.mouse.up();
  const moved = lines("Item,Qty,Price,Total", "**Pump**,,3,=F2*C2,,2", "Fan,,4,=F3*C3,,3", "\"Desk, oak\",,2,=F4*C4,,10");
  await saved(page, moved);
  assert.equal(await shown(page), "F2 F3 F4");
  await page.keyboard.press("Control+z");
  await saved(page, lines(...start));
  await page.waitForFunction(() => document.querySelector('[data-grid-cell="B2"]')?.textContent === "2");
  await cell(page, "B2").click();
  const one = await cell(page, "B2").boundingBox();
  const filled = await cell(page, "C2").boundingBox();
  await drag(page, [one.x + 60, one.y + 1], [filled.x + 60, filled.y + 1]);
  await page.mouse.up();
  const ask = page.getByRole("dialog", { name: "Replace cells" });
  await ask.waitFor();
  await shot("move-replace-desktop");
  assert.equal(await ask.locator("button.primary").count(), 1);
  await ask.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await source(page), lines(...start));
});

await check("the corner handle fills a series, and formulas follow", desktop, file, lines(...start), async (page, shot) => {
  await cell(page, "D4").click();
  await drag(page, await middle(page.locator("[data-grid-fill]")), await middle(cell(page, "D6")));
  await shot("fill-desktop");
  await page.mouse.up();
  await saved(page, lines(...start, ",,,=B5*C5", ",,,=B6*C6"));
  await page.keyboard.press("Control+z");
  await saved(page, lines(...start));
  await cell(page, "B2").click();
  await cell(page, "B3").click({ modifiers: ["Shift"] });
  await page.keyboard.press("Control+c");
  await cell(page, "D2").click();
  await page.keyboard.press("Control+c");
  await cell(page, "E3").click();
  await page.keyboard.press("Control+v");
  await saved(page, (text) => text.includes("Fan,3,4,=B3*C3,=C3*D3"));
});

await check("letters, numbers and the corner select; Shift extends and Ctrl adds", desktop, file, lines(...start), async (page, shot) => {
  await page.locator('[data-column-header="1"]').click();
  assert.equal(await shown(page), "B1 B2 B3 B4");
  await page.locator('[data-column-header="2"]').click({ modifiers: ["Shift"] });
  assert.equal(await shown(page), "B1 C1 B2 C2 B3 C3 B4 C4");
  await page.locator('[data-row-header="1"]').click();
  assert.equal(await shown(page), "A2 B2 C2 D2");
  await page.locator('[data-row-header="3"]').click({ modifiers: ["Control"] });
  assert.equal(await shown(page), "A2 B2 C2 D2 A4 B4 C4 D4");
  await shot("select-desktop");
  await cell(page, "B2").click();
  await cell(page, "B4").click({ modifiers: ["Control"] });
  assert.equal(await shown(page), "B2 B4");
  assert.match(await page.getByLabel("Selection sum").innerText(), /12/);
  await page.keyboard.press("Delete");
  await saved(page, lines(start[0], "**Pump**,,3,=B2*C2", start[2], "\"Desk, oak\",,2,=B4*C4"));
  await page.locator(".sheet-corner").click();
  assert.equal((await shown(page)).split(" ").length, 16);
  await drag(page, await middle(page.locator('[data-column-header="0"]')), await middle(page.locator('[data-column-header="2"]')));
  await page.mouse.up();
  assert.equal((await shown(page)).split(" ").length, 12, "a drag over letters selects those columns");
});

await check("clicks write references while a formula is typed, and functions are suggested", desktop, file, lines(...start), async (page, shot) => {
  await cell(page, "B6").click();
  await page.keyboard.type("=su");
  await page.getByRole("option", { name: /^SUM\(value/ }).waitFor();
  await shot("suggest-desktop");
  await page.keyboard.press("Tab");
  const input = cell(page, "B6").locator("input");
  assert.equal(await input.inputValue(), "=SUM(");
  assert.match(await page.locator(".grid-function-hint").innerText(), /SUM\(value, …\)/);
  await drag(page, await middle(cell(page, "B2")), await middle(cell(page, "B4")));
  await page.mouse.up();
  assert.equal(await input.inputValue(), "=SUM(B2:B4");
  await shot("reference-desktop");
  await page.keyboard.type("+");
  await cell(page, "C2").click();
  await cell(page, "C3").click();
  assert.equal(await input.inputValue(), "=SUM(B2:B4+C3", "the next click changes the reference just written");
  await page.keyboard.type(")*");
  await page.locator('[data-column-header="2"]').click();
  assert.equal(await input.inputValue(), "=SUM(B2:B4+C3)*C:C");
  for (let i = 0; i < 4; i += 1) await page.keyboard.press("Backspace");
  for (let i = 0; i < 4; i += 1) await page.keyboard.press("Backspace");
  await page.keyboard.type(")");
  await page.keyboard.press("Enter");
  await saved(page, lines(...start, "", ",=SUM(B2:B4)"));
  await page.waitForFunction(() => document.querySelector('[data-grid-cell="B6"]')?.textContent === "15");
  await cell(page, "A6").click();
  await page.keyboard.type("Words, then a click");
  await cell(page, "A2").click();
  await saved(page, (text) => text.includes('"Words, then a click",=SUM(B2:B4)'));
});

await check("a total goes into an empty cell the user picks, never over a number", desktop, file, lines(...start), async (page, shot) => {
  await cell(page, "B2").click();
  await cell(page, "B4").click({ modifiers: ["Shift"] });
  await page.locator('summary[aria-label="Calculate"]').click();
  await page.getByRole("button", { name: "Insert total…" }).click();
  assert.equal(await page.getByLabel("Cell reference").textContent(), "B5", "the first empty cell below is offered");
  await shot("total-desktop");
  await cell(page, "C3").click();
  await page.getByText("C3 is not empty. Choose an empty cell.").waitFor();
  assert.equal(await source(page), lines(...start), "nothing written yet");
  await cell(page, "A6").click();
  await saved(page, lines(...start, "", "=SUM(B2:B4)"));
  await page.keyboard.press("Control+z");
  await saved(page, lines(...start));
});

const tall = lines("Item,Jan,Feb,Mar,Apr,May,Jun,Jul,Aug,Sep,Oct,Nov,Dec,Next", ...Array.from({ length: 80 }, (_, row) => `Item ${row + 1},${Array(13).fill(row + 1).join(",")}`));
await check("everything above and left of the active cell stays in view", desktop, file, tall, async (page, shot) => {
  await cell(page, "C4").click();
  const tool = async (name) => {
    const button = page.getByRole("button", { name, exact: true });
    if (!await button.first().isVisible()) await page.locator('summary[aria-label="More"]').click();
    await button.locator("visible=true").click();
  };
  await tool("Freeze above and left");
  await page.locator(".fullscreen-table").evaluate((box) => box.scrollTo(900, 1200));
  await page.waitForTimeout(150);
  const frame = await page.locator(".fullscreen-table").boundingBox();
  for (const address of ["A1", "B1", "A3", "B3"]) {
    const box = await cell(page, address).boundingBox();
    assert.ok(box.y >= frame.y && box.y < frame.y + 170 && box.x >= frame.x && box.x < frame.x + 300, `${address} stays (${JSON.stringify(box)})`);
  }
  assert.ok((await cell(page, "C4").boundingBox()).y < frame.y, "the active cell scrolls");
  await shot("freeze-desktop");
  await tool("Unfreeze");
  assert.ok((await cell(page, "A3").boundingBox()).y < frame.y);
});

await check("cells show inline Markdown, and a formula's value stays text", desktop, file, lines(...start), async (page) => {
  await cell(page, "A2").locator("strong").waitFor();
  assert.equal(await cell(page, "A2").innerText(), "Pump");
  assert.equal(await cell(page, "D2").innerText(), "6");
  await cell(page, "A2").click();
  assert.equal(await page.locator(".cell-bar input").inputValue(), "**Pump**");
});

await check("a change made elsewhere is not overwritten by the open cell", desktop, file, lines(...start), async (page) => {
  await cell(page, "B3").click();
  await page.keyboard.type("77");
  await page.evaluate(async ([path, text]) => {
    const note = await window.pkmSpike.host.readNote(path);
    await window.pkmSpike.host.editNote({ path, revision: note.revision, patches: [{ startByte: 0, endByte: new TextEncoder().encode(note.source).length, replacement: text }] });
  }, [file, lines(start[0], start[1], "New,1,1,1", ...start.slice(2))]);
  await page.keyboard.press("Enter");
  await page.locator(".csv-unsaved").waitFor();
  assert.equal(await source(page), lines(start[0], start[1], "New,1,1,1", ...start.slice(2)));
});

/** The note's first table in the Grid's own tab, with a value typed into B2 and not yet entered. */
async function typedInGrid(page) {
  await page.locator(".csv-table").hover();
  await page.locator(".csv-table").getByRole("button", { name: /Grid/ }).click();
  await cell(page, "B2").waitFor();
  await cell(page, "B2").dblclick();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("77");
}
/**
 * Another change of the note that the open app hears of while a cell is open: the note was opened with a draft
 * that also holds B2 = 99, and the draft store answers only when `arrive` is called.
 */
async function lateDraft(page) {
  await page.evaluate(async (path) => {
    const { host } = window.pkmSpike;
    const { source, revision } = await host.readNote(path);
    await host.putDraft({ path, baseRevision: revision, baseText: source, text: source.replace("**Pump**,2", "**Pump**,99"), time: Date.now() });
    const { getDraft } = host;
    const arrived = new Promise((done) => { window.arrive = done; });
    let asks = 0;
    // The editor asks first, the open second; only the open puts it back, and the app hears of that.
    host.getDraft = async (asked) => {
      if (asked !== path) return getDraft.call(host, asked);
      if (++asks !== 2) return null;
      await arrived;
      return getDraft.call(host, asked);
    };
  }, notePath);
  await open(page, notePath);
}
async function arrive(page) {
  await page.evaluate(() => window.arrive());
  await page.waitForFunction((path) => window.pkmSpike.host.readNote(path).then(({ source }) => source.includes("**Pump**,99")), notePath);
  await page.waitForTimeout(500);
}
for (const [when, arrives] of [["only in the file", false], ["also in the app", true]]) {
  await check(`in the Grid of a note a cell changed elsewhere is not overwritten by what was typed: ${when}`, desktop, notePath, note, async (page, shot) => {
    if (arrives) await lateDraft(page);
    await typedInGrid(page);
    if (arrives) await arrive(page);
    else await put(page, notePath, note.replace("**Pump**,2", "**Pump**,99"));
    const elsewhere = await source(page, notePath);
    await page.keyboard.press("Enter");
    await page.locator(".workbook-view", { hasText: "B2 changed elsewhere and now holds “99”" }).waitFor();
    assert.equal(await source(page, notePath), elsewhere, "the other change stays");
    await shot(`workbook-conflict-${arrives ? "app" : "file"}`);
    // Leaving the page or the cell does not try again by itself.
    await page.evaluate(() => { window.dispatchEvent(new Event("pagehide")); });
    await cell(page, "A4").click();
    await page.locator(".workbook-view", { hasText: "“77” was not written to B2." }).waitFor();
    await page.waitForTimeout(500);
    assert.equal(await source(page, notePath), elsewhere, "and it stays when the cell is left");
    assert.equal((await cell(page, "B2").innerText()).trim(), "99");
  });
}
for (const [what, path, text, arrives] of [["the Grid of a note, the app knows", notePath, note, true], ["the Grid of a note, only in the file", notePath, note], ["a CSV file", file, lines(...start)]]) {
  await check(`in the larger editor a cell changed elsewhere is not overwritten: ${what}`, desktop, path, text, async (page) => {
    if (arrives) await lateDraft(page);
    if (path === notePath) await typedInGrid(page).then(() => page.keyboard.press("Escape"));
    await cell(page, "B2").click();
    await page.locator(".grid-popout-open").click();
    await page.locator(".grid-popout textarea").fill("77");
    if (arrives) {
      await arrive(page);
      assert.equal((await cell(page, "B2").innerText()).trim(), "99", "the table behind the editor shows the change");
    } else await put(page, path, text.replace("**Pump**,2", "**Pump**,99"));
    const elsewhere = await source(page, path);
    await page.getByRole("button", { name: "Save cell" }).click();
    await page.locator("body", { hasText: "changed elsewhere" }).waitFor();
    await page.waitForTimeout(500);
    assert.equal(await source(page, path), elsewhere, "the other change stays");
  });
}
await check("in the Grid of a note Enter writes over a cell changed elsewhere only when asked again", desktop, notePath, note, async (page) => {
  await typedInGrid(page);
  await put(page, notePath, note.replace("**Pump**,2", "**Pump**,99"));
  await page.keyboard.press("Enter");
  await page.locator(".workbook-view", { hasText: "now holds “99”" }).waitFor();
  await page.keyboard.press("Enter");
  await saved(page, note.replace("**Pump**,2", "**Pump**,77"), notePath);
});
await check("in the Grid of a note a new row elsewhere does not move what is typed to another row", desktop, notePath, note, async (page) => {
  await typedInGrid(page);
  const elsewhere = note.replace("**Pump**,2", "New,2\n**Pump**,2");
  await put(page, notePath, elsewhere);
  await page.keyboard.press("Enter");
  await page.locator(".workbook-view", { hasText: "B2 changed elsewhere" }).waitFor();
  assert.equal(await source(page, notePath), elsewhere);
});
await check("the Grid of a note with a date goes on after the save that wrote the date", desktop, notePath, `---\ntype: Note\nupdated: 2026-01-01\n---\n${note}`, async (page) => {
  await typedInGrid(page);
  await page.keyboard.press("Enter");
  await saved(page, (text) => text.includes("**Pump**,77"), notePath);
  await page.waitForTimeout(300);
  await cell(page, "B3").dblclick();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("88");
  await page.keyboard.press("Enter");
  const both = await saved(page, (text) => text.includes("Fan,88"), notePath);
  assert.ok(both.includes("**Pump**,77") && both.includes("\ntype: Note\n"));
  await page.keyboard.press("Control+z");
  await saved(page, (text) => text.includes("Fan,3") && text.includes("**Pump**,77"), notePath);
  await page.keyboard.press("Control+z");
  await saved(page, (text) => text.includes("Fan,3") && text.includes("**Pump**,2"), notePath);
});
await check("closing the other tabs, or the page, keeps what is typed in the Grid", desktop, notePath, note, async (page) => {
  await typedInGrid(page);
  const asked = await page.evaluate(() => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; });
  const first = page.getByRole("tab", { name: "Trip" }).first();
  await first.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Close others" }).click();
  await saved(page, (text) => text.includes("**Pump**,77"), notePath);
  assert.ok(asked, "the page asks before it goes");
});
await check("the table in a note has the handles, menus and keys of a Markdown table", desktop, notePath, note, async (page, shot) => {
  const table = page.locator(".csv-table");
  await table.locator("strong", { hasText: "Pump" }).waitFor();
  const first = table.locator('[data-csv-cell="1:0"]');
  await first.hover();
  await shot("embed-desktop");
  await first.locator(".table-handle-trigger").click();
  const menu = page.getByRole("menu");
  const own = await menu.getByRole("menuitem").allInnerTexts();
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  const markdown = page.locator(".note-table:not(.csv-table)");
  await markdown.locator('[data-cell="1:0"]').hover();
  await markdown.locator('[data-cell="1:0"] .table-handle-trigger').click();
  assert.deepEqual(own, await menu.getByRole("menuitem").allInnerTexts(), "the same row menu");
  await page.keyboard.press("Escape");
  await first.locator(".table-handle-trigger").click();
  await menu.getByRole("menuitem", { name: "Move row down" }).click();
  await saved(page, note.replace("**Pump**,2\nFan,3\n", "Fan,3\n**Pump**,2\n"), notePath);
  await table.locator('[data-csv-cell="0:1"]').click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Insert column right" }).click();
  await saved(page, note.replace(fence, "Item,Qty,\nFan,3,\n**Pump**,2,\n"), notePath);
  await table.locator('[data-csv-cell="1:0"]').focus();
  await page.keyboard.press("Shift+F10");
  await menu.waitFor();
  await page.keyboard.press("Escape");
  await table.locator('[data-csv-cell="1:0"]').focus();
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(100);
  await page.keyboard.press("Control+z");
  await saved(page, note, notePath);
});

await check("converting asks in a dialog with one primary button", desktop, notePath, note, async (page, shot) => {
  const table = page.locator(".note-table:not(.csv-table)");
  await table.hover();
  await table.locator(".embed-more").click();
  await page.getByRole("menuitem", { name: "Add formula" }).click();
  const ask = page.getByRole("dialog", { name: "Convert table" });
  await ask.waitFor();
  assert.deepEqual(await ask.getByRole("button").allInnerTexts(), ["Cancel", "Save as a CSV file in attachments", "Convert to a CSV block in this note"]);
  assert.equal(await ask.locator("button.primary").count(), 1);
  await shot("convert-desktop");
  await page.keyboard.press("Escape");
  await ask.waitFor({ state: "detached" });
  assert.equal(await source(page, notePath), note);
  await table.hover();
  await table.locator(".embed-more").click();
  await page.getByRole("menuitem", { name: "Add formula" }).click();
  await ask.locator("[data-convert-block]").click();
  await saved(page, (text) => text.includes("```csv\nName,Cost\nBus,4\nTrain,9\n```"), notePath);
});

await check("on a phone: tap to edit, drag the dots to move and fill, tap a reference", phone, file, lines(...start), async (page, shot) => {
  await cell(page, "B3").tap();
  await shot("phone-select");
  await cell(page, "B3").tap();
  const input = cell(page, "B3").locator("input");
  await input.waitFor();
  assert.equal(await input.evaluate((field) => document.activeElement === field), true);
  await input.fill("8");
  await shot("phone-typing");
  await page.keyboard.press("Enter");
  await saved(page, lines(start[0], start[1], "Fan,8,4,=B3*C3", start[3]));
  assert.equal(await page.getByLabel("Cell reference").textContent(), "B4");
  await swipe(page, await middle(page.locator("[data-grid-fill]")), await middle(cell(page, "B6")));
  await saved(page, lines(start[0], start[1], "Fan,8,4,=B3*C3", start[3], ",10", ",10"));
  // The browser takes no tap right after a swipe.
  await page.waitForTimeout(500);
  await cell(page, "B6").tap();
  await swipe(page, await middle(page.locator("[data-grid-move]")), await middle(cell(page, "A7")));
  await saved(page, (text) => text.endsWith(",10\r\n,\r\n10\r\n"));
  await page.waitForTimeout(500);
  await cell(page, "B7").tap();
  await cell(page, "B7").tap();
  await cell(page, "B7").locator("input").pressSequentially("=SUM(");
  await swipe(page, await middle(cell(page, "B2")), await middle(cell(page, "B4")));
  await shot("phone-reference");
  assert.equal(await cell(page, "B7").locator("input").inputValue(), "=SUM(B2:B4");
  await page.keyboard.type(")");
  await page.keyboard.press("Enter");
  await saved(page, (text) => text.endsWith("10,=SUM(B2:B4)\r\n"));
});

await check("on a phone in the dark: the table in a note, its dock and the dialog", phone, notePath, note, async (page, shot) => {
  await page.locator('.csv-table [data-csv-cell="1:1"]').tap();
  await page.locator('[data-table-dock="row"]').waitFor();
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme.includes("dark") || document.documentElement.dataset.theme === "dark" || document.documentElement.dataset.mode === "dark"), true);
  await shot("phone-embed-dark");
  await page.locator('[data-table-dock="row"]').tap();
  await page.getByRole("menuitem", { name: "Insert row below" }).tap();
  await saved(page, note.replace("**Pump**,2\n", "**Pump**,2\n,\n"), notePath);
  await page.locator('.note-table:not(.csv-table) .embed-more').tap();
  await page.getByRole("menuitem", { name: "Add formula" }).tap();
  await page.getByRole("dialog", { name: "Convert table" }).waitFor();
  await shot("phone-convert-dark");
  await page.getByRole("dialog", { name: "Convert table" }).getByRole("button", { name: "Cancel" }).tap();
  await page.locator(".csv-table").getByRole("button", { name: "Open in Grid" }).tap();
  await cell(page, "B2").tap();
  await shot("phone-grid-dark");
}, { mode: "dark", density: "compact" });

const embedded = "# Trip\n\n![[Costs.csv]]\n";
await check("on a phone: the Grid of a CSV file in a note, with its menu and dialog on top", phone, notePath, embedded, async (page, shot) => {
  await put(page, file, csv);
  await page.reload();
  await open(page, notePath);
  await page.locator(".csv-table").getByRole("button", { name: "Open in Grid" }).tap();
  const full = page.locator("dialog.fullscreen[open]");
  await full.getByRole("grid", { name: "Sheet" }).waitFor();
  await full.locator('[data-column-header="1"]').tap();
  assert.match(await shown(page), /^B1 B2 B3 B4/);
  await full.locator('[data-grid-cell="B2"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Insert row below" }).waitFor();
  await shot("phone-full-menu");
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("menuitem").count(), 0);
  assert.equal(await full.count(), 1, "Escape closed the menu only");
  await page.waitForTimeout(500);
  await cell(page, "B2").tap();
  await swipe(page, await middle(full.locator("[data-grid-move]")), await middle(cell(page, "B3")));
  await page.getByRole("dialog", { name: "Replace cells" }).waitFor();
  await shot("phone-full-replace");
  await page.getByRole("dialog", { name: "Replace cells" }).getByRole("button", { name: "Replace" }).tap();
  await saved(page, (text) => text.includes("Fan,2,4"));
}, { mode: "dark", density: "compact" });

await check("on a desktop in the dark: a Markdown table in the same grid", desktop, notePath, note, async (page, shot) => {
  const table = page.locator(".note-table:not(.csv-table)");
  await table.hover();
  await table.getByRole("button", { name: "Open in Grid" }).click();
  await cell(page, "B2").click();
  await page.keyboard.press("Shift+ArrowDown");
  await shot("markdown-grid-dark");
  const [x, y] = await middle(page.locator("[data-grid-fill]"));
  await drag(page, [x, y], await middle(cell(page, "B4")));
  await page.mouse.up();
  await saved(page, `${note}| | 14|\n`, notePath);
}, { mode: "dark" });

await browser.close();
server.close();
console.log(failures.length ? `${failures.length} failed` : "CSV grid checks passed");
process.exit(failures.length ? 1 : 0);
