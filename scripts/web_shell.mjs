#!/usr/bin/env node
// Production workspace behavior on a fresh copy of the Snowbox seed.
// Pass --screenshots to capture the viewport matrix alongside V9.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  browser: { type: "string", default: "chromium" },
  screenshots: { type: "boolean" },
  "editor-screenshots": { type: "boolean" },
  "grid-screenshots": { type: "boolean" },
  "base-screenshots": { type: "boolean" },
  "graph-screenshots": { type: "boolean" },
  "task-screenshots": { type: "boolean" },
  "comment-screenshots": { type: "boolean" },
  "rendering-screenshots": { type: "boolean" },
  "sheets-screenshots": { type: "boolean" },
  "sheets-gaps-screenshots": { type: "boolean" },
  "knowledge-race-probe": { type: "boolean" },
  "knowledge-runs": { type: "string", default: "5" },
} });
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = resolve(root, "apps/web/dist");
const evidence = join(root, "test-results", values["sheets-gaps-screenshots"] ? "ui-j-sheets-gaps"
  : values["sheets-screenshots"] ? "ui-j-sheets" : values["rendering-screenshots"] ? "ui-d-rendering" : values["comment-screenshots"] ? "ui-i-comments"
  : values["task-screenshots"] ? "ui-h-tasks" : values["graph-screenshots"] ? "ui-f-graph" : values["base-screenshots"] ? "ui-g-bases"
  : values["grid-screenshots"] ? "ui-e-grid" : values["editor-screenshots"] ? "ui-c-editor" : "ui-a-shell");
const temp = await mkdtemp(join(tmpdir(), "snowbox-shell-"));
const browser = await playwright[values.browser].launch();
const screenshots = values.screenshots || values["editor-screenshots"] || values["grid-screenshots"] || values["base-screenshots"]
  || values["graph-screenshots"] || values["task-screenshots"] || values["comment-screenshots"] || values["rendering-screenshots"]
  || values["sheets-screenshots"] || values["sheets-gaps-screenshots"];
const files = [];

async function collect(folder, prefix = "") {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) await collect(join(folder, entry.name), `${path}/`);
    else files.push([path, Array.from(await readFile(join(folder, entry.name)))]);
  }
}

const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const reference = path === "/v9.html";
  const file = reference ? join(root, "docs/design/examples/standalone.html") : resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  if ((!reference && !file.startsWith(`${dist}${sep}`)) || !(await stat(file).catch(() => null))?.isFile()) {
    response.writeHead(404).end();
    return;
  }
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/`;

// A new tab remounts QuickSwitcher with no paths until host.listPaths
// resolves; this probe delays that lookup so the Enter race is deterministic.
async function delayPathListing(page) {
  await page.evaluate(() => {
    const host = window.pkmSpike.host;
    const list = host.listPaths.bind(host);
    host.listPaths = () => new Promise((done) => { setTimeout(() => void list().then(done), 1200); });
  });
}

async function openFromQuickAccess(page, name) {
  const quick = page.getByRole("combobox", { name: "Find a note or command" });
  const results = page.locator(".quick-access .switcher-results");
  await quick.fill(name);
  // A new quick tab remounts the switcher with no paths until listPaths
  // resolves. Enter before the option exists is a no-op, so wait for the
  // filtered result first instead of racing the file listing.
  const option = results.getByRole("option", { name, exact: true });
  try {
    await option.waitFor({ state: "visible", timeout: 8000 });
  } catch (error) {
    const offered = await results.locator(".switcher-name").allTextContents().catch(() => []);
    throw new Error(`Quick access never offered ${name} after filtering; results=${JSON.stringify(offered)}`, { cause: error });
  }
  await quick.press("Enter");
  const tab = page.getByRole("tab", { name, selected: true });
  try {
    await tab.waitFor({ state: "visible", timeout: 8000 });
  } catch (error) {
    const tabs = await page.getByRole("tab").allTextContents().catch(() => []);
    const offered = await results.locator(".switcher-name").allTextContents().catch(() => []);
    throw new Error(`Quick access Enter did not select the ${name} tab; tabs=${JSON.stringify(tabs)} offered=${JSON.stringify(offered)}`, { cause: error });
  }
}

async function open(page) {
  await page.goto(`${url}?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(async (entries) => {
    for (const [path, bytes] of entries) await window.pkmSpike.store.put(path, Uint8Array.from(bytes));
  }, files);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await page.getByRole("navigation", { name: "Files", exact: true }).getByRole("button", { name: "Start here", exact: true }).waitFor();
}

