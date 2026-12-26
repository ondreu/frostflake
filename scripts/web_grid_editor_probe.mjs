#!/usr/bin/env node
// The formula helper and the row menu of the Grid, footnotes in a note, and the
// annotations of an open PDF in its side panel: in the built web app, on a
// desktop and on a phone. Synthetic files only. Screenshots go to
// test-results/grid-editor/.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_grid_editor_probe.mjs [--only formula|rows|footnotes|pdf]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({ options: { only: { type: "string" } } });
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = resolve(process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results", "grid-editor"));
await mkdir(evidence, { recursive: true });
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const found = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  if (!found.startsWith(`${dist}${sep}`) || !(await stat(found).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(found)] ?? "application/octet-stream" });
  createReadStream(found).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;
const browser = await chromium.launch();
const failures = [];

const CSV = "Item,Kind,Qty,Price,Total\r\nPump,machine,2,120,=C2*D2\r\nFan,machine,3,45,=C3*D3\r\n\"Desk, oak\",furniture,1,310,=C4*D4\r\nChair,furniture,4,60,=C5*D5\r\n,,,,\r\n";
const TABLE = "# Trip\n\n| Name | Cost |\n| --- | --- |\n| Bus | 4 |\n| Train | 9 |\n| Tram | 2 |\n";
const NOTE = "# Pump service\n\nThe seal was made in Brno and lasts ten years.\n\nWow! It still runs.\n\n| Part | Age |\n| --- | --- |\n| Seal | 9 |\n\n```\ncode here\n```\n\n"
  + Array.from({ length: 24 }, (_, i) => `Paragraph ${i + 1} about the pump and its long life in the cellar.\n\n`).join("") + "The end.\n";
