#!/usr/bin/env node
// Spacing as it is drawn: walks the app on a desktop and a phone, comfortable
// and compact, and checks that things of one kind have the same padding and
// that an icon stands on the line of its text.
//
//   node scripts/web_spacing_probe.mjs [--shots DIR] [--only desktop,phone-files,surfaces] [--measure]
import { exampleNotebook } from "./example_notes.mjs";
import { choosePhoneHome, homeMenu, openCreate, openScreen, toDock } from "./web_phone.mjs";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { shots: { type: "string" }, only: { type: "string" }, measure: { type: "boolean" } } });
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(new URL("../", import.meta.url).pathname);
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
if (values.shots) await mkdir(values.shots, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  if (!file.startsWith(`${dist}/`) || !(await stat(file).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const board = await readFile(join(root, "crates/pkm-core/tests/fixtures/canvas/project-board.canvas"), "utf8");
const today = new Date().toLocaleDateString("en-CA");
const files = {
  "Research/Knowledge systems.md": ["---", "tags: [pkm, systems]", "status: active", "due: 2027-01-08", "---", "# Knowledge systems", "",
    "> A note is a unit of thought, not a folder of files.", "", "A **knowledge system** keeps links and structure in the open.", "",
    "## Reading list", "", "- [[Sources/Zettelkasten]], the original method", "- [[Projects/Garden]], applied to a real one", "",
    "- [ ] Read the second chapter [priority:: high] [due:: 2027-01-04] #task", "- [ ] Return the book #task", "",
    "| Method | Strength |", "| --- | --- |", "| Zettelkasten | Links |", "| PARA | Folders |", "", "```js", "const links = notes.flatMap(readLinks);", "```", ""].join("\n"),
  "Sources/Zettelkasten.md": "# Zettelkasten\n\nSmall notes, dense links. Back to [[Research/Knowledge systems]].\n",
  "Projects/Garden.md": "# Garden\n#garden/plan\n\n- [ ] Order the seeds [due:: 2027-02-01] #task\n- [x] Measure the beds #task\n\nSee [[Research/Knowledge systems]].\n",
  "Inbox.md": "# Inbox\n\n- Look at the drainpipe\n- A longer thought about how the inbox shows captures that take more than one line on a phone\n",
  "Old plan.md": "# Old plan\n\nNothing here is needed.\n",
};

const wideNote = ["# Wide", "", "A paragraph long enough to run over the whole column, so that the edge of the text can be seen on both sides of the page when the writing column is set to full width. ".repeat(4), "",
  "## Table", "", "| Method | Strength | Where |", "| --- | --- | --- |", "| Zettelkasten | Links | Notes |", "", "> A quoted line.", "", "- [ ] A task #task", "", "```js", "const wide = true;", "```", ""].join("\n");

/** What stands wrong in the part of the page a person sees now. */
function inspect() {
  const seen = (node) => { const box = node.getBoundingClientRect(); const style = getComputedStyle(node);
    return box.width > 1 && box.height > 1 && style.visibility !== "hidden" && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth; };
  const name = (node) => `${node.tagName.toLowerCase()}${[...node.classList].map((one) => `.${one}`).join("")}`;
  const where = (node) => { const up = []; for (let at = node; at && up.length < 4 && at !== document.body; at = at.parentElement) up.unshift(name(at)); return up.join(" > "); };
  const skip = (node) => node.closest(".glacier-shell[inert], .canvas-view, .schemes, .artefact-frame, .excalidraw, .mermaid-picture, .tiptap .math");
  const pads = (node) => { const style = getComputedStyle(node); return [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map((one) => Math.round(parseFloat(one) * 10) / 10).join(" "); };
  const uneven = [];
  for (const node of document.querySelectorAll("button, summary, label, a, h2, h3, li, header, [role=menuitem], [role=tab]")) {
    if (!seen(node) || skip(node)) continue;
    const style = getComputedStyle(node);
    if (node.matches(".icobtn, .phone-icon") || !style.display.includes("flex") || style.flexDirection !== "row") continue;
    const icon = [...node.children].find((child) => child.matches("svg.icon") && seen(child));
    if (!icon) continue;
    // Every line box of the control's own text: one line means it can share the icon's line.
    const range = document.createRange();
    const texts = [...node.childNodes].filter((child) => (child.nodeType === 3 || !child.matches?.("svg, .icobtn, small, .count, .visually-hidden, .sr-only") && (child.nodeType === 3 || seen(child))) && child.textContent.trim());
    if (texts.length === 0) continue;
    const first = texts[0]; range.selectNodeContents(first.nodeType === 3 ? first : first); if (first.nodeType === 3) range.selectNode(first);
    const lines = [...range.getClientRects()].filter((box) => box.width > 0);
    if (!lines.length || new Set(lines.map((box) => Math.round(box.top / 8))).size > 1) continue;
    const text = range.getBoundingClientRect(), mark = icon.getBoundingClientRect();
    const off = Math.round(((text.top + text.bottom) / 2 - (mark.top + mark.bottom) / 2) * 10) / 10;
    if (Math.abs(off) > 1) uneven.push(`${where(node)} “${node.textContent.trim().slice(0, 30)}” ${off}px`);
  }
  // Icons beside each other in one bar stand on one line.
  for (const bar of document.querySelectorAll("header, footer, form, .document-actions, .doc-head, .ctx-head, .vault-row, .create-row, .phone-actions, .phone-top, .format-bar, .toolgroup, .explorer-head, .actions, .set-row, li")) {
    if (!seen(bar) || skip(bar) || !getComputedStyle(bar).display.includes("flex")) continue;
    const icons = [...bar.children].filter(seen).flatMap((child) => child.matches("svg.icon") ? [child]
      : child.matches(".icobtn, button") || child.querySelector(":scope > .icobtn, :scope > details > .icobtn, :scope > summary.icobtn")
        ? [...child.querySelectorAll("svg.icon")].slice(0, 1) : []).filter(seen).map((node) => ({ node, box: node.getBoundingClientRect() }));
    for (let at = 1; at < icons.length; at += 1) {
      const [one, two] = [icons[at - 1], icons[at]];
      const off = Math.round(((one.box.top + one.box.bottom) - (two.box.top + two.box.bottom)) * 5) / 10;
      if (Math.abs(off) > 1 && Math.abs(off) < 14 && one.box.right <= two.box.left + 1) uneven.push(`${where(bar)}: ${where(two.node)} stands ${off}px off the icon beside it`);
    }
  }
  for (const box of document.querySelectorAll("label input:is([type=checkbox], [type=radio])")) {
    if (!seen(box) || skip(box)) continue;
    const label = box.closest("label"), range = document.createRange();
    const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT, (node) => node.textContent.trim() && seen(node.parentElement) ? 1 : 3);
    const text = walker.nextNode(); if (!text) continue;
    range.selectNodeContents(text);
    const line = range.getClientRects()[0], mark = box.getBoundingClientRect();
    if (!line || line.left < mark.right - 1) continue;
    const off = Math.round(((line.top + line.bottom) - (mark.top + mark.bottom)) * 5) / 10, gap = Math.round(line.left - mark.right);
    if (Math.abs(off) > 1.5 || gap < 6) uneven.push(`${where(label)} “${text.textContent.trim().slice(0, 30)}” box ${off}px off, ${gap}px away`);
  }
  // A switch keeps its shape, and its knob the same distance from every edge.
  for (const box of document.querySelectorAll(".toggle")) {
    const knob = box.querySelector("i"); if (!knob || !seen(box) || skip(box)) continue;
    const out = box.getBoundingClientRect(), dot = knob.getBoundingClientRect(), on = box.getAttribute("aria-checked") === "true";
    const gaps = [dot.top - out.top, out.bottom - dot.bottom, on ? out.right - dot.right : dot.left - out.left].map((one) => Math.round(one * 10) / 10);
    if (Math.max(...gaps) - Math.min(...gaps) > 0.6) uneven.push(`${where(box)} knob ${gaps.join("/")}px from the edges, switch ${Math.round(out.width)}x${Math.round(out.height)}`);
  }
  // The buttons of a segmented control fill it: the same rim above, below and at both ends.
  for (const bar of document.querySelectorAll(".seg, .daily-switch")) {
    if (!seen(bar) || skip(bar)) continue;
    const inside = [...bar.children].filter(seen).map((one) => one.getBoundingClientRect()), out = bar.getBoundingClientRect();
    if (!inside.length || new Set(inside.map((one) => Math.round(one.top))).size > 1 || bar.scrollWidth > bar.clientWidth) continue;
    const gaps = [inside[0].left - out.left, inside[0].top - out.top, out.bottom - inside[0].bottom].map((one) => Math.round(one * 10) / 10);
    if (Math.max(...gaps) - Math.min(...gaps) > 0.6) uneven.push(`${where(bar)} rim ${gaps.join("/")}px (left/top/bottom)`);
  }
  // Controls that stand in one bar have one height, and the bar the same room at both ends.
  for (const bar of document.querySelectorAll(".graph-tools, .drawing-bar, .doc-head, .document-actions, .base-head, .tasks-top, .daily-top, .bv-top, .bv-tools, .set-control")) {
    if (!seen(bar) || skip(bar)) continue;
    const row = [...bar.querySelectorAll(":scope > :is(button, .seg, input, select, details > summary)")].filter((one) => seen(one) && !one.matches(".toggle, .link, .swatch")).map((node) => ({ node, box: node.getBoundingClientRect() }));
    for (let at = 1; at < row.length; at += 1) {
      const [one, two] = [row[at - 1], row[at]];
      if (one.box.right > two.box.left + 1) continue;
      const tall = Math.round((two.box.height - one.box.height) * 10) / 10, off = Math.round((two.box.top + two.box.bottom - one.box.top - one.box.bottom) * 5) / 10;
      // A finger needs the full target in both, so there the rim makes the segmented control taller.
      if (Math.abs(tall) > (matchMedia("(max-width: 820px)").matches ? 4 : 1) || Math.abs(off) > 1) uneven.push(`${where(two.node)} is ${tall}px taller and ${off}px off ${name(one.node)} beside it`);
    }
  }
  // No day of the strip is cut at its edge.
  for (const strip of document.querySelectorAll(".date-strip")) {
    const out = strip.getBoundingClientRect();
    for (const one of strip.children) { const box = one.getBoundingClientRect(), cut = Math.min(box.right, out.right) - Math.max(box.left, out.left);
      if (cut > 1 && cut < box.width - 1) uneven.push(`${where(one)} “${one.textContent}” is cut to ${Math.round(cut)}px`); }
  }
  const kinds = {
    bar: ".graph-tools, .drawing-bar, .base-head, .tasks-top, .daily-top, .bv-top, .doc-head", seg: ".seg", page: ".doc-scroll, .doc-inner", panel: ".graph-panel, .graph-legend, .graph-body",
    menu: "[role=menu], .bv-pop:not(.bv-sheet)", menuitem: "[role=menu] [role^=menuitem], .bv-item",
    dialog: "dialog[open], .note-sheet", card: ".set-card, .ai-row, .tcard, .bv-card, .device-list > li, .hearth-card, .welcome-card, .panel-section, .doc-empty",
    row: ".row, .switcher-list li, .trash-row", notice: ".banner, .notice, .sync-warning, .update-notice, .daily-problem, .sync-setup-note, .sync-setup-result",
    field: "input:not([type=checkbox], [type=radio], [type=range], [type=color], [type=hidden], [type=file]), select, textarea",
    button: "button:not(.row, .icobtn, [role^=menuitem], .link)", heading: "h1, h2, h3", header: "header, .doc-head",
  };
  const found = {};
  for (const [kind, selector] of Object.entries(kinds)) for (const node of document.querySelectorAll(selector)) {
    if (!seen(node) || skip(node)) continue;
    const box = node.getBoundingClientRect();
    const key = `${kind}  p[${pads(node)}] ${kind === "page" ? `x${Math.round(box.left)}–${Math.round(box.right)}` : `h${Math.round(box.height)}`} gap ${getComputedStyle(node).columnGap}`;
    (found[key] ??= new Set()).add(where(node).split(" > ").slice(-2).join(" > "));
  }
  return { uneven, wide: document.documentElement.scrollWidth - innerWidth, found: Object.fromEntries(Object.entries(found).map(([key, set]) => [key, [...set].slice(0, 6)])) };
}

const browser = await playwright.chromium.launch();
const only = values.only?.split(","), densities = ["comfortable", "compact"];
const failures = [], measured = new Map();
let looked = 0;

async function run({ device, width, height, part }) {
  let name = device;
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: "light", hasTouch: phone, isMobile: phone, reducedMotion: "reduce", deviceScaleFactor: values.shots ? 2 : 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(6_000);
  page.on("pageerror", (error) => failures.push(`${name}: page error ${error.message}`));
  await page.addInitScript((value) => localStorage.setItem("pkm-settings", JSON.stringify(value)), { density: "comfortable", mode: "light", home: ["files", "wide"].includes(part) ? "hearth" : "quick", welcomeSnow: false, hearthAmbient: false });
  // Each step is seen in both densities: the same page, measured twice.
  const look = async (label) => {
    for (const density of densities) {
      name = `${device}-${density}`;
      await page.evaluate((value) => { document.documentElement.dataset.density = value; }, density);
      await page.waitForTimeout(200);
      if (values.shots) await page.screenshot({ path: join(values.shots, `${label}--${name}.png`), animations: "disabled" });
      const { uneven, wide, found } = await page.evaluate(inspect);
      looked += 1;
      for (const one of uneven) failures.push(`${name} ${label}: not on one line: ${one}`);
      if (wide > 0) failures.push(`${name} ${label}: ${wide}px wider than the screen`);
      for (const [key, set] of Object.entries(found)) { const id = `${name} ${key}`, all = measured.get(id) ?? new Set(); set.forEach((one) => all.add(one)); measured.set(id, all); }
    }
  };
  const step = async (label, act) => {
    try { await act(); await look(label); }
    catch (error) { failures.push(`${name} ${label}: ${error.message.split("\n").slice(0, 3).join(" ")}`); if (values.shots) await page.screenshot({ path: join(values.shots, `failed-${label}--${name}.png`) }).catch(() => {}); }
  };
  const start = async () => {
    await page.goto(`${origin}/?store=opfs`);
    await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
    await page.locator(phone ? "nav.phone-dock" : ".side.panel").first().waitFor({ timeout: 20_000 });
  };
  try {
    if (part === "settings") {
      await page.goto(origin);
      await step("welcome", () => page.getByRole("button", { name: "New notebook" }).waitFor({ timeout: 20_000 }));
      await step("welcome-new", () => page.getByRole("button", { name: "New notebook" }).click());
    }
    await page.goto(`${origin}/?store=opfs`);
    await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
    await page.evaluate(async ([all, plan]) => {
      const encoder = new TextEncoder();
      for (const file of plan) await window.pkmSpike.store.put(file.path, encoder.encode(file.source));
      for (const [path, text] of Object.entries(all)) await window.pkmSpike.store.put(path, encoder.encode(text));
    }, [{ ...files, [`Daily/${today}.md`]: `# ${today}\n\nMorning walk.\n`,
      ...part === "wide" || part === "surfaces" ? { "Wide.md": wideNote, "Board.canvas": board } : {} }, part === "objects" ? await exampleNotebook(page, "2026-12-22") : []]);
    await start();
    if (part === "wide") {
      await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith("pkm-line-mode:")) localStorage.setItem(key, "full"); });
      await start();
      assert.equal(await page.evaluate(() => document.documentElement.dataset.lineMode), "full");
    }
    const escape = async () => { await page.keyboard.press("Escape"); await page.waitForTimeout(150); };
    await parts[part][phone ? "phone" : "desktop"]({ page, step, start, escape });
  } finally { await context.close(); }
}