function file(page, name) {
  return page.getByRole("navigation", { name: "Files", exact: true }).getByRole("button", { name, exact: true });
}

async function noOverflow(page, state) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${state} overflows horizontally`);
}

async function checkDesktop() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    if (!localStorage.getItem("pkm-settings")) localStorage.setItem("pkm-settings", JSON.stringify({ home: "quick" }));
  });
  await open(page);
  const navigation = page.getByRole("navigation", { name: "Vault", exact: true });
  assert.equal(await navigation.locator('[aria-label="Dark theme"], [aria-label="Light theme"]').count(), 0);
  await page.getByRole("tabpanel", { name: "Quick access" }).getByText("Recent", { exact: true }).waitFor();
  await page.getByRole("tabpanel", { name: "Quick access" }).getByRole("heading", { name: "Quick access", exact: true }).waitFor();
  const quick = page.getByRole("combobox", { name: "Find a note or command" });
  const results = page.locator(".quick-access .switcher-results");
  const original = await results.boundingBox();
  await quick.fill("Start here");
  await results.getByRole("option", { name: "Start here", exact: true }).waitFor();
  assert.deepEqual(await results.boundingBox(), original, "Quick access results keep their geometry during filtering");
  await quick.press("Enter");
  await page.getByRole("tab", { name: "Start here", selected: true }).waitFor();
  // Navigation replaces the active tab; a second tab comes from +.
  await page.getByRole("button", { name: "New tab", exact: true }).click();
  await openFromQuickAccess(page, "Knowledge");
  const knowledge = page.getByRole("tab", { name: "Knowledge", selected: true });
  await knowledge.focus();
  await knowledge.press("ArrowLeft");
  const start = page.getByRole("tab", { name: "Start here" });
  assert.equal(await start.evaluate((tab) => tab === document.activeElement), true, "arrow navigation moves tab focus");
  assert.notEqual(await start.evaluate((tab) => getComputedStyle(tab).outlineStyle), "none", "tab focus is visibly styled");
  await start.press("Enter");
  await page.getByRole("tab", { name: "Start here", selected: true }).waitFor();
  const pinned = navigation.getByRole("region", { name: "Pinned" });
  const pin = page.getByRole("button", { name: "Pin note", exact: true });
  await pin.click();
  await pinned.getByRole("button", { name: "Start here", exact: true }).waitFor();
  await page.getByRole("button", { name: "Close Start here" }).click();
  await page.getByRole("tab", { name: "Knowledge", selected: true }).waitFor();
  await pin.click();
  await pinned.getByRole("button", { name: "Knowledge", exact: true }).waitFor();
  await pinned.getByLabel("Pin options for Knowledge").press("Enter");
  await pinned.getByRole("button", { name: "Move up" }).click();
  await page.waitForFunction(() => document.querySelector(".pin-row button")?.textContent === "Knowledge");
  await page.reload();
  await pinned.getByRole("button", { name: "Knowledge", exact: true }).waitFor();
  assert.deepEqual(await pinned.locator(".pin-row > button").allTextContents(), ["Knowledge", "Start here"]);
  await pinned.getByRole("button", { name: "Start here", exact: true }).click();
  await page.getByRole("tab", { name: "Start here", selected: true }).waitFor();
  await page.getByRole("button", { name: "Unpin note", exact: true }).click();
  await pinned.getByRole("button", { name: "Start here", exact: true }).waitFor({ state: "detached" });
  await navigation.getByRole("button", { name: "Deep search", exact: true }).click();
  const search = page.getByRole("region", { name: "Deep search" });
  await search.getByLabel("Search notes").fill("crystal");
  await search.getByRole("button", { name: "Search", exact: true }).click();
  await search.locator(".deep-search-results button").first().waitFor();
  assert.equal(await search.getByRole("button", { name: "Semantic", exact: true }).isDisabled(), false);
  await search.getByRole("button", { name: "Semantic", exact: true }).click();
  await search.getByText("No local model here. Showing keyword results instead.").waitFor();
  assert.equal(await search.getByRole("button", { name: "Semantic", pressed: true }).count(), 1);
  await search.getByText("Filters", { exact: true }).click();
  await search.getByLabel("Folder", { exact: true }).fill("Nonexistent folder");
  await search.getByRole("button", { name: "Search", exact: true }).click();
  await search.getByText("No notes match.").waitFor();
  await search.getByLabel("Updated from", { exact: true }).fill("2026-12-11");
  await search.getByLabel("Updated through", { exact: true }).fill("2026-12-10");
  await search.getByRole("button", { name: "Search", exact: true }).click();
  await search.getByRole("alert").waitFor();
  await search.getByLabel("Updated from", { exact: true }).clear();
  await search.getByLabel("Updated through", { exact: true }).clear();
  await search.getByLabel("Folder", { exact: true }).clear();
  await page.evaluate(async () => {
    for (let index = 0; index < 25; index++) {
      await window.pkmSpike.store.put(`Paging/Result ${index}.md`, new TextEncoder().encode(`shellpaging result ${index}\n`));
    }
  });
  await search.getByLabel("Search notes").fill("shellpaging");
  await search.getByRole("button", { name: "Search", exact: true }).click();
  const more = search.getByRole("button", { name: "Show more" });
  await more.waitFor();
  assert.equal(await search.locator(".deep-search-results button").count(), 20);
  await more.click();
  await more.waitFor({ state: "detached" });
  assert.equal(new Set(await search.locator(".deep-search-results small").allTextContents()).size, 25,
    "the second page appends results from its cursor");

  await file(page, "Knowledge").click();
  await page.getByRole("tab", { name: "Knowledge", selected: true }).waitFor();
  const sidebarResize = page.getByRole("separator", { name: "Resize sidebar" });
  await sidebarResize.focus();
  await sidebarResize.press("ArrowRight");
  assert.equal(await sidebarResize.getAttribute("aria-valuenow"), "280");
  assert.equal(await navigation.evaluate((nav) => nav.getBoundingClientRect().width), 280);
  const sidebarBox = await sidebarResize.boundingBox();
  await page.mouse.move(sidebarBox.x + 4, sidebarBox.y + 80);
  await page.mouse.down();
  await page.mouse.move(sidebarBox.x + 24, sidebarBox.y + 80);
  await page.mouse.up();
  assert.equal(await sidebarResize.getAttribute("aria-valuenow"), "300");
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  assert.equal(await navigation.evaluate((nav) => nav.getBoundingClientRect().width), 64);
  await navigation.locator(".rail-space").click();
  assert.equal(await sidebarResize.getAttribute("aria-valuenow"), "300");
  const ctx = page.getByRole("separator", { name: "Resize context panel" });
  const ctxBefore = Number(await ctx.getAttribute("aria-valuenow"));
  await ctx.press("ArrowLeft");
  await page.waitForFunction((previous) => Number(document.querySelector('[aria-label="Resize context panel"]')?.getAttribute("aria-valuenow")) > previous, ctxBefore);
  assert.ok(Number(await ctx.getAttribute("aria-valuenow")) > ctxBefore, "ArrowLeft widens the context panel");
  await page.getByRole("separator", { name: "Resize AI panel" }).press("ArrowUp");
  assert.equal(await page.getByRole("separator", { name: "Resize AI panel" }).getAttribute("aria-valuenow"), "52");
  await page.locator(".agent-dock").getByRole("status").getByText("Not connected").waitFor();
  await page.getByRole("button", { name: "Open AI workspace" }).click();
  await page.getByRole("tabpanel", { name: "AI", exact: true }).getByText("Not connected").waitFor();
  await file(page, "Knowledge").click();
  await page.getByRole("tab", { name: "Knowledge", selected: true }).waitFor();
  // The AI dock is open (resizing it opened it): closing the inspector leaves
  // the dock alone in the column (docs/design/side-panel.md, phase 3).
  await page.getByRole("button", { name: "Close context" }).click();
  await page.locator(".ai-alone-head").waitFor();
  await page.waitForFunction(() => document.activeElement?.matches(".ai-alone-head button"));
  await page.locator(".right-col .agent-toggle").click();
  const contextRail = page.locator(".right-rail .context-control button");
  await contextRail.waitFor();
  await page.waitForFunction(() => document.activeElement?.matches(".right-rail .context-control button"));
  await page.locator(".right-rail").getByRole("button", { name: "AI", exact: true }).click();
  await page.locator(".agent-dock").getByRole("status").getByText("Not connected").waitFor();
  assert.ok(await page.locator("aside.ctx").evaluate((aside) => aside.hidden), "opening AI from the rail leaves the inspector closed");
  const settingsButton = navigation.getByRole("button", { name: "Settings" });
  await settingsButton.click();
  const settings = page.getByRole("region", { name: "Settings" });
  await settings.getByRole("button", { name: "Compact" }).click();
  await settings.getByRole("button", { name: "Dark", exact: true }).click();
  await settings.getByRole("group", { name: "Interface text size" }).getByRole("button", { name: "17" }).click();
  assert.equal(await page.locator("html").getAttribute("data-density"), "compact");
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  const type = await page.evaluate(() => {
    const css = getComputedStyle(document.documentElement);
    return [css.getPropertyValue("--type-ui").trim(), css.getPropertyValue("--body-size").trim(), css.getPropertyValue("--motion-normal").trim()];
  });
  assert.deepEqual(type, ["17px", "15px", "0ms"]);
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });
  assert.equal(await settingsButton.evaluate((button) => button === document.activeElement), true, "closing settings restores focus");
  await file(page, "Knowledge").click();
  await page.getByRole("tab", { name: "Knowledge", selected: true }).waitFor();
  await page.setViewportSize({ width: 920, height: 700 });
  await noOverflow(page, "reduced viewport");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await page.getByRole("tabpanel", { name: "Knowledge" }).locator(".note-header").waitFor();
  assert.equal(await page.getByRole("separator", { name: "Resize sidebar" }).getAttribute("aria-valuenow"), "300");
  assert.equal(await page.getByRole("separator", { name: "Resize context panel" }).getAttribute("aria-valuenow"), "310");
  assert.equal(await page.locator("html").getAttribute("data-density"), "compact");
  // A novice creates a folder from the Files view: the folder exists with
  // its first note, appears in the tree, and the note opens.
  const files = page.getByRole("navigation", { name: "Files", exact: true });
  await page.locator("[data-explorer-new]").click();
  await page.locator('[data-command="newFolder"]').click();
  const inline = page.locator("[data-explorer-inline]");
  await inline.fill("Class 6.A");
  await inline.press("Enter");
  await page.locator('.note-header[data-path="Class 6.A/New note.md"]').waitFor();
  await files.getByRole("button", { name: "Class 6.A", exact: true }).waitFor();
  assert.equal(await page.evaluate(async () =>
    Array.from(new Uint8Array(await (await window.pkmSpike.store.read("Class 6.A/New note.md")).bytes)).length > 0), true);
  assert.deepEqual(errors, []);
  await page.close();
}

async function checkKnowledgeRace() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const runs = Number(values["knowledge-runs"]);
  try {
    await open(page);
    await delayPathListing(page);
    for (let index = 0; index < runs; index += 1) {
      await page.getByRole("button", { name: "New tab", exact: true }).click();
      await openFromQuickAccess(page, "Knowledge");
      console.log(`Knowledge race probe ${index + 1}/${runs}: tab selected`);
    }
  } finally {
    await page.close();
  }
}

async function captureMatrix() {
  await mkdir(evidence, { recursive: true });
  for (const [width, height] of values["sheets-screenshots"] || values["sheets-gaps-screenshots"] ? [[1440, 900], [412, 915]] : [[1440, 900], [1280, 720], [412, 915], [360, 800]]) {
    for (const theme of ["light", "dark"]) {
      for (const density of ["comfortable", "compact"]) {
        const mobile = width < 500;
        const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce", colorScheme: theme, hasTouch: mobile });
        const app = await context.newPage();
        await app.addInitScript(({ theme, density }) => {
          if (!localStorage.getItem("pkm-settings")) localStorage.setItem("pkm-settings", JSON.stringify({ mode: theme, density, home: "quick" }));
        }, { theme, density });
        await open(app);
        if (values["comment-screenshots"] || values["rendering-screenshots"]) {
          await file(app, "Knowledge").click();
          const target = values["rendering-screenshots"] ? app.locator(".preview .glacier-callout")
            : app.getByRole("region", { name: "Comments", exact: true }).getByRole("button", { name: "example comment", exact: true });
          await target.waitFor();
          await target.scrollIntoViewIfNeeded();
          const v9 = await context.newPage();
          await v9.goto(`${url}v9.html?page=${mobile ? "mobile" : "desktop"}&surface=app&view=${mobile ? "Editor" : "Research"}&theme=${theme}&density=${density}`);
          await v9.evaluate(({ theme, density }) => Object.assign(document.documentElement.dataset, { theme, density }), { theme, density });
          const name = `${width}x${height}-${theme}-${density}-${values["rendering-screenshots"] ? "rendering" : "comments"}`;
          await noOverflow(app, name);
          await app.screenshot({ path: join(evidence, `${name}-app.png`), animations: "disabled" });
          await v9.screenshot({ path: join(evidence, `${name}-v9.png`), animations: "disabled" });
          await context.close();
          continue;
        }
        if (values["task-screenshots"]) {
          if (mobile) await app.getByRole("navigation", { name: "Main", exact: true }).getByRole("button", { name: "Tasks" }).click();
          else await app.locator(".tasks-open").click();
          await app.getByRole("region", { name: "Tasks", exact: true }).getByText("Review source", { exact: true }).waitFor();
          const v9 = await context.newPage();
          await v9.goto(`${url}v9.html?page=${mobile ? "mobile" : "desktop"}&surface=app&view=Tasks&theme=${theme}&density=${density}`);
          await v9.evaluate(({ theme, density }) => Object.assign(document.documentElement.dataset, { theme, density }), { theme, density });
          const name = `${width}x${height}-${theme}-${density}-tasks`;
          await noOverflow(app, "vault tasks");
          await app.screenshot({ path: join(evidence, `${name}-app.png`), animations: "disabled" });
          await v9.screenshot({ path: join(evidence, `${name}-v9.png`), animations: "disabled" });
          await context.close();
          continue;
        }
        if (values["graph-screenshots"]) {
          await app.locator(mobile ? ".phone-graph" : ".graph-open").click();
          await app.locator(".glacier-graph .graph-node").first().waitFor();
          const name = `${width}x${height}-${theme}-${density}-graph`;
          const v9 = await context.newPage();
          await v9.goto(`${url}v9.html?page=${mobile ? "mobile" : "desktop"}&surface=app&view=Graph&theme=${theme}&density=${density}`);
          await v9.evaluate(({ theme, density }) => Object.assign(document.documentElement.dataset, { theme, density }), { theme, density });
          await noOverflow(app, "vault graph");
          await app.screenshot({ path: join(evidence, `${name}-app.png`), animations: "disabled" });
          await v9.screenshot({ path: join(evidence, `${name}-v9.png`), animations: "disabled" });
          await context.close();
          continue;
        }
        if (values["base-screenshots"]) {
          await app.locator('nav[aria-label="Files"] button[title="Projects"]').click();
          await app.locator('[data-open-path="Projects/Projects overview.md"]').click();
          const embed = app.locator("[data-base-embed]");
          await embed.locator(".base-view").waitFor();
          const name = `${width}x${height}-${theme}-${density}`;
          const v9 = await context.newPage();
          await v9.goto(`${url}v9.html?page=${mobile ? "mobile" : "desktop"}&surface=app&view=${mobile ? "Editor" : "Research"}&theme=${theme}&density=${density}`);
          await v9.evaluate(({ theme, density }) => Object.assign(document.documentElement.dataset, { theme, density }), { theme, density });
          const example = v9.locator(".embedded-base").first();
          if (await example.count()) await example.scrollIntoViewIfNeeded();
          await app.screenshot({ path: join(evidence, `${name}-embed-app.png`), animations: "disabled" });
          await v9.screenshot({ path: join(evidence, `${name}-embed-v9.png`), animations: "disabled" });
          await embed.getByRole("button", { name: "Open Projects/Projects.base", exact: true }).click();
          await app.locator(".base-view").waitFor();
          await noOverflow(app, "standalone Base");
          await v9.goto(`${url}v9.html?page=${mobile ? "mobile" : "desktop"}&surface=app&view=Bases&theme=${theme}&density=${density}`);
          await v9.evaluate(({ theme, density }) => Object.assign(document.documentElement.dataset, { theme, density }), { theme, density });
          await app.screenshot({ path: join(evidence, `${name}-base-app.png`), animations: "disabled" });
          await v9.screenshot({ path: join(evidence, `${name}-base-v9.png`), animations: "disabled" });
          await context.close();
          continue;
        }
        if (values["grid-screenshots"]) {
          await file(app, "Mathematics").click();
          // The bar shows with the pointer over the table.
          await app.locator(".note-table").first().hover();
          await app.locator(".note-table").first().getByRole("button", { name: "Open in Grid", exact: true }).click();
          await app.getByRole("dialog", { name: "Table", exact: true }).waitFor();
          const name = `${width}x${height}-${theme}-${density}-grid`;
          await noOverflow(app, name);
          await app.screenshot({ path: join(evidence, `${name}-app.png`), animations: "disabled" });
          const v9 = await context.newPage();
          await v9.goto(`${url}v9.html?page=${mobile ? "mobile" : "desktop"}&surface=app&view=Grid&theme=${theme}&density=${density}`);
          await v9.evaluate(({ theme, density }) => Object.assign(document.documentElement.dataset, { theme, density }), { theme, density });
          await v9.screenshot({ path: join(evidence, `${name}-v9.png`), animations: "disabled" });
          await context.close();
          continue;
        }
        if (values["sheets-gaps-screenshots"]) {
          // Both gaps on one real production surface: the Base toolbar stays
          // on one row and the definition form shows the preserved group order.
          await app.locator('nav[aria-label="Files"] button[title="Definitions.base"]').click();
          await app.locator(".base-view").waitFor();
          const head = app.locator(".base-head");
          await head.waitFor();
          const spread = await head.evaluate((element) => {
            const centers = [...element.children]
              .filter((child) => !["none", "contents"].includes(getComputedStyle(child).display))
              .map((child) => { const box = child.getBoundingClientRect(); return box.top + box.height / 2; });
            return Math.max(...centers) - Math.min(...centers);
          });
          assert.ok(spread <= 2, `the Base toolbar spans ${spread}px vertically; expected one row`);
          const toolbar = `${width}x${height}-${theme}-${density}-toolbar`;
          await noOverflow(app, toolbar);
          await app.screenshot({ path: join(evidence, `${toolbar}-app.png`), animations: "disabled" });
          if (mobile) {
            await app.getByRole("button", { name: "Base options" }).click();
            await app.locator(".base-more-menu[data-open]").waitFor();
            const menu = await app.locator(".base-more-menu").evaluate((element) => ({
              top: element.getBoundingClientRect().top,
              headTop: element.parentElement.parentElement.getBoundingClientRect().top,
            }));
            assert.ok(menu.top >= menu.headTop, "the overflow menu must open below the toolbar");
            await app.screenshot({ path: join(evidence, `${toolbar}-menu-app.png`), animations: "disabled" });
          }
          // On a phone the definition button now lives in the open menu; on
          // desktop it stays inline. Both paths use the same accessible name.
          await app.getByRole("button", { name: "Edit view definition" }).click();
          const editor = app.locator(".base-definition");
          await editor.waitFor();
          for (let attempt = 0; attempt < 50; attempt += 1) {
            if ((await editor.locator(".base-chip").allTextContents()).some((text) => text.trim() === "status")) break;
            await new Promise((done) => setTimeout(done, 100));
          }
          assert.ok((await editor.locator(".base-chip").allTextContents()).some((text) => text.trim() === "status"),
            "the definition form shows the saved group order");
          const gapDefinition = `${width}x${height}-${theme}-${density}-definition`;
          await noOverflow(app, gapDefinition);
          await app.screenshot({ path: join(evidence, `${gapDefinition}-app.png`), animations: "disabled" });
          await context.close();
          continue;
        }
        if (values["sheets-screenshots"]) {
          // The production grid shows a formula's computed value; the draft
          // Grid view is the design reference for the same surface.
          await app.locator('nav[aria-label="Files"] button[title="Budget.csv"]').click();
          await app.locator(".sheet-grid").waitFor();
          const cell = app.locator('.sheet-formula-cell[title="=A2*B2"]');
          await cell.waitFor();
          assert.equal(await cell.textContent(), "6");
          const formula = `${width}x${height}-${theme}-${density}-formula`;
          await noOverflow(app, formula);
          await app.screenshot({ path: join(evidence, `${formula}-app.png`), animations: "disabled" });
          const v9 = await context.newPage();
          await v9.goto(`${url}v9.html?page=${mobile ? "mobile" : "desktop"}&surface=app&view=Grid&theme=${theme}&density=${density}`);
          await v9.evaluate(({ theme, density }) => Object.assign(document.documentElement.dataset, { theme, density }), { theme, density });
          await v9.screenshot({ path: join(evidence, `${formula}-v9.png`), animations: "disabled" });

          // The Bases definition editor is opened from a real `.base` file.
          // On a phone the explorer closes when a file opens, so go back first.
          if (mobile) await app.getByRole("button", { name: "Back", exact: true }).click();
          await app.locator('nav[aria-label="Files"] button[title="Definitions.base"]').click();
          await app.locator(".base-view").waitFor();
          await app.getByRole("button", { name: "Edit view definition" }).click();
          await app.locator(".base-definition").waitFor();
          const definitionName = `${width}x${height}-${theme}-${density}-definition`;
          await noOverflow(app, definitionName);
          await app.screenshot({ path: join(evidence, `${definitionName}-app.png`), animations: "disabled" });
          await v9.goto(`${url}v9.html?page=${mobile ? "mobile" : "desktop"}&surface=app&view=Bases&theme=${theme}&density=${density}`);
          await v9.evaluate(({ theme, density }) => Object.assign(document.documentElement.dataset, { theme, density }), { theme, density });
          await v9.screenshot({ path: join(evidence, `${definitionName}-v9.png`), animations: "disabled" });
          await context.close();
          continue;
        }
        if (!mobile) {
          await file(app, "Start here").click();
          await app.getByRole("tab", { name: "Start here", selected: true }).waitFor();
          await file(app, "Knowledge").click();
          await app.getByRole("tab", { name: "Knowledge", selected: true }).waitFor();
          await app.locator(".quick-open").click();
        }
        const state = mobile ? "home" : "quick-access";
        const name = `${width}x${height}-${theme}-${density}-${state}`;
        await noOverflow(app, name);
        await app.screenshot({ path: join(evidence, `${name}-app.png`), animations: "disabled" });
        const v9 = await context.newPage();
        await v9.goto(`${url}v9.html?page=${mobile ? "mobile" : "desktop"}&surface=app&view=${mobile ? "Home" : "Quick%20access"}&theme=${theme}&density=${density}`);
        await v9.evaluate(({ theme, density }) => Object.assign(document.documentElement.dataset, { theme, density }), { theme, density });
        await v9.screenshot({ path: join(evidence, `${name}-v9.png`), animations: "disabled" });
        if (!mobile) {
          await app.getByRole("tab", { name: "Knowledge", exact: true }).click();
          await app.locator(".doc .preview .unit").first().waitFor();
          await app.locator(".agent-toggle").click();
          await app.screenshot({ path: join(evidence, `${width}x${height}-${theme}-${density}-context-app.png`), animations: "disabled" });
          await v9.goto(`${url}v9.html?page=desktop&surface=app&view=Research&ai=open&theme=${theme}&density=${density}`);
          await v9.screenshot({ path: join(evidence, `${width}x${height}-${theme}-${density}-context-v9.png`), animations: "disabled" });
        } else {
          await file(app, "Start here").click();
          await app.locator(".phone-doc .preview .unit").first().waitFor();
          await app.screenshot({ path: join(evidence, `${width}x${height}-${theme}-${density}-note-app.png`), animations: "disabled" });
          await v9.goto(`${url}v9.html?page=mobile&surface=app&view=Editor&theme=${theme}&density=${density}`);
          await v9.evaluate(({ theme, density }) => Object.assign(document.documentElement.dataset, { theme, density }), { theme, density });
          await v9.screenshot({ path: join(evidence, `${width}x${height}-${theme}-${density}-note-v9.png`), animations: "disabled" });
        }
        await context.close();
      }
    }
  }
}

try {
  await cp(join(root, "scripts/fixtures/snowbox/vault"), temp, { recursive: true });
  if (values["sheets-screenshots"] || values["sheets-gaps-screenshots"]) {
    const budget = "Qty,Price,Total\r\n2,3,=A2*B2\r\n";
    const definition = `filters:\n  and:\n    - 'type == "Project"'\nviews:\n  - type: table\n    name: Projects\n    order:\n      - file.name\n    groupOrder:\n      - status\n`;
    files.push(["Budget.csv", Array.from(Buffer.from(budget, "utf8"))]);
    files.push(["Definitions.base", Array.from(Buffer.from(definition, "utf8"))]);
  }
  await collect(temp);
  // The sheet pass only needs the app and its seeded files; the full shell
  // focus walk is a separate check and its timing is unrelated to the grid.
  if (values["knowledge-race-probe"]) await checkKnowledgeRace();
  else {
    if (!values["sheets-screenshots"] && !values["sheets-gaps-screenshots"]) await checkDesktop();
    if (screenshots) await captureMatrix();
  }
  console.log("Snowbox workspace checks passed.");
} finally {
  await browser.close();
  server.close();
  await rm(temp, { recursive: true, force: true });
}