/** Four pages; a highlight on the third and a note on the fourth. */
function pdf() {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 4 /Kids [4 0 R 6 0 R 8 0 R 10 0 R] >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  for (let i = 0; i < 4; i += 1) {
    const text = `BT /F1 28 Tf 70 760 Td (Pump manual, page ${i + 1}) Tj /F1 13 Tf 0 -50 Td (Close the inlet valve before you open the pump housing.) Tj ET`;
    const annots = i === 2 ? " /Annots [12 0 R]" : i === 3 ? " /Annots [13 0 R]" : "";
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]${annots} /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  }
  objects.push("<< /Type /Annot /Subtype /Highlight /Rect [70 705 390 725] /QuadPoints [70 725 390 725 70 705 390 705] /C [1 0.84 0.04] /Contents (Check this first) /NM (mark-1) /F 4 >>",
    "<< /Type /Annot /Subtype /Text /Rect [300 500 320 520] /Contents (Ask the maker) /NM (note-1) /F 4 >>");
  let out = "%PDF-1.4\n";
  const at = objects.map((object, i) => { const start = out.length; out += `${i + 1} 0 obj\n${object}\nendobj\n`; return start; });
  const table = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((start) => `${String(start).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
const BLOCK = "# Budget\n\nBefore.\n\n```csv\nItem,Qty\nPump,2\nFan,3\n,\n```\n\nAfter.\n";
const vault = { "Block.md": BLOCK, "Costs.csv": CSV, "Trip.md": TABLE, "Service.md": NOTE, "Files/manual.pdf": pdf(), "Files/plain.pdf": Buffer.from(pdf().toString("latin1").replaceAll("/Annots [", "/Annotz ["), "latin1") };

async function until(what, find, want) {
  const deadline = Date.now() + 6000;
  let found;
  do {
    found = await find();
    if (typeof want === "function" ? want(found) : found === want) return found;
    await new Promise((done) => setTimeout(done, 50));
  } while (Date.now() < deadline);
  assert.fail(`${what}: ${JSON.stringify(found)?.slice(0, 600)}`);
}
const source = (page, path) => page.evaluate((path) => window.pkmSpike.host.readNote(path).then((note) => note.source), path);

async function check(group, name, { phone = false, dark = false } = {}, path, run) {
  if (options.only && options.only !== group) return;
  const label = `${group}: ${name}${phone ? ", phone" : ""}${dark ? ", dark" : ""}`;
  const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, deviceScaleFactor: 2,
    colorScheme: dark ? "dark" : "light", isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
    await page.evaluate(async (files) => {
      for (const [path, base64] of files) await window.pkmSpike.store.put(path, Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
    }, Object.entries(vault).map(([path, bytes]) => [path, Buffer.from(bytes).toString("base64")]));
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
    const explorer = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
    if (await explorer.count()) await explorer.click();
    if (path.includes("/")) {
      const folder = page.locator('nav[aria-label="Files"]').getByText("Files", { exact: true }).first();
      if (!await page.locator(`nav[aria-label="Files"] button[title="${path}"]`).isVisible().catch(() => false)) await folder.click();
    }
    await page.locator(`nav[aria-label="Files"] button[title="${path}"]`).click();
    if (!path.endsWith(".pdf")) await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
    await run(page, async (what) => { await page.waitForTimeout(250); await page.screenshot({ path: join(evidence, `${what}${phone ? "-phone" : ""}${dark ? "-dark" : ""}.png`) }); });
    assert.deepEqual(errors, [], "no page errors");
    console.log(`PASS ${label}`);
  } catch (error) {
    failures.push(label);
    console.log(`FAIL ${label}: ${String(error?.stack ?? error).slice(0, 1200)}`);
    await page.screenshot({ path: join(evidence, `FAIL-${label.replace(/[^a-z0-9]+/gi, "-")}.png`) }).catch(() => undefined);
  } finally { await context.close(); }
}
const cell = (page, address) => page.locator(`[data-grid-cell="${address}"]`);
const middle = async (locator) => { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
const chosen = async (page) => (await page.locator('td[aria-selected="true"]').evaluateAll((all) => all.map((one) => one.dataset.gridCell))).join(" ");
async function drag(page, from, to) {
  await page.mouse.move(...await middle(from));
  await page.mouse.down();
  await page.mouse.move(...await middle(to), { steps: 6 });
  await page.mouse.up();
}
/** A finger down on one cell, over to another, and up. */
async function swipe(page, from, to) {
  const client = await page.context().newCDPSession(page);
  const [a, b] = [await middle(from), await middle(to)];
  const send = (type, points) => client.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y]) => ({ x, y })) });
  await send("touchStart", [a]);
  for (let i = 1; i <= 6; i += 1) await send("touchMove", [[a[0] + (b[0] - a[0]) * i / 6, a[1] + (b[1] - a[1]) * i / 6]]);
  await send("touchEnd", []);
}
/** A right click, or a finger that stays. */
async function menuOn(page, target, phone) {
  if (!phone) { await target.click({ button: "right" }); return; }
  const [x, y] = await middle(target);
  const client = await page.context().newCDPSession(page);
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await page.waitForTimeout(700);
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.getByRole("menu").waitFor();
}
const item = (page, name) => page.getByRole("menuitem", { name, exact: true });

// ---------- The formula helper ----------

const helper = (page) => page.locator(".formula-helper");
for (const { phone, dark } of [{}, { dark: true }, { phone: true }, { phone: true, dark: true }]) {
  await check("formula", "a function is found, its cells are picked, and the result shows before it is written", { phone, dark }, "Costs.csv", async (page, shot) => {
    await cell(page, "C6").click();
    await menuOn(page, cell(page, "C6"), phone);
    await item(page, "Insert formula…").click();
    await helper(page).getByRole("listbox").waitFor();
    assert.ok(await helper(page).getByRole("option").count() > 150, "every function is listed");
    await shot("formula-list");
    await helper(page).getByLabel("Search functions").fill("total if");
    await helper(page).getByLabel("Search functions").fill("where a condition");
    await shot("formula-search");
    await helper(page).getByRole("option", { name: /^SUMIF / }).click();
    // Its cells stay in view beside or above the helper.
    for (const address of ["B2", "B5", "C5", "C6"]) {
      const at = await middle(cell(page, address));
      assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("[data-grid-cell]")?.dataset.gridCell, at), address, `${address} is not covered`);
    }
    await (phone ? swipe : drag)(page, cell(page, "B2"), cell(page, "B5"));
    assert.equal(await helper(page).getByLabel(/^Range/).inputValue(), "B2:B5");
    assert.equal(await page.locator("td[data-read]").count(), 4, "the cells it reads are marked");
    await helper(page).getByRole("button", { name: "Next" }).click();
    await helper(page).getByLabel(/^Condition/).fill("furniture");
    await until("the text gets its quotes", () => helper(page).locator(".formula-text").innerText(), '=SUMIF(B2:B5, "furniture")');
    await helper(page).getByRole("button", { name: "Next" }).click();
    await shot("formula-arguments");
    await (phone ? swipe : drag)(page, cell(page, "C2"), cell(page, "C5"));
    await until("a live result", () => helper(page).locator(".formula-result output").innerText(), "5");
    assert.equal(await source(page, "Costs.csv"), CSV, "nothing is written yet");
    await shot("formula-result");
    await helper(page).getByRole("button", { name: "Insert", exact: true }).click();
    await until("it is written", () => source(page, "Costs.csv"), CSV.replace(",,,,\r\n", ',,"=SUMIF(B2:B5, ""furniture"", C2:C5)",,\r\n'));
    await until("and shown", () => cell(page, "C6").innerText(), "5");
    assert.equal(await helper(page).count(), 0);
    assert.equal(await chosen(page), "C6");
    await page.locator('.grid-toolbar button[aria-label="Undo"]').click();
    await until("Undo takes it back", () => source(page, "Costs.csv"), CSV);
    await shot("formula-undone");
  });
}
await check("formula", "by the keyboard alone, with mistakes explained", {}, "Costs.csv", async (page, shot) => {
  await cell(page, "D6").click();
  await page.keyboard.press("Shift+F3");
  await page.keyboard.type("average");
  await page.keyboard.press("Enter");
  await page.keyboard.type("D2:D6");
  await helper(page).getByText("It reads its own cell").waitFor();
  await shot("formula-own-cell");
  await cell(page, "D6").click();
  assert.equal(await helper(page).getByLabel("Value", { exact: true }).inputValue(), "D2:D6", "its own cell is never picked");
  await cell(page, "D2").click();
  await cell(page, "D5").click({ modifiers: ["Shift"] });
  await until("the result", () => helper(page).locator(".formula-result output").innerText(), "133.75");
  await page.keyboard.press("Enter");
  await until("written", () => source(page, "Costs.csv"), CSV.replace(",,,,\r\n", ",,,=AVERAGE(D2:D5),\r\n"));
  await page.keyboard.press("Shift+F3");
  await page.keyboard.type("today");
  await page.keyboard.press("Enter");
  await helper(page).getByText("D6 holds “=AVERAGE(D2:D5)”").waitFor();
  await shot("formula-replaces");
  await page.keyboard.press("Escape");
  await helper(page).waitFor({ state: "detached" });
  assert.ok((await source(page, "Costs.csv")).includes("=AVERAGE"), "Escape writes nothing");
  await page.locator('[data-column-header="0"]').click({ button: "right" });
  assert.equal(await item(page, "Insert formula…").count(), 0);
  await page.keyboard.press("Escape");
});
await check("formula", "one more range and a whole column", {}, "Costs.csv", async (page) => {
  await cell(page, "G2").click();
  await page.getByRole("button", { name: "Insert formula…" }).first().click();
  await page.keyboard.type("sum");
  await page.keyboard.press("Enter");
  await page.locator('[data-column-header="2"]').click();
  await helper(page).getByRole("button", { name: "Add another" }).click();
  await cell(page, "D2").click();
  await until("both", () => helper(page).locator(".formula-text").innerText(), "=SUM(C:C, D2)");
  await until("the result", () => helper(page).locator(".formula-result output").innerText(), "130");
  await helper(page).getByRole("button", { name: "Insert", exact: true }).click();
  await until("written", () => source(page, "Costs.csv"), (text) => text.includes('"=SUM(C:C, D2)"'));
});

await check("formula", "in a CSV table of a note, with the rest of the note untouched", {}, "Block.md", async (page, shot) => {
  await page.locator(".preview").getByText("Pump", { exact: true }).first().hover();
  await page.getByRole("button", { name: /Grid/ }).first().click();
  await cell(page, "B4").click({ button: "right" });
  await item(page, "Insert formula…").click();
  await page.keyboard.type("max");
  await page.keyboard.press("Enter");
  await drag(page, cell(page, "B2"), cell(page, "B3"));
  await until("the result", () => helper(page).locator(".formula-result output").innerText(), "3");
  assert.equal(await source(page, "Block.md"), BLOCK);
  await shot("formula-block");
  await page.keyboard.press("Enter");
  await until("written", () => source(page, "Block.md"), BLOCK.replace("\n,\n", "\n,=MAX(B2:B3)\n"));
});

// ---------- Rows ----------

for (const phone of [false, true]) {
  await check("rows", "a row is inserted, moved and deleted from its number, and Undo takes each back", { phone }, "Costs.csv", async (page, shot) => {
    const number = (row) => page.locator(`[data-row-header="${row - 1}"]`);
    const rows = CSV.split("\r\n");
    const has = (...lines) => (text) => JSON.stringify(text.split("\r\n").map((line) => line.split(",")[0])) === JSON.stringify(lines);
    const names = rows.map((line) => line.split(",")[0]);
    const undo = async () => {
      await page.locator('.grid-toolbar button[aria-label="Undo"]').click();
      await until("Undo", () => source(page, "Costs.csv"), CSV);
    };
    const act = async (row, name) => { await menuOn(page, number(row), phone); await item(page, name).click(); };
    await menuOn(page, number(3), phone);
    await shot("rows-menu");
    await page.keyboard.press("Escape");
    await act(3, "Insert row above");
    await until("above", () => source(page, "Costs.csv"), has(...names.slice(0, 2), "", ...names.slice(2)));
    await undo();
    await act(3, "Insert row below");
    await until("below", () => source(page, "Costs.csv"), has(...names.slice(0, 3), "", ...names.slice(3)));
    assert.match(await chosen(page), /^A4 /, "the new row is the chosen one");
    await undo();
    await act(3, "Move row down");
    await until("down", () => source(page, "Costs.csv"), (text) => text.indexOf("Fan") > text.indexOf("Desk"));
    assert.match(await chosen(page), /^A4 /, "the row that moved stays chosen");
    await undo();
    await act(3, "Move row up");
    await until("up", () => source(page, "Costs.csv"), (text) => text.indexOf("Fan") < text.indexOf("Pump"));
    assert.match(await chosen(page), /^A2 /);
    await undo();
    await act(3, "Delete row");
    await until("deleted", () => source(page, "Costs.csv"), (text) => !text.includes("Fan") && text.includes('"Desk, oak",furniture,1,310,=C3*D3'));
    await undo();
  });
}
await check("rows", "a Markdown table in the Grid has the same", {}, "Trip.md", async (page, shot) => {
  const table = page.locator(".preview .note-table").first();
  await table.hover();
  await page.getByRole("button", { name: /Grid/ }).first().click();
  await cell(page, "A2").waitFor();
  await page.locator('[data-row-header="1"]').click({ button: "right" });
  await item(page, "Move row down").click();
  await until("moved", () => source(page, "Trip.md"), TABLE.replace("| Bus | 4 |\n| Train | 9 |", "| Train | 9 |\n| Bus | 4 |"));
  assert.match(await chosen(page), /^A3 /);
  await page.locator('.grid-toolbar button[aria-label="Undo"]').click();
  await until("Undo", () => source(page, "Trip.md"), TABLE);
  await cell(page, "B2").click({ button: "right" });
  await item(page, "Insert formula…").click();
  await page.getByRole("dialog", { name: "Convert table" }).waitFor();
  await shot("formula-markdown");
});

// ---------- Footnotes ----------

const caretAfter = (page, words) => page.evaluate((words) => {
  const walk = document.createTreeWalker(document.querySelector(".preview .ProseMirror"), NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const at = node.data.indexOf(words);
    if (at < 0) continue;
    document.querySelector(".preview .ProseMirror").focus();
    getSelection().collapse(node, at + words.length);
    return true;
  }
  return false;
}, words);
const inView = (locator) => locator.evaluate((one) => { const box = one.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; });
for (const { phone, dark } of [{}, { dark: true }, { phone: true }, { phone: true, dark: true }]) {
  await check("footnotes", "one is added, followed and followed back, and Undo takes it back", { phone, dark }, "Service.md", async (page, shot) => {
    const tool = page.getByRole("button", { name: "Footnote", exact: true });
    await page.locator(".preview .ProseMirror").waitFor();
    if (phone) await page.getByText("The seal was made").tap();
    const press = async () => {
      // On a phone it is in the second row, beside Comment.
      if (phone && !await tool.isVisible()) await page.locator(".phone-tools .tool-handle").tap();
      if (phone) await shot("footnote-tools");
      await tool.click();
    };
    const add = async (after, text) => {
      assert.ok(await caretAfter(page, after));
      await page.waitForTimeout(100);
      await press();
      const field = page.getByRole("textbox", { name: "Footnote text" });
      await field.fill(text);
      if (text === "Its label says so.") await shot("footnote-card");
      await page.getByRole("button", { name: "Add footnote" }).click();
      await field.waitFor({ state: "detached" });
    };
    await add("made in Brno", "Its label says so.");
    const once = NOTE.replace("made in Brno", "made in Brno[^1]") + "\n[^1]: Its label says so.\n";
    await until("written", () => source(page, "Service.md"), once);
    await page.locator('[data-footnote-ref="1"]').waitFor();
    await shot("footnote-added");
    await add("Wow!", "Heard it.");
    const twice = once.replace("Wow!", "Wow![^2]") + "[^2]: Heard it.\n";
    await until("the second", () => source(page, "Service.md"), twice);
    assert.equal(await page.locator(".footnote-def").count(), 2, "each has its own line");
    const [reference, text] = [page.locator('[data-footnote-ref="2"]'), page.locator("#fn-2")];
    await reference.locator("a").click();
    await until("the text is in view", () => inView(text), true);
    await shot("footnote-text");
    await text.locator(".footnote-backref").click();
    await until("and the reference again", () => inView(reference), true);
    // The button does the same from the caret.
    await caretAfter(page, "Wow!");
    await page.waitForTimeout(100);
    await press();
    await until("the button goes to the text", () => inView(text), true);
    assert.equal(await page.getByRole("textbox", { name: "Footnote text" }).count(), 0);
    await page.getByRole("button", { name: "Undo", exact: true }).first().click();
    await until("one Undo takes both halves", () => source(page, "Service.md"), once);
  });
}
await check("footnotes", "code takes none, and one without a text asks for it", {}, "Service.md", async (page) => {
  const tool = page.getByRole("button", { name: "Footnote", exact: true });
  await page.locator(".preview .ProseMirror").waitFor();
  await caretAfter(page, "code here");
  await page.waitForTimeout(100);
  await tool.click();
  await page.locator("p.status", { hasText: "Put the cursor in the text" }).first().waitFor({ state: "attached" });
  assert.equal(await source(page, "Service.md"), NOTE);
  await caretAfter(page, "ten years");
  await page.keyboard.type("[^a]");
  await until("typed by hand", () => source(page, "Service.md"), (now) => now.includes("ten years[^a]"));
  await page.waitForTimeout(100);
  await tool.click();
  await page.getByRole("textbox", { name: "Footnote text" }).fill("By hand.");
  await page.keyboard.press("Enter");
  await until("its text", () => source(page, "Service.md"), (now) => now.endsWith("The end.\n\n[^a]: By hand.\n") && now.match(/\[\^/g).length === 2);
});

await check("footnotes", "a change from elsewhere while the text is asked for is kept", {}, "Service.md", async (page) => {
  await page.locator(".preview .ProseMirror").waitFor();
  await caretAfter(page, "made in Brno");
  await page.waitForTimeout(100);
  await page.getByRole("button", { name: "Footnote", exact: true }).click();
  const field = page.getByRole("textbox", { name: "Footnote text" });
  await field.fill("Its label.");
  const changed = NOTE.replace("The end.", "The end, written elsewhere.");
  await page.evaluate((text) => window.pkmSpike.store.put("Service.md", new TextEncoder().encode(text)), changed);
  await page.getByRole("button", { name: "Add footnote" }).click();
  // Both are there, or the note says that it changed: never one over the other.
  await page.waitForTimeout(1500);
  const now = await source(page, "Service.md");
  assert.ok(now.includes("written elsewhere"), now.slice(-200));
  console.log(`  after an outside change: ${now === changed ? "the footnote waits" : "both kept"}`);
  if (now !== changed) assert.equal(now, changed.replace("made in Brno", "made in Brno[^1]") + "\n[^1]: Its label.\n");
});

// ---------- The annotations of an open PDF ----------

for (const { phone, dark } of [{}, { dark: true }, { phone: true }, { phone: true, dark: true }]) {
  await check("pdf", "its annotations stand in the side panel and lead to their place", { phone, dark }, "Files/manual.pdf", async (page, shot) => {
    await page.locator(".file-page canvas").first().waitFor();
    if (phone) {
      await page.getByRole("button", { name: "Links", exact: true }).click();
    }
    const list = page.getByRole("region", { name: "Annotations in this PDF" });
    await list.getByText("Check this first").waitFor();
    assert.equal(await list.locator("[data-annotation]").count(), 2);
    await shot("pdf-panel");
    await list.getByText("Check this first").click();
    await until("page three is in view", () => page.locator('.file-page [data-page="3"], .file-page [data-page-number="3"], .file-page [data-sheet="3"]').first()
      .evaluate((one) => { const box = one.getBoundingClientRect(); return box.top < innerHeight / 2 + 50 && box.bottom > 100; }), true);
    if (phone) await list.waitFor({ state: "detached" });
    await shot("pdf-place");
  });
}
await check("pdf", "one without any says so", {}, "Files/plain.pdf", async (page) => {
  await page.getByRole("region", { name: "Annotations in this PDF" }).getByText("No annotations yet.").waitFor();
});

await browser.close();
server.close();
console.log(failures.length ? `${failures.length} failed` : "All passed");
process.exit(failures.length ? 1 : 0);
