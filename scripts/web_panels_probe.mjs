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
  page.setDefaultTimeout(20_000);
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

  // Parts of the sidebar.
  const part = (id) => page.locator(`[data-side-section="${id}"]`);
  const head = (id) => part(id).locator(".side-section-head");
  await part("objects").locator("[data-object-row]").first().waitFor();
  await part("tags").locator('[data-tag="garden"]').waitFor();
  await shot("sidebar");
  for (const id of ["objects", "tags"]) await head(id).click();
  assert.equal(await part("objects").locator("[data-object-row]").count(), 0);
  assert.ok((await part("objects").boundingBox()).height < 52, "a folded part is one row");
  await page.reload();
  await ready();
  await head("tags").waitFor();
  assert.equal(await head("objects").getAttribute("aria-expanded"), "false", "folded parts stay folded");
  assert.equal(await head("tags").getAttribute("aria-expanded"), "false");
  await shot("sidebar-folded");
  for (const id of ["objects", "tags"]) await head(id).click();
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

  // A file that is only selected or open has no accent stripe at its side.
  assert.equal(await page.locator(".tree-row.is-selected").evaluateAll((rows) => rows.filter((row) => getComputedStyle(row).boxShadow !== "none").length), 0);

  assert.deepEqual(errors, []);
  console.log("PASS panels: folded parts, the Settings tab, the side panel");
} finally {
  await browser.close();
  server.close();
}