async function settingsPages({ page, step }, nav, back) {
  const names = await nav.getByRole("button").evaluateAll((all) => all.map((one) => one.textContent.trim()).filter(Boolean));
  for (const one of names) {
    await step(`settings-${one.toLowerCase().replace(/\W+/g, "-")}`, async () => {
      await nav.getByRole("button", { name: one, exact: true }).click();
      await page.locator(".settings, .set-scroll").getByRole("heading", { name: one, exact: true, level: 2 }).first().waitFor();
    });
    await back();
  }
}
async function hearth({ page, step, escape }, open = async () => {}) {
  await open();
  await step("hearth-empty", () => page.locator(".hearth").waitFor());
  await step("hearth", async () => { await page.getByRole("button", { name: "Start with four cards" }).click(); await page.locator(".hearth-card").first().waitFor(); await page.waitForTimeout(1200); });
  await step("menu-card", () => page.locator(".hearth-card-actions > summary").first().click()); await escape();
  await step("menu-hearth", () => page.locator(".hearth").getByLabel("Hearth settings", { exact: true }).click());
  await step("dialog-library", () => page.locator(".hearth-options").getByRole("button", { name: "Add a card", exact: true }).click());
}

const openFile = async (page, path, phone) => { if (phone) await openScreen(page, "Explorer"); await page.locator(`[data-open-path="${path}"], [data-explorer-note="${path}"]`).first().click(); };
const graph = async (page, phone) => {
  if (phone) await openScreen(page, "Flake"); else await page.getByRole("navigation", { name: "Vault" }).getByRole("button", { name: "Flake", exact: true }).click();
  await page.locator(".graph-stage").waitFor(); await page.waitForTimeout(700);
};
const drawing = async (page, phone) => {
  await openFile(page, "Old plan.md", phone); await page.getByText("Nothing here is needed.").click();
  await page.keyboard.press("End"); await page.keyboard.press("Enter"); await page.keyboard.type("/drawing", { delay: 40 });
  await page.waitForTimeout(400); await page.keyboard.press("Enter");
  await page.locator(".drawing-canvas canvas.interactive").waitFor({ timeout: 20_000 }); await page.waitForTimeout(500);
};
async function surfaces({ page, step, start }, phone) {
  await step("graph", () => graph(page, phone));
  await step("graph-customize", () => page.locator(".graph-customize").click());
  await step("graph-customize-more", async () => { await page.locator(".graph-panel").evaluate((node) => { for (const one of node.querySelectorAll("details")) one.open = true; node.scrollTop = node.scrollHeight; }); });
  await start();
  if (!phone) await step("graph-local", async () => { await openFile(page, "Projects/Garden.md", phone).catch(async () => { await page.locator('nav[aria-label="Files"] button[title="Projects"]').click(); await openFile(page, "Projects/Garden.md", phone); }); await graph(page, phone); await page.locator(".graph-tools .seg button").nth(1).click(); await page.waitForTimeout(500); });
  await start();
  await step("canvas", async () => { await openFile(page, "Board.canvas", phone); await page.locator(".canvas-frame .canvas-node").first().waitFor({ timeout: 20_000 }); await page.waitForTimeout(400); });
  await start();
  await step("drawing", () => drawing(page, phone));
  if (!phone) await step("drawing-embed", () => page.locator("[data-drawing-back]").click());
}
async function wide({ page, step, start }, phone) {
  await step("wide-hearth", async () => { if (phone) await choosePhoneHome(page, "Hearth"); await page.getByRole("button", { name: "Start with four cards" }).click(); await page.waitForTimeout(1200); });
  await start();
  await step("wide-note", async () => { await openFile(page, "Wide.md", phone); await page.locator(".preview").first().waitFor(); await page.waitForTimeout(500); });
  for (const [screen, button] of [["Tasks", ".tasks-open"], ["Daily", ".daily-open"], ["Inbox", ".inbox-open"]]) {
    await start();
    await step(`wide-${screen.toLowerCase()}`, async () => { if (phone) await openScreen(page, screen); else await page.locator(`.side ${button}`).first().click(); await page.waitForTimeout(700); });
  }
  await start(); await step("wide-graph", () => graph(page, phone));
  await start(); await step("wide-canvas", async () => { await openFile(page, "Board.canvas", phone); await page.locator(".canvas-frame .canvas-node").first().waitFor({ timeout: 20_000 }); await page.waitForTimeout(400); });
  await start(); await step("wide-drawing", () => drawing(page, phone));
}

