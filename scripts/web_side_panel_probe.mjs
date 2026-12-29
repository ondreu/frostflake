#!/usr/bin/env node
// Browser probe for the right side panel, phase 1 (docs/design/side-panel.md):
// the header names the inspected view, note sections share one frame in a
// fixed order with counts and empty states, Info replaces the note card, and
// a collapsed section stays collapsed after a reload.
//
//   node scripts/web_side_panel_probe.mjs [--browser chromium|firefox]
//     [--screenshots] [--dark] [--store opfs|indexeddb]
//
// Set FROSTFLAKE_TEST_DIST to probe a bundle outside apps/web/dist.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  browser: { type: "string", default: "chromium" },
  store: { type: "string", default: "opfs" },
  screenshots: { type: "boolean", default: false },
  dark: { type: "boolean", default: false },
} });
assert.ok(["chromium", "firefox"].includes(values.browser), "bad browser");
assert.ok(["opfs", "indexeddb"].includes(values.store), "bad store");
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(new URL("../", import.meta.url).pathname);
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const shotDir = join(root, "test-results", `side-panel-${values.browser}`);
if (values.screenshots) await mkdir(shotDir, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  const info = await stat(file).catch(() => null);
  if (!file.startsWith(`${dist}/`) || !info?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=${values.store}`;
const executablePath = values.browser === "chromium" ? process.env.FF_CHROMIUM_PATH : process.env.FF_FIREFOX_PATH;
const browser = await playwright[values.browser].launch(executablePath ? { executablePath } : {});
const results = [];
const problems = [];
const near = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance,
  `${message}: ${a.toFixed(1)} vs ${b.toFixed(1)} (tolerance ${tolerance})`);
const shot = async (page, name) => {
  if (values.screenshots) await page.screenshot({ path: join(shotDir, `${name}${values.dark ? "-dark" : ""}.png`) });
};
const settle = (page) => page.waitForTimeout(250);
async function attempt(label, fn) {
  try {
    const detail = await fn();
    results.push(`PASS ${label}${detail ? `: ${detail}` : ""}`);
  } catch (error) {
    problems.push(`FAIL ${label}: ${error.message}`);
  }
}

const FILES = {
  "Hub.md": "---\nstatus: active\n---\n# Hub\n\nSee [[Leaf]] for more.\n",
  "Leaf.md": "# Leaf\n\nBack to [[Hub]] with a few more words here.\n",
  "Near.md": "# Near\n\nSee [[Deep/Far]] there.\n",
  "Twin.md": "# Twin\n\nThe near twin.\n",
  "Deep/Far.md": "# Far\n\nIts own [twin](Twin.md) is here.\n",
  "Deep/Twin.md": "# Twin\n\nThe far twin.\n",
  "Lonely.md": "# Lonely\n\nNo links at all in this note.\n",
  // A 1×1 PNG; "base64:" values are written as bytes.
  "Chart.png": "base64:iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "Loose.txt": "A plain text file.\n",
  "Never.txt": "A text file nothing links to.\n",
  // Attachment backlinks: an embed with a width, and a wikilink to a text file.
  "Report.md": "# Report\n\nThe trend ![[Chart.png|300]] keeps rising.\n",
  "Index.md": "# Index\n\nRaw numbers live in [[Loose.txt]] for now.\n",
  "Outlined.md": `---\ntags: [outline]\n---\n# Outlined\n\n${"Opening paragraph with enough words to take a line.\n\n".repeat(14)}## Second\n\n\`\`\`md\n# not a heading\n\`\`\`\n\n${"Middle paragraph that fills the page further down.\n\n".repeat(16)}### Third **bold**\n\n${"Closing paragraph so the last heading can reach the top.\n\n".repeat(30)}`,
};

async function seed(page, phone = false) {
  if (values.dark) await page.addInitScript(() => {
    try { localStorage.setItem("pkm-settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("pkm-settings") ?? "{}"), mode: "dark" })); }
    catch { /* Private mode: the default theme stays. */ }
  });
  // The properties stand in the panel for who chose it; the default is under the title.
  await page.addInitScript(() => {
    try {
      localStorage.setItem("pkm-properties-below", "1");
      localStorage.setItem("pkm-settings", JSON.stringify({ propertyPlacement: "side", ...JSON.parse(localStorage.getItem("pkm-settings") ?? "{}") }));
    } catch { /* Private mode: the default stays. */ }
  });
  await page.goto(url);
  await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
  await page.evaluate(async (entries) => {
    for (const [path, text] of Object.entries(entries)) {
      const bytes = text.startsWith("base64:") ? Uint8Array.from(atob(text.slice(7)), (c) => c.charCodeAt(0))
        : new TextEncoder().encode(text);
      await window.pkmSpike.store.put(path, bytes);
    }
  }, FILES);
  await page.reload();
  await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
  if (!phone) await page.locator('[data-open-path="Hub.md"]').first().waitFor({ timeout: 20000 });
}
async function phoneExplorer(page) {
  await page.locator('nav[aria-label="Main"] button').filter({ hasText: "Explorer" }).first().click();
  await page.locator('nav[aria-label="Files"]').waitFor({ timeout: 20000 });
}
async function openNote(page, path, phone = false) {
  if (phone) await phoneExplorer(page);
  await page.locator(`[data-open-path="${path}"]`).first().click();
  // A note whose title heading is in the body has an empty header with no
  // height, so the phone waits for the header to be attached, not visible.
  if (phone) await page.locator(`.phone-doc .note-header[data-path="${path}"]`).first().waitFor({ state: "attached", timeout: 20000 });
  else await page.locator(`.workspace-tab[data-tab-path="${path}"][data-active="true"]`).first().waitFor({ timeout: 20000 });
  await page.locator(".preview").first().waitFor({ timeout: 20000 });
  await settle(page);
}
/** The panel's title and its sections, in order, as the user sees them. */
const panel = (page) => page.evaluate(() => {
  const aside = document.querySelector("aside.ctx");
  if (!aside || aside.hidden) return null;
  return {
    label: aside.getAttribute("aria-label"),
    title: aside.querySelector(".ctx-head h2")?.textContent?.trim() ?? "",
    text: aside.textContent ?? "",
    sections: Array.from(aside.querySelectorAll("[data-panel-section]")).map((section) => {
      const toggle = section.querySelector(":scope > header button[aria-expanded]");
      return {
        id: section.getAttribute("data-panel-section"),
        title: toggle?.querySelector(".panel-section-title")?.textContent?.trim() ?? null,
        count: toggle?.querySelector(".count")?.textContent?.trim() ?? null,
        expanded: toggle?.getAttribute("aria-expanded") ?? null,
        empty: section.querySelector(".ctx-empty:not([hidden])")?.textContent?.trim() ?? null,
        body: section.querySelector(".panel-section-body")?.textContent ?? "",
      };
    }),
  };
});
const section = (state, id) => state?.sections.find((entry) => entry.id === id);
async function waitLinks(page) {
  await page.waitForFunction(() => document.querySelector('[data-panel-section="backlinks"] .count')?.textContent !== undefined
    && !document.querySelector('[data-panel-section="backlinks"][aria-busy="true"]'), null, { timeout: 20000 });
  await settle(page);
}
async function toggle(page, id) {
  await page.locator(`[data-panel-section="${id}"] > header button[aria-expanded]`).click();
  await settle(page);
}

async function setView(page, name) {
  await page.getByLabel("View options", { exact: true }).click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name, exact: true }).click();
  await settle(page);
}
const columnWidth = (page) => page.evaluate(() => document.querySelector(".right-col").getBoundingClientRect().width);
const grip = (page) => page.locator('[aria-label="Resize context panel"]');
async function gripRange(page) {
  const handle = grip(page);
  return { min: Number(await handle.getAttribute("aria-valuemin")), max: Number(await handle.getAttribute("aria-valuemax")),
    now: Number(await handle.getAttribute("aria-valuenow")) };
}
/** Opens a link of the open note beside it, as the link menu's "Open beside" does. */
async function peekLink(page, target) {
  await page.locator(".doc-scroll button.wikilink", { hasText: target }).first().click({ button: "right" });
  await page.locator('.app-context-menu [data-menu-command="openLinkBeside"]').click();
  await page.locator(".beside-editor .preview").first().waitFor({ timeout: 20000 });
  await settle(page);
}

try {
  for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "phone", width: 412, height: 915 }]) {
    const label = `${values.browser}/${viewport.name}`;
    const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      if (viewport.name === "desktop") {
        await attempt(`${label} note sections`, async () => {
          await seed(page);
          await openNote(page, "Hub.md");
          await waitLinks(page);
          const state = await panel(page);
          assert.ok(state, `${label}: the side panel must be open`);
          assert.equal(state.title, "Note", `${label}: the header names what is inspected`);
          assert.equal(state.label, "Note", `${label}: the panel's accessible name follows its title`);
          const order = state.sections.map((entry) => entry.id);
          const expected = ["properties", "outline", "backlinks", "outgoing", "similar", "info"].filter((id) => order.includes(id));
          assert.deepEqual(order, expected, `${label}: section order`);
          for (const id of ["properties", "outline", "backlinks", "outgoing", "info"]) assert.ok(order.includes(id), `${label}: section ${id} missing (${order})`);
          assert.equal(section(state, "properties").title, "Properties");
          assert.equal(section(state, "backlinks").title, "Backlinks");
          assert.equal(section(state, "backlinks").count, "1", `${label}: Leaf links to Hub`);
          assert.equal(section(state, "outgoing").title, "Links from this note");
          assert.equal(section(state, "outgoing").count, "1");
          assert.match(section(state, "properties").body, /status/, `${label}: the properties card sits in its section`);
          assert.equal(section(state, "info").title, "Info");
          assert.equal(section(state, "info").expanded, "false", `${label}: Info starts collapsed`);
          assert.equal(await page.locator("section.ctx-card[aria-label='Open note']").count(), 0, `${label}: the old note card is gone`);
          await shot(page, "desktop-note");
          await toggle(page, "info");
          const info = section(await panel(page), "info");
          assert.equal(info.expanded, "true");
          assert.match(info.body, /Note/, `${label}: Info names the kind`);
          assert.match(info.body, /\d+ words/, `${label}: Info counts words`);
          assert.doesNotMatch(info.body, /\brev\b/, `${label}: Info shows no revision hash`);
          assert.doesNotMatch(info.body, /Hub\.md/, `${label}: Info shows no file path`);
          await shot(page, "desktop-info");
          await toggle(page, "info");
          return order.join(", ");
        });

        await attempt(`${label} empty states`, async () => {
          await openNote(page, "Lonely.md");
          await waitLinks(page);
          const state = await panel(page);
          assert.equal(section(state, "backlinks").empty, "No notes link here yet.");
          assert.equal(section(state, "backlinks").count, "0");
          assert.ok(section(state, "outgoing"), `${label}: Links from this note stays visible when empty`);
          assert.equal(section(state, "outgoing").empty, "This note links to no other notes.");
          assert.equal(section(state, "properties")?.empty, "No properties.", `${label}: Properties says it is empty`);
          await shot(page, "desktop-empty");
          return "backlinks, links, properties";
        });

        await attempt(`${label} collapse is remembered`, async () => {
          await toggle(page, "backlinks");
          assert.equal(section(await panel(page), "backlinks").expanded, "false");
          await page.reload();
          await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
          await openNote(page, "Leaf.md");
          await waitLinks(page);
          const state = await panel(page);
          assert.equal(section(state, "backlinks").expanded, "false", `${label}: Backlinks stays collapsed after a reload`);
          assert.equal(section(state, "backlinks").count, "1", `${label}: a collapsed section still shows its count`);
          assert.equal(section(state, "outgoing").expanded, "true", `${label}: other sections keep their own state`);
          await toggle(page, "backlinks");
          return "after reload";
        });

        await attempt(`${label} customise sections`, async () => {
          const ids = async () => (await panel(page)).sections.map((entry) => entry.id).join(",");
          const before = await ids();
          assert.match(before, /^properties,outline,backlinks,outgoing,(similar,)?info$/, `${label}: default order (${before})`);
          const opener = page.getByRole("button", { name: "Customise panel…" });
          await opener.click();
          const pop = page.getByRole("dialog", { name: "Customise panel" });
          await pop.waitFor({ timeout: 20000 });
          const list = pop.getByRole("list", { name: "Side panel sections" });
          await list.getByRole("checkbox", { name: "Similar" }).uncheck();
          await list.getByRole("button", { name: "Move Backlinks up" }).click();
          await list.getByRole("button", { name: "Move Backlinks up" }).click();
          await settle(page);
          assert.equal(await ids(), "backlinks,properties,outline,outgoing,info", `${label}: hidden and moved at once`);
          assert.equal(await page.evaluate(() => document.activeElement?.closest("li")?.getAttribute("data-section-row")), "backlinks",
            `${label}: the focus stays on the moved section's row`);
          assert.ok(await list.getByRole("button", { name: "Move Backlinks up" }).isDisabled(), `${label}: the first section cannot move up`);
          await shot(page, "desktop-customise");
          await page.keyboard.press("Escape");
          await pop.waitFor({ state: "detached", timeout: 20000 });
          assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Customise panel…",
            `${label}: Escape returns the focus to the header button`);
          await page.reload();
          await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
          await openNote(page, "Leaf.md");
          await waitLinks(page);
          assert.equal(await ids(), "backlinks,properties,outline,outgoing,info", `${label}: order and hidden kept after a reload`);
          // Settings shows the same choice and changes the panel.
          await page.getByRole("button", { name: "Settings", exact: true }).click();
          const settings = page.getByRole("region", { name: "Settings" });
          await settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Workspace", exact: true }).click();
          const inSettings = settings.getByRole("list", { name: "Side panel sections" });
          await inSettings.waitFor({ timeout: 20000 });
          const rows = await inSettings.locator("li").evaluateAll((items) => items.map((item) =>
            `${item.getAttribute("data-section-row")}${item.querySelector("input")?.checked ? "" : "-"}`));
          assert.deepEqual(rows, ["backlinks", "properties", "outline", "outgoing", "similar-", "info"], `${label}: Settings lists the same order`);
          await inSettings.scrollIntoViewIfNeeded();
          await shot(page, "desktop-settings");
          await inSettings.getByRole("checkbox", { name: "Similar" }).check();
          await inSettings.getByRole("button", { name: "Move Backlinks down" }).click();
          await inSettings.getByRole("button", { name: "Move Backlinks down" }).click();
          await page.keyboard.press("Escape");
          await settings.waitFor({ state: "detached", timeout: 20000 });
          await settle(page);
          assert.equal(await ids(), before, `${label}: Settings restores the default order`);
          return "hide, move, reload, Settings";
        });

        await attempt(`${label} attachment`, async () => {
          const openFile = async (path) => {
            await page.locator(`[data-open-path="${path}"]`).first().click();
            await page.locator(`.workspace-tab[data-tab-path="${path}"][data-active="true"]`).waitFor({ timeout: 20000 });
            await page.locator(".att-view").waitFor({ timeout: 20000 });
            await settle(page);
            // Backlinks, when shown, finish loading before the panel is read.
            await page.waitForFunction(() => !document.querySelector('[data-panel-section="backlinks"][aria-busy="true"]'),
              null, { timeout: 20000 });
            await settle(page);
          };
          await openFile("Chart.png");
          await shot(page, "desktop-attachment");
          const state = await panel(page);
          assert.equal(state.title, "Attachment", `${label}: the header names an attachment`);
          assert.deepEqual(state.sections.map((entry) => entry.id), ["backlinks", "info"], `${label}: Backlinks, then Info`);
          assert.doesNotMatch(state.text, /No note selected|Nothing to inspect/);
          const info = section(state, "info");
          assert.match(info.body, /KindPNG image/, `${label}: Info names the kind`);
          assert.match(info.body, /FolderVault/, `${label}: Info names the folder`);
          assert.match(info.body, /Size70 bytes/, `${label}: Info gives the size`);
          if (values.store === "opfs") assert.match(info.body, /Modified\S.*\d{4}/, `${label}: Info gives the modified date`);
          const back = section(state, "backlinks");
          assert.equal(back.title, "Backlinks");
          assert.equal(back.count, "1", `${label}: one note embeds the chart`);
          assert.equal(back.empty, null, `${label}: no empty state when a note links here`);
          const row = page.locator('[data-panel-section="backlinks"] .ctx-backlink');
          assert.equal(await row.locator(".ctx-backlink-title").innerText(), "Report");
          assert.equal(await row.locator(".ctx-snippet").innerText(), "The trend Chart.png keeps rising.");
          assert.equal(await row.locator(".ctx-snippet mark").innerText(), "Chart.png", `${label}: the embed is marked`);
          assert.equal(await page.getByRole("button", { name: "Customise panel…" }).count(), 0,
            `${label}: an attachment's panel offers no customising`);
          await openFile("Loose.txt");
          const loose = await panel(page);
          assert.match(section(loose, "info").body, /KindText/);
          assert.equal(section(loose, "backlinks").count, "1", `${label}: Index links the text file`);
          assert.match(section(loose, "backlinks").body, /Index.*Raw numbers live in Loose\.txt for now\./);
          await openFile("Never.txt");
          const never = await panel(page);
          assert.equal(section(never, "backlinks").count, "0");
          assert.equal(section(never, "backlinks").empty, "No notes link here yet.", `${label}: the real empty state`);
          await shot(page, "desktop-attachment-empty");
          await openFile("Chart.png");
          await row.locator(".ctx-backlink-title").click();
          await page.locator('.workspace-tab[data-tab-path="Report.md"][data-active="true"]').waitFor({ timeout: 20000 });
          return "Backlinks with snippet, size, modified, empty state, open";
        });

        await attempt(`${label} other views`, async () => {
          await page.getByRole("button", { name: "Flake", exact: true }).first().click();
          await page.locator(".graph-tools").waitFor({ timeout: 20000 });
          await settle(page);
          const graph = await panel(page);
          assert.equal(graph.title, "Flake", `${label}: Graph view names itself`);
          assert.doesNotMatch(graph.text, /No note selected/);
          await shot(page, "desktop-graph");
          return "graph";
        });
        await attempt(`${label} narrowest width`, async () => {
          await openNote(page, "Hub.md");
          await waitLinks(page);
          const grip = page.locator('[aria-label="Resize context panel"]');
          await grip.focus();
          await grip.press("Home");
          await settle(page);
          const min = Number(await grip.getAttribute("aria-valuemin"));
          const width = await page.evaluate(() => document.querySelector(".right-col").getBoundingClientRect().width);
          assert.ok(Math.abs(width - min) <= 1,
            `${label}: section titles must not hold the panel wider than its minimum (${width.toFixed(1)} vs ${min})`);
          return `${width.toFixed(1)}px`;
        });
        await attempt(`${label} normal width`, async () => {
          await openNote(page, "Hub.md");
          const range = await gripRange(page);
          assert.deepEqual([range.min, range.max], [240, 520], `${label}: normal width range at 1440 px`);
          await grip(page).dblclick();
          await settle(page);
          assert.equal((await gripRange(page)).now, 300, `${label}: a double-click resets the normal width`);
          assert.ok(Math.abs(await columnWidth(page) - 300) <= 1);
          return "240-520, reset to 300";
        });

        await attempt(`${label} peek width`, async () => {
          await peekLink(page, "Leaf");
          const range = await gripRange(page);
          // Wider, the document would have no room and the panel would fold away.
          assert.deepEqual([range.min, range.max], [360, 705], `${label}: peek width range at 1440 px`);
          await grip(page).focus();
          await grip(page).press("End");
          await settle(page);
          assert.ok(await page.locator(".beside-editor").isVisible(), `${label}: the panel stays at its widest`);
          await grip(page).dblclick();
          await settle(page);
          assert.equal((await gripRange(page)).now, 480, `${label}: a peek opens at the default peek width`);
          const head = await page.evaluate(() => [...document.querySelectorAll(".beside-head > *")]
            .map((element) => Math.round(element.getBoundingClientRect().top + element.getBoundingClientRect().height / 2)));
          assert.ok(head.length >= 2 && Math.max(...head) - Math.min(...head) <= 4,
            `${label}: the peek title and its buttons share one row (${head})`);
          assert.ok(Math.abs(await columnWidth(page) - 480) <= 1);
          await grip(page).focus();
          for (let step = 0; step < 4; step++) await grip(page).press("ArrowLeft");
          await settle(page);
          assert.equal((await gripRange(page)).now, 520, `${label}: the peek width follows the grip`);
          await page.locator(".beside-head").getByRole("button", { name: "Close second editor", exact: true }).click();
          await settle(page);
          assert.equal((await gripRange(page)).now, 300, `${label}: closing the peek returns to the normal width`);
          await peekLink(page, "Leaf");
          assert.equal((await gripRange(page)).now, 520, `${label}: the peek width is remembered apart`);
          await shot(page, "desktop-peek");
          return "480 default, 520 remembered, normal 300 kept";
        });

        await attempt(`${label} links of the note beside`, async () => {
          // Each folder has its own Twin.md: the link means the one next to its note.
          await openNote(page, "Near.md");
          await peekLink(page, "Far");
          await page.locator(".beside-editor button.wikilink, .beside-editor [data-menu-link]", { hasText: "twin" }).first().click({ button: "right" });
          await page.locator('.app-context-menu [data-menu-command="openLinkBeside"]').click();
          await page.locator(".beside-editor .preview", { hasText: "The far twin" }).waitFor({ timeout: 10000 });
          await openNote(page, "Hub.md");
          return "resolved from the note they stand in";
        });

        await attempt(`${label} main note under a peek`, async () => {
          const fold = page.getByRole("group", { name: "Details of Hub" });
          assert.ok(await fold.count(), `${label}: the main note's sections stay below the peek`);
          const toggle = fold.locator(":scope > button[aria-expanded]");
          assert.equal(await toggle.getAttribute("aria-expanded"), "false", `${label}: folded at first`);
          await toggle.click();
          await settle(page);
          assert.match(await fold.innerText(), /status/, `${label}: the main note's properties stay in the panel`);
          assert.equal(await page.locator(".doc-scroll .preview .k-frontmatter").count(), 0,
            `${label}: properties must not jump into the document under a peek`);
          await page.locator(".beside-head").getByRole("button", { name: "Close second editor", exact: true }).click();
          await settle(page);
          return "folded, properties kept in the panel";
        });

        await attempt(`${label} properties in Source`, async () => {
          await setView(page, "Source");
          const props = page.locator('[data-panel-section="properties"]');
          await props.locator(".u-props").first().waitFor({ timeout: 20000 });
          const text = await props.innerText();
          assert.match(text, /status/, `${label}: Source view shows the properties`);
          assert.match(text, /Read-only in the Source view/);
          assert.equal(await props.getByRole("button", { name: /Add property/ }).count(), 0, `${label}: read-only`);
          await shot(page, "desktop-source");
          await setView(page, "Preview");
          return "read-only card";
        });
        await attempt(`${label} outline`, async () => {
          await openNote(page, "Outlined.md");
          const outline = page.locator('[data-panel-section="outline"]');
          const rows = outline.locator(".panel-outline-row");
          await rows.first().waitFor({ timeout: 20000 });
          assert.deepEqual(await rows.allInnerTexts(), ["Outlined", "Second", "Third bold"], `${label}: headings outside code, markup removed`);
          assert.equal(await outline.locator(".count").innerText(), "3");
          const marked = () => outline.locator('.panel-outline-row[aria-current="location"]').allInnerTexts();
          const headingTop = (text) => page.evaluate((text) => {
            const pane = document.querySelector(".doc-scroll").getBoundingClientRect().top;
            const heading = [...document.querySelectorAll(".doc-scroll .preview .unit[data-unit='heading']")]
              .find((unit) => unit.textContent.trim() === text);
            return heading ? heading.getBoundingClientRect().top - pane : null;
          }, text);
          await rows.nth(2).click();
          await page.waitForTimeout(800);
          const top = await headingTop("Third bold");
          assert.ok(top !== null && top > -20 && top < 300, `${label}: clicking Third brings it to the top of the note (${top})`);
          assert.deepEqual(await marked(), ["Third bold"], `${label}: the heading being read is marked`);
          await shot(page, "desktop-outline");
          await page.evaluate(() => { document.querySelector(".doc-scroll").scrollTop = 0; });
          await page.waitForTimeout(300);
          assert.deepEqual(await marked(), ["Outlined"], `${label}: the mark follows scrolling`);
          await setView(page, "Source");
          await rows.nth(1).click();
          await settle(page);
          const caret = await page.evaluate(() => {
            const field = document.querySelector(".source-editor textarea[data-markdown-source]");
            return { focused: document.activeElement === field, at: field.selectionStart, line: field.value.slice(field.selectionStart).split("\n")[0] };
          });
          assert.ok(caret.focused, `${label}: the Source view gets the caret`);
          assert.equal(caret.line, "## Second", `${label}: the caret sits on the heading's line`);
          assert.deepEqual(await marked(), ["Second"]);
          await shot(page, "desktop-outline-source");
          await setView(page, "Preview");
          return "3 headings, preview jump and mark, source caret";
        });

        await attempt(`${label} AI dock apart from the inspector`, async () => {
          const right = () => page.evaluate(() => {
            const column = document.querySelector(".right-col");
            const aside = document.querySelector("aside.ctx");
            const dock = document.querySelector(".right-col .agent-dock");
            const box = (element) => element?.getBoundingClientRect().height ?? 0;
            return { inspector: !!aside && !aside.hidden, dock: !!dock, chat: !!dock?.querySelector(".ai-composer"),
              rail: !!document.querySelector(".right-rail"), column: box(column), dockHeight: box(dock) };
          });
          // The dock exists only once a model is set up (user, December 21): a
          // local address and a model are enough; no request is made here.
          await page.evaluate(() => {
            localStorage.setItem("pkm-ai", JSON.stringify({ provider: "openai", baseUrl: "http://localhost:11434/v1", model: "probe-model" }));
            window.dispatchEvent(new Event("pkm-ai-config"));
          });
          await openNote(page, "Hub.md");
          await page.locator(".right-col .agent-toggle").waitFor({ timeout: 20000 });
          // Start from the inspector with a closed AI dock.
          const toggleDock = page.locator(".right-col .agent-toggle");
          if (await toggleDock.getAttribute("aria-expanded") === "true") await toggleDock.click();
          await page.getByRole("button", { name: "Close context" }).click();
          await settle(page);
          let state = await right();
          assert.ok(state.rail && !state.inspector && !state.dock, `${label}: both closed shows the rail (${JSON.stringify(state)})`);
          await page.locator(".right-rail").getByRole("button", { name: "AI", exact: true }).click();
          await settle(page);
          state = await right();
          assert.ok(!state.inspector, `${label}: opening AI from the rail must not open the inspector`);
          assert.ok(state.dock && state.chat, `${label}: the AI dock opens`);
          assert.ok(state.dockHeight >= state.column * 0.8, `${label}: alone, the AI dock takes the column (${state.dockHeight} of ${state.column})`);
          await shot(page, "desktop-ai-alone");
          await page.reload();
          await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
          await page.locator(".right-col .agent-dock").waitFor({ timeout: 20000 });
          state = await right();
          assert.ok(!state.inspector && state.dock, `${label}: the AI-only column survives a reload`);
          await page.locator(".ai-alone-head").getByRole("button", { name: "Show context" }).click();
          await settle(page);
          state = await right();
          assert.ok(state.inspector && state.chat, `${label}: showing the inspector keeps the AI dock open`);
          await page.getByRole("button", { name: "Close context" }).click();
          await settle(page);
          state = await right();
          assert.ok(!state.inspector && state.chat, `${label}: closing the inspector leaves the AI dock`);
          await page.locator(".right-col .agent-toggle").click();
          await settle(page);
          assert.ok((await right()).rail, `${label}: closing the AI dock then shows the rail`);
          await page.locator(".right-rail .context-control").getByRole("button", { name: "Show context" }).click();
          await settle(page);
          state = await right();
          assert.ok(state.inspector && !state.chat, `${label}: the inspector opens without the AI chat`);
          return "rail, AI alone, both, inspector alone";
        });
      } else {
        await attempt(`${label} Links & info sheet`, async () => {
          await seed(page, true);
          await openNote(page, "Hub.md", true);
          assert.equal(await page.locator("aside.ctx").count(), 0, `${label}: no side panel on a phone`);
          const sheet = page.getByRole("dialog", { name: "Links & info" });
          await page.locator(".phone-bar").getByRole("button", { name: "Links" }).click();
          await sheet.waitFor({ timeout: 20000 });
          await page.locator('.note-sheet [data-panel-section="backlinks"] .count').waitFor({ timeout: 20000 });
          await settle(page);
          const ids = await sheet.locator("[data-panel-section]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-panel-section")));
          assert.deepEqual(ids.filter((id) => id !== "similar"), ["outline", "backlinks", "outgoing", "info"],
            `${label}: the sheet has the panel's sections, Properties stays in the note`);
          const box = async () => (await sheet.boundingBox()).height / viewport.height;
          assert.ok(await box() <= 0.6, `${label}: the sheet opens at half height (${(await box()).toFixed(2)})`);
          await shot(page, "phone-sheet");
          await sheet.getByRole("button", { name: "Show more" }).click();
          await settle(page);
          assert.ok(await box() >= 0.85, `${label}: the handle makes it full (${(await box()).toFixed(2)})`);
          await page.keyboard.press("Escape");
          await settle(page);
          assert.equal(await sheet.count(), 0, `${label}: Escape closes the sheet`);
          const chip = page.locator(".phone-doc .backlink-chip");
          await chip.waitFor({ timeout: 20000 });
          assert.equal((await chip.innerText()).trim(), "1 backlink");
          await chip.scrollIntoViewIfNeeded();
          await shot(page, "phone-chip");
          await chip.click();
          await sheet.waitFor({ timeout: 20000 });
          await sheet.locator(".ctx-backlink-title", { hasText: "Leaf" }).click();
          await page.locator('.phone-doc .note-header[data-path="Leaf.md"]').waitFor({ state: "attached", timeout: 20000 });
          assert.equal(await sheet.count(), 0, `${label}: opening a backlink closes the sheet`);
          await page.locator(".phone-pill").getByRole("button", { name: "Back" }).click();
          await settle(page);
          if (await page.locator(".phone-doc").count()) await page.locator(".phone-pill").getByRole("button", { name: "Back" }).click();
          await openNote(page, "Lonely.md", true);
          await settle(page);
          assert.equal(await page.locator(".phone-doc .backlink-chip").count(), 0, `${label}: no chip without backlinks`);
          return "the bar and the chip open it; half, full, Escape; backlink opens";
        });
        await attempt(`${label} attachment sheet`, async () => {
          // Back from the open note to the home screen, where the Explorer is.
          for (let step = 0; step < 3 && await page.locator(".phone-doc").count(); step++) {
            await page.locator(".phone-pill").getByRole("button", { name: "Back" }).click();
            await settle(page);
          }
          await phoneExplorer(page);
          await page.locator('[data-open-path="Chart.png"]').first().click();
          await page.locator(".phone-doc .att-view").waitFor({ timeout: 20000 });
          await page.locator(".phone-bar").getByRole("button", { name: "Links" }).click();
          const sheet = page.getByRole("dialog", { name: "Links & info" });
          await sheet.waitFor({ timeout: 20000 });
          await page.locator('.note-sheet [data-panel-section="backlinks"] .count').waitFor({ timeout: 20000 });
          await settle(page);
          const ids = await sheet.locator("[data-panel-section]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-panel-section")));
          assert.deepEqual(ids, ["backlinks", "info"], `${label}: the attachment sheet has Backlinks and Info`);
          assert.equal(await sheet.locator(".ctx-snippet mark").innerText(), "Chart.png");
          assert.match(await sheet.locator('[data-panel-section="info"]').innerText(), /70 bytes/);
          await shot(page, "phone-attachment");
          await sheet.locator(".ctx-backlink-title", { hasText: "Report" }).click();
          await page.locator('.phone-doc .note-header[data-path="Report.md"]').waitFor({ state: "attached", timeout: 20000 });
          return "menu opens Backlinks and Info; backlink opens";
        });
      }
      assert.deepEqual(errors, [], `${label}: page errors`);
    } finally {
      await page.close();
    }
  }
  for (const line of [...results, ...problems]) console.log(line);
  if (problems.length) {
    console.error(`FAIL ${values.browser}: ${problems.length} of ${results.length + problems.length} assertions failed`);
    process.exitCode = 1;
  } else console.log(`PASS ${values.browser}: ${results.length} side-panel assertions`);
} catch (error) {
  for (const line of [...results, ...problems]) console.log(line);
  console.error(`FAIL ${values.browser}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
