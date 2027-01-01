#!/usr/bin/env node
// Browser probe for what a person arranges around the page: parts of the
// sidebar fold to one row and stay folded, Settings keep their tab while
// another is in front, and any note opens in the side panel by its menu, by
// Ctrl and a click, or by dragging its tab there.
//
//   node scripts/web_panels_probe.mjs [--screenshots]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { exampleNotebook } from "./example_notes.mjs";

const root = resolve(new URL("../", import.meta.url).pathname);
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const shots = process.argv.includes("--screenshots") ? join(root, "test-results", "panels") : null;
if (shots) await mkdir(shots, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  const info = await stat(file).catch(() => null);
  if (!file.startsWith(`${dist}/`) || !info?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;
const browser = await chromium.launch(process.env.FF_CHROMIUM_PATH ? { executablePath: process.env.FF_CHROMIUM_PATH } : {});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
  const ready = () => page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
  await page.goto(url);
  await ready();
  const files = [...await exampleNotebook(page, "2026-12-22"),
    { path: "Notes/Alpha.md", source: "---\ntype: Note\ntags: [garden/roses]\n---\n# Alpha\n\nSee [[Beta]] today.\n" },
    { path: "Notes/Beta.md", source: "---\ntype: Note\n---\n# Beta\n\nBack to [[Alpha]].\n" },
    { path: "Garden map.canvas", source: JSON.stringify({ nodes: [{ id: "a", type: "text", text: "Bed", x: 0, y: 0, width: 200, height: 80 }], edges: [] }) }];
  await page.evaluate(async (all) => {
    for (const file of all) await window.pkmSpike.store.put(file.path, new TextEncoder().encode(file.source));
  }, files);
  await page.reload();
  await ready();

  const until = async (test, what) => { for (let left = 60; !(await test()); left -= 1) { assert.ok(left, what); await page.waitForTimeout(50); } };
  // Parts of the sidebar.
  const part = (id) => page.locator(`[data-side-section="${id}"]`);
  const head = (id) => part(id).locator(".side-section-head");
  await part("objects").locator("[data-object-row]").first().waitFor();
  await part("tags").locator('[data-tag="garden"]').waitFor();
  await shot("sidebar");
  for (const id of ["objects", "tags"]) await head(id).click();
  assert.equal(await part("objects").locator("[data-object-row]").count(), 0);
  assert.ok((await head("tags").boundingBox()).y - (await head("objects").boundingBox()).y < 64, "a folded part is one row");
  await page.reload();
  await ready();
  await head("tags").waitFor();
  assert.equal(await head("objects").getAttribute("aria-expanded"), "false", "folded parts stay folded");
  assert.equal(await head("tags").getAttribute("aria-expanded"), "false");
  await shot("sidebar-folded");
  for (const id of ["objects", "tags"]) await head(id).click();
  // In a low window each heading stays in sight, over or under the list, and leads to its part.
  await page.setViewportSize({ width: 1440, height: 560 });
  const list = page.locator(".side-scroll");
  const at = async () => {
    const box = await list.boundingBox(), places = [await head("objects").boundingBox(), await head("tags").boundingBox()];
    return { top: Math.round(places[0].y - box.y), second: Math.round(places[1].y - box.y), end: Math.round(box.y + box.height - places[1].y - places[1].height) };
  };
  await until(async () => { const now = await at(); return now.top <= 4 && now.end === 0; }, "the heading of a part further down waits at the bottom");
  await head("tags").click();
  await until(async () => { const now = await at(); return now.top === 0 && now.end > 0 && await part("tags").locator('[data-tag="garden"]').isVisible(); }, "a press goes to the part, under the heading before it");
  assert.equal(await head("tags").getAttribute("aria-expanded"), "true", "and does not fold it");
  await list.evaluate((box) => { box.scrollTop = 120; });
  await head("objects").click();
  await until(async () => await list.evaluate((box) => box.scrollTop) < 8, "and back to the first");
  assert.equal(await head("objects").getAttribute("aria-expanded"), "true");
  await shot("sidebar-headings");
  await page.setViewportSize({ width: 1440, height: 900 });
  await part("tags").locator('[data-tag="garden"] > details > summary .icon').click();
  // A tag lists its notes in the page.
  const alphaByTag = async () => {
    await part("tags").locator('[data-tag-link="garden/roses"]').click();
    await page.locator('.base-view tr[data-path="Notes/Alpha.md"] .base-open').click();
  };
  await alphaByTag();
  const tab = (path) => page.locator(`.workspace-tab[data-tab-path="${path}"]`);
  await page.locator('.workspace-tab[data-active="true"][data-tab-path="Notes/Alpha.md"]').waitFor();

  // Settings keep their tab and their place.
  await page.locator(".side-foot").getByRole("button", { name: "Settings" }).click();
  const settings = page.locator(".settings-tabpanel");
  await settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Editor" }).click();
  const title = await settings.locator(".set-head h2").first().textContent();
  await tab("Notes/Alpha.md").getByRole("tab").click();
  await page.locator(".doc-scroll .preview").first().waitFor();
  assert.equal(await settings.isVisible(), false);
  await page.locator('[data-workspace-tab="settings"]').getByRole("tab").click();
  await settings.waitFor();
  assert.equal(await settings.locator(".set-head h2").first().textContent(), title, "Settings come back where they were");
  await shot("settings-tab");
  // What is opened from the sidebar comes in front of Settings, whose tab stays.
  const gear = page.locator(".side-foot").getByRole("button", { name: "Settings" });
  for (const open of [() => page.locator(".side").getByRole("button", { name: "Tasks" }).first().click(),
    () => page.locator(".side").getByRole("button", { name: "Daily" }).first().click(),
    () => page.locator(".side").getByRole("button", { name: "Trash" }).first().click(),
    () => page.locator('[data-tag-link="garden/roses"]').click()]) {
    await gear.click();
    await settings.waitFor();
    await open();
    await settings.waitFor({ state: "hidden" });
    assert.equal(await page.locator('[data-workspace-tab="settings"]').count(), 1);
  }
  await page.getByRole("button", { name: "Close tab: Settings" }).click();
  await settings.waitFor({ state: "detached" });
  // The tag's list took a tab of its own; the note is still in the one before.
  await tab("Notes/Alpha.md").getByRole("tab").click();

  // The side panel.
  const beside = page.locator(".beside-editor");
  const shows = (name) => beside.locator(".beside-head h3", { hasText: name }).waitFor();
  const closeBeside = async () => { await beside.getByRole("button", { name: "Close second editor" }).click(); await beside.waitFor({ state: "detached" });
    // The focus stays in the panel, not on a page without a place.
    await page.waitForFunction(() => document.activeElement?.closest(".right-col"), null, { timeout: 3000 }); };
  const link = page.locator(".doc-scroll button.wikilink", { hasText: "Beta" });
  await link.click({ modifiers: ["Control"] });
  await shows("Beta");
  assert.equal(await tab("Notes/Beta.md").count(), 0, "the main page stays");
  await shot("beside");
  await closeBeside();
  await link.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in side panel" }).click();
  await shows("Beta");
  await beside.locator(".preview").waitFor();
  // One that was asked for stays while the main page goes on.
  await link.click();
  await tab("Notes/Beta.md").waitFor();
  await shows("Beta");
  await closeBeside();
  // A tab goes there by its menu, and dragged.
  if (!await tab("Notes/Alpha.md").count()) {
    await alphaByTag();
    await tab("Notes/Alpha.md").waitFor();
  }
  const active = page.locator('.workspace-tab[data-active="true"]');
  const moved = await active.getAttribute("data-tab-path");
  await active.getByRole("tab").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in side panel" }).click();
  await shows(moved.split("/").pop().replace(".md", ""));
  assert.equal(await tab(moved).count(), 0, "the tab moved to the panel");
  await closeBeside();
  await alphaByTag();
  await tab("Notes/Alpha.md").waitFor();
  await tab("Notes/Alpha.md").getByRole("tab").dragTo(page.locator(".right-col"));
  await shows("Alpha");
  assert.equal(await tab("Notes/Alpha.md").count(), 0);
  await shot("dragged");
  // A list of objects: Ctrl and a click on its name.
  await part("objects").locator('[data-object-row="type:Note"]').click();
  await page.locator('.bv-title[data-note-path="Notes/Beta.md"]').first().click({ modifiers: ["Control"] });
  await shows("Beta");
  // Flake from a canvas, which is no note: the whole vault, not an empty "This note".
  await page.keyboard.press("Control+K");
  await page.getByRole("dialog", { name: "Go to file" }).getByRole("combobox").fill("Garden map");
  await page.getByRole("dialog", { name: "Go to file" }).getByRole("option", { name: /Garden map/ }).first().click();
  await tab("Garden map.canvas").waitFor();
  await page.locator(".side").getByRole("button", { name: "Flake" }).click();
  await page.locator('.graph-tools button[aria-pressed="true"]', { hasText: "Whole vault" }).waitFor();
  assert.equal(await page.locator(".graph-tools").getByRole("button", { name: "This note" }).isDisabled(), true);
  // A type with two templates asks which one, in a window with margins like any other.
  await page.evaluate(async () => {
    for (const file of await window.pkmSpike.core.seedPlan("2026-12-22", true, true)) await window.pkmSpike.store.put(file.path, new TextEncoder().encode(file.source));
  });
  await page.reload();
  await ready();
  await part("objects").locator('[data-object-row="type:Book"]').click();
  await part("objects").locator('[data-object-add="Book"]').click();
  const ask = page.locator("dialog.new-object[open]");
  await ask.locator("[data-start-from]").nth(1).waitFor();
  const inset = await ask.evaluate((dialog) => [...dialog.querySelectorAll("h2, .instruction, [data-start-from], .actions button")]
    .map((part) => Math.round(part.getBoundingClientRect().left - dialog.getBoundingClientRect().left)));
  assert.ok(inset.every((left) => left >= 12), `nothing touches the edge (${inset.join(", ")})`);
  await ask.getByRole("button", { name: "Cancel" }).click();
  // A long title takes the lines it needs.
  await page.getByRole("button", { name: /^Inbox/ }).first().click();
  await page.getByPlaceholder(/thought/i).first().fill("A long first line of a capture that needs more than one line as a title in the note");
  await page.getByRole("button", { name: "Save to Inbox" }).first().click();
  await page.locator(".inbox-title", { hasText: "A long first line" }).click();
  const long = page.locator("button.document-title");
  await long.waitFor();
  const [room, needs] = await long.evaluate((title) => [title.offsetHeight, title.scrollHeight]);
  assert.ok(needs <= room + 2 && room > 50, `the title is whole (${needs} in ${room} px)`);
  // `@` links notes; the templates they are made from are not among them.
  await page.getByRole("button", { name: /^New/ }).first().waitFor();
  await page.evaluate(() => window.pkmSpike.store.put("Notes/Book fair.md", new TextEncoder().encode("---\ntype: Note\n---\nWe go.\n")));
  await page.reload();
  await ready();
  await page.locator(".side-foot").getByRole("button", { name: /^Command menu/ }).click();
  await page.keyboard.type("Book fair");
  await page.getByRole("option", { name: /Book fair/ }).first().click();
  await page.getByText("We go.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" @Book");
  const offered = page.locator(".slash-menu .slash-item");
  await offered.filter({ hasText: "Book fair" }).waitFor();
  await shot("mention");
  const rows = await offered.allInnerTexts();
  assert.ok(!rows.some((row) => /Templates/.test(row)), `no template is offered (${rows.join(" | ")})`);
  assert.equal(await page.locator(".slash-item.selected").evaluate((row) => getComputedStyle(row).boxShadow), "none");
  await page.keyboard.press("Escape");

  // The command menu has a button at the foot, across from Settings.
  await page.locator(".side-foot").getByRole("button", { name: /^Command menu/ }).click();
  await page.getByRole("dialog").locator("input").first().waitFor();
  await shot("command-menu");
  await page.keyboard.press("Escape");

  // The note's menu lies over a grid's own toolbar, not under it.
  await page.evaluate(() => window.pkmSpike.store.put("Prices.csv", new TextEncoder().encode("Item,Price\nTea,3\n")));
  await page.reload();
  await ready();
  await page.locator(".side-foot").getByRole("button", { name: /^Command menu/ }).click();
  await page.keyboard.type("Prices");
  await page.getByRole("option", { name: /Prices/ }).first().click();
  await page.locator(".grid-toolbar").waitFor();
  await page.locator(".doc-head .editor-options > summary").click();
  const covered = await page.locator(".doc-head .editor-options-menu").evaluate((menu) => [...menu.querySelectorAll("button")].filter((button) => {
    const box = button.getBoundingClientRect();
    return !button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }).map((button) => button.textContent));
  await shot("grid-note-menu");
  assert.deepEqual(covered, [], "the note's menu is not under the grid's toolbar");
  await page.keyboard.press("Escape");

  // A video opened as a file plays, with its own controls.
  const clip = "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";
  await page.evaluate(async (text) => {
    await window.pkmSpike.store.put("Clip.webm", Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0)));
    await window.pkmSpike.store.put("Notes/Film.md", new TextEncoder().encode("---\ntype: Note\n---\nWatch [[Clip.webm]].\n"));
  }, clip);
  await page.reload();
  await ready();
  await page.locator(".side-foot").getByRole("button", { name: /^Command menu/ }).click();
  await page.keyboard.type("Film");
  await page.getByRole("option", { name: /Film/ }).first().click();
  await page.locator('[title="Clip.webm"]').first().click();
  await page.waitForFunction(() => document.querySelector(".attachment-media video")?.videoWidth === 64);
  await shot("video");

  // A file that is only selected or open has no accent stripe at its side.
  assert.equal(await page.locator(".tree-row.is-selected").evaluateAll((rows) => rows.filter((row) => getComputedStyle(row).boxShadow !== "none").length), 0);

  assert.deepEqual(errors, []);
  console.log("PASS panels: folded parts, the Settings tab, the side panel");
} finally {
  await browser.close();
  server.close();
}