const parts = {
  files: {
    async desktop(all) {
      const { page, step, start, escape } = all;
      await hearth(all); await start();
      const folder = page.locator('nav[aria-label="Files"] button[title="Research"]');
      await step("note", async () => { await folder.click(); await page.locator('[data-open-path="Research/Knowledge systems.md"]').first().click(); await page.locator(".preview").first().waitFor(); await page.waitForTimeout(600); });
      await step("menu-file", () => folder.click({ button: "right" }));
      await step("dialog-rename", () => page.locator(".app-context-menu").getByRole("menuitem", { name: /^Rename/ }).first().click()); await escape();
      await step("menu-new", () => page.locator("[data-explorer-new]").click()); await escape();
      await step("menu-tab", () => page.locator(".workspace-tab").last().click({ button: "right" })); await escape();
      await step("menu-note", () => page.locator(".document-actions summary").click());
      await start(); await folder.click(); await page.locator('[data-open-path="Research/Knowledge systems.md"]').first().click(); await page.locator(".preview").first().waitFor();
      await step("menu-insert", () => page.locator(".format-bar").getByRole("button", { name: "Insert", exact: true }).click()); await escape();
      await step("menu-table", () => page.locator(".u-table td, .table-body td").first().click({ button: "right" })); await escape();
      await step("menu-panel", () => page.locator(".ctx-head button").first().click());
      await start();
      await step("tags", () => page.locator('[data-explorer-mode="tags"]').click());
      await step("trash", () => page.locator(".sidebar-shortcuts").getByRole("button", { name: /Trash/ }).click());
      await step("search", async () => { await page.locator(".create-row .icobtn").last().click(); await page.waitForTimeout(400); });
    },
    async phone(all) {
      const { page, step, start } = all;
      await hearth(all, () => choosePhoneHome(page, "Hearth")); await start();
      await step("explorer", () => openScreen(page, "Explorer"));
      await step("note", async () => { await page.locator('nav[aria-label="Files"] button[title="Research"]').click();
        await page.locator('[data-open-path="Research/Knowledge systems.md"]').first().click(); await page.locator(".preview").first().waitFor(); await page.waitForTimeout(500); });
      await step("menu-note", () => page.locator(".phone-top, .phone-doc").getByRole("button", { name: "More", exact: true }).first().click());
    },
  },
  objects: {
    async desktop({ page, step, start, escape }) {
      const side = page.getByRole("navigation", { name: "Vault" });
      await step("quick-access", async () => {});
      await step("quick-switcher", async () => { await page.keyboard.press("Control+k"); await page.keyboard.type("gar"); await page.waitForTimeout(400); }); await escape();
      await step("type-overview", async () => { await page.locator('[data-object-row="type:Person"]').click(); await page.locator(".bv-top").waitFor(); });
      await step("menu-base-filter", () => page.locator(".bv-tools > button").first().click()); await escape();
      await step("menu-base-properties", () => page.locator(".bv-tools > button").nth(3).click()); await escape();
      await step("dialog-type", () => page.getByRole("button", { name: "Edit type" }).click()); await start();
      await step("menu-new-object", () => page.locator(".new-object-split button").last().click());
      await start();
      await step("tasks", async () => { await side.locator(".tasks-open").click(); await page.locator(".tasks-view .trow").first().waitFor(); });
      await step("menu-task", () => page.locator(".trow .icobtn").first().click()); await escape();
      await step("tasks-board", () => page.locator(".tasks-modes button").nth(1).click());
      await step("inbox", async () => { await side.locator(".inbox-open").click(); await page.locator(".inbox-row").first().waitFor(); });
      await step("daily", async () => { await side.locator(".daily-open").first().click(); await page.locator(".daily-top").waitFor(); await page.waitForTimeout(400); });
      await step("dialog-task", () => page.locator(".daily-new-task").click()); await escape();
      await step("graph", async () => { await side.getByRole("button", { name: "Flake", exact: true }).click(); await page.waitForTimeout(700); });
    },
    async phone({ page, step, start }) {
      await step("quick-access", () => openScreen(page, "Home"));
      await step("menu-home", () => page.locator(".phone-tab").getByRole("button", { name: "More", exact: true }).click());
      await start();
      await step("menu-create", () => openCreate(page));
      await start();
      for (const screen of ["Tasks", "Daily", "Objects", "Inbox", "Flake"]) await step(screen.toLowerCase(), async () => { await openScreen(page, screen); await page.waitForTimeout(500); });
      await start();
      await step("type-overview", async () => { await page.locator("nav.phone-dock").getByRole("button", { name: /^Objects/ }).waitFor(); await openScreen(page, "Objects"); await page.locator('[data-object-row="type:Person"]').click(); await page.waitForTimeout(500); });
      await start();
      await step("search", async () => { await openScreen(page, "Home"); await page.locator(".phone-find").click(); await page.waitForTimeout(400); });
    },
  },
  surfaces: { desktop: (all) => surfaces(all, false), phone: (all) => surfaces(all, true) },
  wide: { desktop: (all) => wide(all, false), phone: (all) => wide(all, true) },
  settings: {
    async desktop(all) {
      await all.page.getByRole("button", { name: "Settings", exact: true }).first().click();
      await settingsPages(all, all.page.getByRole("navigation", { name: "Settings sections" }), async () => {});
    },
    async phone(all) {
      const { page, step } = all;
      await toDock(page); await homeMenu(page, "Settings");
      const box = page.getByRole("dialog", { name: "Settings", exact: true });
      await step("settings-list", () => box.waitFor());
      await settingsPages(all, box.getByRole("navigation", { name: "Settings sections" }), () => box.getByRole("button", { name: "Back to settings sections" }).click().catch(() => {}));
    },
  },
};

try {
  const jobs = ["surfaces", "wide", "files", "objects", "settings"].flatMap((part) => [
    { device: "desktop", width: part === "wide" ? 1920 : 1440, height: part === "wide" ? 1080 : 900, part }, { device: "phone", width: 412, height: 915, part }])
    .filter((job) => !only || only.some((one) => one === job.device || one === job.part || one === `${job.device}-${job.part}`));
  await Promise.all(Array.from({ length: 4 }, async () => { for (let job; (job = jobs.shift());) await run(job); }));
  if (values.measure) for (const key of [...measured.keys()].sort()) console.log(key, " ", [...measured.get(key)].slice(0, 8).join(" | "));
  assert.deepEqual([...new Set(failures)], []);
  console.log(`spacing: ${looked} screens, every icon on the line of its text`);
} finally {
  await browser.close();
  server.close();
}
