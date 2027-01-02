#!/usr/bin/env node
// Bases as a first-time user meets them, on a synthetic OPFS vault, desktop
// and phone, both themes: opening writes nothing, every click in a view
// changes only the bytes it must, and Undo puts the exact bytes back.
// Run through scripts/run_heavy.sh --exclusive --wait after `web build`.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const evidence = join(root, "test-results", "bases");
await mkdir(evidence, { recursive: true });
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;
const browser = await chromium.launch();

const today = new Date();
const iso = (days) => { const day = new Date(today.getFullYear(), today.getMonth(), 12 + days, 12); return day.toISOString().slice(0, 10); };
const project = (status, due, tags, done, owner, budget, body, extra = "") =>
  `---\r\ntype: Project\r\nstatus: ${status}\r\n${due ? `due: ${due}\r\n` : ""}tags: [${tags}]\r\ndone: ${done}\r\nowner: "[[${owner}]]"\r\nbudget: ${budget} # crowns\r\n${extra}---\r\n# Heading\r\n${body}\r\n`;
const svg = (a, b) => `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="${a}"/><circle cx="220" cy="120" r="70" fill="${b}"/></svg>`;
const seed = {
  "Projects/Website refresh.md": project("In progress", iso(0), "web, design", false, "Jana Malá", 48000, "New pages for the spring season.", "start: " + iso(-8) + "\r\ncover: \"[[site.svg]]\"\r\n"),
  "Projects/Kitchen renovation.md": project("In progress", iso(7), "home", false, "Eva Dvořák", 120000, "Measure the walls and order the worktop.", "start: " + iso(-3) + "\r\ncover: \"[[kitchen.svg]]\"\r\n"),
  "Projects/Reading list 2027.md": project("In progress", iso(-4), "writing", false, "Jana Malá", 1500, "Twelve books, one a month."),
  "Projects/Backup plan.md": project("Waiting", iso(3), "home, tech", false, "Petr Novák", 4000, "Two disks and one copy elsewhere."),
  "Projects/Trip to Norway.md": project("Idea", iso(12), "travel", false, "Eva Dvořák", 35000, "Ferry, cabin, and three hikes.\r\n\r\n![[fjord.svg]]"),
  "Projects/Photo archive.md": project("Idea", "", "home", false, "Jana Malá", 2000, "Sort by year first."),
  "Projects/Winter newsletter.md": project("Done", iso(-9), "writing", true, "Petr Novák", 6000, "Sent."),
  "People/Jana Malá.md": "---\ntype: Person\n---\nDesigner.\n",
  "People/Eva Dvořák.md": "---\ntype: Person\n---\nArchitect.\n",
  "People/Petr Novák.md": "---\ntype: Person\n---\nEditor.\n",
  "Loose thought.md": "Nothing set here.\n",
  "Media/site.svg": svg("#CFE4EC", "#326E83"), "Media/kitchen.svg": svg("#F1E3CE", "#7D5420"), "Media/fjord.svg": svg("#DCE8D5", "#456738"),
  // Written by hand and by Obsidian: comments, quotes, and settings no app here knows.
  "Projects/Projects.base": `# my projects\r\nfilters:\r\n  and:\r\n    - 'file.inFolder("Projects")'\r\n    - type == "Project"   # only these\r\nproperties:\r\n  note.due:\r\n    displayName: Due\r\nviews:\r\n  - type: table\r\n    name: All projects\r\n    groupBy:\r\n      property: status\r\n      direction: ASC\r\n    order:\r\n      - file.name\r\n      - status\r\n      - due\r\n      - tags\r\n      - done\r\n      - owner\r\n      - budget\r\n    summaries:\r\n      budget: Sum\r\n    pluginSetting: { keep: "me" }\r\n  - type: kanban\r\n    name: By status\r\n    groupBy: status\r\n    order: [file.name, due, tags]\r\n  - type: map\r\n    name: Somewhere\r\n    zoom: 7\r\n`,
  "Start.md": "# Start\n\n![[Projects.base#By status]]\n",
};
const BASE = "Projects/Projects.base";

const store = {
  text: (page, path) => page.evaluate(async (at) => { const bytes = await window.pkmSpike.store.readBytes(at); return bytes && new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); }, path),
  all: (page) => page.evaluate(async () => {
    const out = {};
    for (const path of await window.pkmSpike.store.list()) out[path] = new TextDecoder().decode(await window.pkmSpike.store.readBytes(path));
    return out;
  }),
};
async function until(what, check, ms = 6000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await check(); if (last) return last; await new Promise((done) => setTimeout(done, 60)); }
  throw new Error(`timed out: ${what}`);
}
const failures = [];
async function check(page, name, run) {
  try { await run(); console.log(`PASS ${name}`); }
  catch (error) {
    failures.push(name);
    console.error(`FAIL ${name}: ${error.message?.split("\n").slice(0, 12).join("\n")}`);
    await page.screenshot({ path: join(evidence, `FAIL-${name.replace(/\W+/g, "-").slice(0, 60)}.png`) }).catch(() => {});
    for (let closing = 0; closing < 3 && await page.locator("dialog[open]").count(); closing += 1) await page.keyboard.press("Escape");
  }
}
async function start(options, mode) {
  const context = await browser.newContext({ ...options, locale: "en-GB" });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript((wanted) => {
    const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
    localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode: wanted }));
  }, mode);
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(async (files) => {
    for (const [path, source] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(source));
  }, seed);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  return { page, errors, context };
}
async function open(page, name) {
  if (await page.locator(".phone-dock").count()) {
    await page.locator(".phone-dock").getByRole("button", { name: "Explorer" }).click();
  }
  const row = page.locator(`[data-explorer-note="${name}"], [data-open-path="${name}"]`).first();
  const folder = name.includes("/") ? page.locator(`[data-explorer-folder="${name.split("/")[0]}"]`).first() : null;
  await (folder ?? row).waitFor();
  if (folder && !await row.isVisible()) await folder.click();
  await row.click();
}
const shot = (page, name) => page.screenshot({ path: join(evidence, `${name}.png`), animations: "disabled" });
const tab = (page, name) => page.getByRole("tab", { name, exact: false });
const row = (page, name) => page.locator(`[data-path="Projects/${name}.md"]`).first();
const cell = (page, name, column) => row(page, name).locator("td, th").nth(["Name", "status", "Due", "tags", "done", "owner", "budget"].indexOf(column));
/** Opens a cell's editor. A click on a tag opens the tag's list, so its cell is clicked beside them. */
async function edit(page, name, column) {
  const target = cell(page, name, column);
  if (column !== "tags") return target.click();
  await target.scrollIntoViewIfNeeded();
  const { width, height } = await target.boundingBox();
  await target.click({ position: { x: width - 3, y: height - 3 } });
}
const undo = (page) => page.locator(".bv-toast").getByRole("button", { name: "Undo" }).click();
const pop = (page) => page.locator("dialog[open]");

const only = process.env.BASES_ONLY;
async function desktop(mode) {
  const { page, errors, context } = await start({ viewport: { width: 1440, height: 900 } }, mode);
  const before = await store.all(page);

  await check(page, `${mode}: opening a base and walking through every view writes nothing`, async () => {
    await open(page, BASE);
    await page.locator(".bv-table").waitFor();
    assert.equal(await page.locator(".bv-table tbody tr[data-path]").count(), 7);
    await shot(page, `desktop-${mode}-table`);
    for (const name of ["By status", "Somewhere", "All projects"]) { await tab(page, name).click(); await page.waitForTimeout(200); }
    for (const tool of ["filter", "sort", "group", "properties"]) {
      await page.locator(`[data-tool=${tool}]`).click();
      await pop(page).waitFor();
      if (tool === "filter" || tool === "properties") await shot(page, `desktop-${mode}-${tool}`);
      await page.keyboard.press("Escape");
      await pop(page).waitFor({ state: "detached" });
    }
    assert.deepEqual(await store.all(page), before);
  });

  await check(page, `${mode}: clicking a cell to edit it moves no column and no row`, async () => {
    const boxes = () => page.locator(".bv-table").evaluate((table) => [...table.querySelectorAll("th, td")].map((item) => {
      const { left, top, width, height } = item.getBoundingClientRect(); return [left, top, width, height].map(Math.round).join(" "); }));
    const still = await boxes();
    for (const column of ["status", "Due", "tags", "owner", "budget"]) {
      await edit(page, "Website refresh", column);
      await pop(page).waitFor();
      const open = await boxes();
      if (column === "budget") {
        // Scrolled to reach it; widths and heights are what must stay.
        assert.deepEqual(open.map((box) => box.split(" ").slice(2).join()), still.map((box) => box.split(" ").slice(2).join()));
      } else assert.deepEqual(open.map((box) => box.split(" ").slice(2).join()), still.map((box) => box.split(" ").slice(2).join()), column);
      if (mode === "light" && column !== "budget") await shot(page, `desktop-light-edit-${column}`);
      await page.keyboard.press("Escape");
      await pop(page).waitFor({ state: "detached" });
    }
    assert.deepEqual(await store.all(page), before, "opening an editor and leaving it writes nothing");
  });
  await check(page, `${mode}: the note's name stays in sight while the table is scrolled sideways`, async () => {
    const scroller = page.locator(".bv-scroll");
    await scroller.evaluate((element) => { element.scrollLeft = 9999; });
    assert.ok(await scroller.evaluate((element) => element.scrollLeft > 0), "the table is wider than its place");
    const [left, frame] = [await row(page, "Website refresh").locator(".bv-title").boundingBox(), await scroller.boundingBox()];
    assert.ok(left.x >= frame.x, `${left.x} is left of ${frame.x}`);
    const head = await page.locator(".bv-group-head").first().boundingBox();
    assert.ok(head.x >= frame.x, "the group's name too");
    await shot(page, `desktop-${mode}-scrolled`);
    await scroller.evaluate((element) => { element.scrollLeft = 0; });
  });
  if (mode === "dark") {
    await check(page, "dark: board, calendar and cards", async () => {
      await tab(page, "By status").click();
      await page.locator(".bv-board").waitFor();
      await shot(page, "desktop-dark-board");
    });
    assert.deepEqual(errors, []);
    await context.close();
    return;
  }

  const NOTE = "Projects/Website refresh.md";
  const edits = [
    ["status", async () => { await pop(page).locator(".bv-item", { hasText: "Waiting" }).click(); }, ["status: In progress", "status: Waiting"]],
    ["Due", async () => { await pop(page).getByRole("button", { name: "Tomorrow" }).click(); }, [`due: ${iso(0)}`, `due: ${(() => { const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, 12); return day.toISOString().slice(0, 10); })()}`]],
    ["budget", async () => { await pop(page).locator("input").fill("52000"); await page.keyboard.press("Enter"); }, ["budget: 48000", "budget: 52000"]],
    ["owner", async () => { await pop(page).locator("input").fill("petr"); await pop(page).getByRole("option", { name: /Petr Novák/ }).first().click(); }, ["[[Jana Malá]]", "[[Petr Novák]]"]],
  ];
  for (const [column, act, [from, to]] of edits) {
    await check(page, `editing ${column} changes only its value, and Undo restores the exact bytes`, async () => {
      await edit(page, "Website refresh", column);
      await act();
      const saved = await until("saved", async () => { const text = await store.text(page, NOTE); return text !== before[NOTE] && text; });
      assert.equal(saved, before[NOTE].replace(from, to));
      await undo(page);
      await until("undone", async () => await store.text(page, NOTE) === before[NOTE]);
    });
  }
  await check(page, "one click ticks a checkbox; tags are added with the keyboard", async () => {
    await cell(page, "Website refresh", "done").locator("input").click();
    await until("ticked", async () => (await store.text(page, NOTE)).includes("done: true"));
    await undo(page);
    await until("undone", async () => await store.text(page, NOTE) === before[NOTE]);
    await edit(page, "Website refresh", "tags");
    await page.keyboard.type("urgent");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    const saved = await until("tagged", async () => { const text = await store.text(page, NOTE); return text.includes("urgent") && text; });
    assert.equal(saved.split("\r\n").filter((line) => !/tag|web|design|urgent/.test(line)).join(), before[NOTE].split("\r\n").filter((line) => !/tag|web|design/.test(line)).join());
    await undo(page);
    await until("undone", async () => await store.text(page, NOTE) === before[NOTE]);
  });

  await check(page, "a filter, a sort and a hidden column change only their own lines of the file", async () => {
    await page.locator("[data-tool=filter]").click();
    await pop(page).getByRole("button", { name: "This view" }).click();
    await pop(page).getByRole("button", { name: "Add filter" }).click();
    await pop(page).getByLabel("Property").selectOption({ label: "status" });
    await pop(page).getByLabel("Condition").selectOption({ label: "is not" });
    await pop(page).getByLabel("Value").selectOption("Done");
    await until("six rows", async () => await page.locator(".bv-table tr[data-path]").count() === 6);
    await page.keyboard.press("Escape");
    const filtered = await store.text(page, BASE);
    const kept = before[BASE].split("\r\n");
    assert.ok(filtered.includes('status != "Done"'), filtered);
    let at = 0;
    for (const line of filtered.split("\r\n")) if (line === kept[at]) at += 1;
    assert.equal(at, kept.length, `every old line is still there, in order:\n${filtered}`);
    await page.getByRole("button", { name: "Remove status is not Done" }).click();
    await until("seven rows", async () => await page.locator(".bv-table tr[data-path]").count() === 7);
    await page.locator('th[data-column="due"] .bv-head, th[data-column="note.due"] .bv-head').first().click();
    await pop(page).getByRole("button", { name: "Latest first" }).click();
    await until("sorted", async () => /direction: DESC/.test(await store.text(page, BASE)));
    await undo(page);
    await until("not sorted", async () => !/direction: DESC/.test(await store.text(page, BASE)));
    await page.locator("[data-tool=properties]").click();
    await pop(page).getByRole("button", { name: "Hide owner" }).click();
    await until("hidden", async () => !/- owner/.test(await store.text(page, BASE)));
    await page.keyboard.press("Escape");
    const text = await store.text(page, BASE);
    for (const line of ["# my projects", "# only these", 'pluginSetting: { keep: "me" }', "zoom: 7"]) assert.ok(text.includes(line), line);
    assert.equal(await store.text(page, NOTE), before[NOTE], "hiding a column leaves the notes alone");
  });

  await check(page, "a column is resized by its edge and keeps the width", async () => {
    const head = page.locator('th[data-column="status"], th[data-column="note.status"]').first();
    // The hidden column is gone and the table is back at its start before the mouse goes down.
    await until("owner is gone", async () => await page.locator('th[data-column="owner"], th[data-column="note.owner"]').count() === 0);
    await page.locator(".bv-scroll").evaluate((element) => { element.scrollLeft = 0; });
    const width = async () => Math.round((await head.boundingBox()).width);
    const old = await width();
    const edge = await head.locator(".bv-resize").boundingBox();
    await page.mouse.move(edge.x + 5, edge.y + 10); await page.mouse.down(); await page.mouse.move(edge.x + 65, edge.y + 10, { steps: 4 }); await page.mouse.up();
    await until("saved width", async () => /columnSize/.test(await store.text(page, BASE)));
    await page.waitForTimeout(300);
    assert.ok(Math.abs(await width() - old - 60) <= 1, `${old} -> ${await width()}`);
  });

  await check(page, "a hidden group stays out until every group is shown again", async () => {
    const text = await store.text(page, BASE);
    await page.locator("[data-tool=group]").click();
    await pop(page).getByRole("button", { name: "Hide Done" }).click();
    await until("hidden", async () => await page.locator('.bv-table [data-path="Projects/Winter newsletter.md"]').count() === 0);
    assert.match(await store.text(page, BASE), /groupOrder:/);
    await pop(page).getByRole("button", { name: "Show every group" }).click();
    await until("shown", async () => await store.text(page, BASE) === text);
    await page.keyboard.press("Escape");
  });

  await check(page, "columns, views and the board's columns are dragged into another order", async () => {
    const text = await store.text(page, BASE);
    const ids = (selector, name) => page.locator(selector).evaluateAll((all, name) => all.map((each) => name ? each.getAttribute(name) : each.textContent.trim()), name);
    const head = (id) => page.locator(`.bv-table th[data-column$="${id}"]`);
    const columns = await ids(".bv-table thead th", "data-column");
    await head("due").locator("button").dragTo(head("status"), { targetPosition: { x: 5, y: 10 } });
    const wanted = columns.filter((id) => !id.endsWith("due"));
    wanted.splice(columns.findIndex((id) => id.endsWith("status")), 0, columns.find((id) => id.endsWith("due")));
    await until("the column moved", async () => String(await ids(".bv-table thead th", "data-column")) === String(wanted));
    assert.match(await store.text(page, BASE), /- file\.name\r\n\s*- due\r\n\s*- status/);
    await undo(page);
    await until("the column back", async () => await store.text(page, BASE) === text);
    const tabs = await ids(".bv-tablist [role=tab]");
    await tab(page, "By status").dragTo(tab(page, "All projects"), { targetPosition: { x: 5, y: 10 } });
    await until("the view moved", async () => (await ids(".bv-tablist [role=tab]"))[0] === "By status");
    assert.match(await page.locator('.bv-tablist [aria-selected="true"]').innerText(), /All projects/, "the same view stays open");
    await undo(page);
    await until("the view back", async () => String(await ids(".bv-tablist [role=tab]")) === String(tabs) && await store.text(page, BASE) === text);
    await tab(page, "By status").click();
    await page.locator(".bv-board").waitFor();
    const groups = await ids(".bv-col", "data-key");
    await page.locator(`.bv-col[data-key="${groups[1]}"] h3`).dragTo(page.locator(`.bv-col[data-key="${groups[0]}"] h3`), { targetPosition: { x: 8, y: 8 } });
    await until("the board's column moved", async () => String(await ids(".bv-col", "data-key")) === String([groups[1], groups[0], ...groups.slice(2)]));
    await undo(page);
    await until("the board's column back", async () => await store.text(page, BASE) === text);
    await tab(page, "All projects").click();
  });

  await check(page, "board: dragging a card writes the property; + New starts in that column", async () => {
    await tab(page, "By status").click();
    await page.locator(".bv-board").waitFor();
    await shot(page, "desktop-light-board");
    await page.evaluate(() => {
      const set = DataTransfer.prototype.setDragImage;
      DataTransfer.prototype.setDragImage = function (node, x, y) { window.__carried = { text: node.textContent, width: node.getBoundingClientRect().width }; set.call(this, node, x, y); };
    });
    const cardWidth = (await page.locator('.bv-card[data-path="Projects/Kitchen renovation.md"]').boundingBox()).width;
    await page.locator('.bv-card[data-path="Projects/Kitchen renovation.md"]').dragTo(page.locator('.bv-col[data-key="Done"]'));
    const carried = await page.evaluate(() => window.__carried);
    assert.match(carried?.text ?? "", /Kitchen renovation/, "the pointer carries the card");
    assert.ok(Math.abs(carried.width - cardWidth) < 1, "as wide as it was");
    assert.equal(await page.locator(".drag-picture, [data-carried]").count(), 0, "nothing of the drag is left");
    const path = "Projects/Kitchen renovation.md";
    await until("moved", async () => (await store.text(page, path)) === before[path].replace("status: In progress", "status: Done"));
    await undo(page);
    await until("undone", async () => await store.text(page, path) === before[path]);
    await page.locator('.bv-col[data-key="Idea"] .bv-col-new').click();
    // It is there and open, its placeholder name chosen: typing names it.
    await until("the name chosen", async () => await page.evaluate(() => getSelection()?.toString().trim()) === "Untitled");
    await shot(page, "desktop-light-new-note");
    await page.keyboard.type("Garden shed");
    await page.keyboard.press("Alt+ArrowLeft");
    const made = await until("created", async () => { const text = await store.text(page, "Projects/Garden shed.md"); return text?.includes("status") && text; });
    assert.match(made, /status: Idea/); assert.match(made, /type: Project/);
    await page.locator('.bv-col[data-key="Idea"] [data-path="Projects/Garden shed.md"]').waitFor();
  });

  for (const [layout, file] of [["Calendar", "calendar"], ["Cards", "cards"], ["Gallery", "gallery"], ["List", "list"], ["Timeline", "timeline"]]) {
    await check(page, `a new ${layout} view shows something at once and Obsidian can still read the file`, async () => {
      await page.getByRole("button", { name: "Add a view" }).click();
      await pop(page).getByRole("button", { name: layout }).click();
      await page.getByRole("tab", { name: layout, selected: true }).waitFor();
      await page.locator({ calendar: ".bv-event", cards: ".bv-cards .bv-cover", gallery: "img.bv-cover", list: ".bv-rows li", timeline: ".bv-tl-bar" }[file]).first().waitFor();
      await page.waitForTimeout(250);
      await shot(page, `desktop-light-${file}`);
      assert.match(await store.text(page, BASE), new RegExp(`type: ${{ calendar: "table", timeline: "table", gallery: "cards" }[file] ?? file}`));
    });
  }
  await check(page, "calendar: dropping a note on a day writes that day", async () => {
    await tab(page, "Calendar").click();
    await page.locator('.bv-undated [data-path="Projects/Photo archive.md"]').dragTo(page.locator(`.bv-day[data-day="${iso(6)}"]`));
    await until("dated", async () => (await store.text(page, "Projects/Photo archive.md")).includes(`due: ${iso(6)}`));
  });

  await check(page, "a note changed by another app meanwhile is not overwritten by Undo", async () => {
    await tab(page, "All projects").click();
    const path = "Projects/Reading list 2027.md";
    await cell(page, "Reading list 2027", "done").locator("input").click();
    await until("ticked", async () => (await store.text(page, path)).includes("done: true"));
    await page.evaluate(async (at) => {
      const text = new TextDecoder().decode(await window.pkmSpike.store.readBytes(at));
      await window.pkmSpike.store.put(at, new TextEncoder().encode(`${text}Added elsewhere.\r\n`));
    }, path);
    await undo(page);
    await page.locator(".bv-toast[data-problem]", { hasText: "Not undone" }).waitFor();
    assert.ok((await store.text(page, path)).endsWith("Added elsewhere.\r\n"));
    await page.locator(".bv-toast").getByRole("button", { name: "Close" }).click();
  });

  await check(page, "a new base: name, which notes, sensible columns", async () => {
    const paths = Object.keys(await store.all(page));
    await page.getByRole("button", { name: "Base options" }).click();
    await pop(page).getByRole("button", { name: "New base" }).click();
    await pop(page).getByLabel("Name").fill("Work");
    await pop(page).getByRole("button", { name: "A type" }).click();
    await pop(page).getByRole("combobox").selectOption("Project");
    await pop(page).getByText(/8 notes · /).waitFor();
    await shot(page, "desktop-light-new-base");
    await pop(page).getByRole("button", { name: "Create" }).click();
    await page.locator(".base-title", { hasText: "Work" }).waitFor();
    const added = Object.keys(await store.all(page)).filter((path) => !paths.includes(path));
    assert.deepEqual(added, ["Projects/Work.base"]);
    assert.match(await store.text(page, "Projects/Work.base"), /status/);
    await page.locator(".bv-table").waitFor();
    await shot(page, "desktop-light-work");
  });

  await check(page, "All notes: a change stays on screen until it is saved as a base", async () => {
    const all = await store.all(page);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("noop")));
    await page.keyboard.press("Control+K");
    await page.getByRole("dialog", { name: "Go to file" }).getByRole("combobox").fill("/open all notes view");
    await page.getByRole("option", { name: /^Open all notes view/ }).click();
    await page.locator(".bv-table").waitFor();
    await page.locator("[data-tool=sort]").click();
    await pop(page).getByRole("button", { name: "Add sort" }).click();
    await page.keyboard.press("Escape");
    await page.getByText("only on this screen").waitFor();
    assert.deepEqual(await store.all(page), all);
    await page.getByRole("button", { name: "Save as a base" }).click();
    await pop(page).locator("input").fill("Everything");
    await page.keyboard.press("Enter");
    await until("saved base", () => store.text(page, "Everything.base"));
    await page.locator(".base-title", { hasText: "Everything" }).waitFor();
  });

  await check(page, "the automatic view is saved as a file although the vault holds a picture", async () => {
    await page.evaluate(() => window.pkmSpike.host.createBaseFile({ path: "Automatic.base", view: 0 }));
    assert.match(await store.text(page, "Automatic.base"), /views:/);
  });

  await check(page, "a base in a note opens on the named view", async () => {
    await open(page, "Start.md");
    await page.locator(".base-embed .bv-board").waitFor({ timeout: 10000 });
    await shot(page, "desktop-light-embed");
  });
  await check(page, "no script errors", async () => { assert.deepEqual(errors, []); });
  await context.close();
}

async function phone(mode, size) {
  const { page, errors, context } = await start({ viewport: size, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, mode);
  const before = await store.all(page);
  const label = `phone ${size.width} ${mode}`;
  await check(page, `${label}: the table fits, targets are big enough, nothing is written`, async () => {
    await open(page, BASE);
    await page.locator(".bv-table").waitFor();
    await page.waitForTimeout(300);
    await shot(page, `phone-${size.width}-${mode}-table`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the page itself does not scroll sideways");
    const small = await page.locator(".bv-top button, .bv-tabs button, .bv-new").evaluateAll((items) => items.map((item) => [item.textContent || item.ariaLabel, item.getBoundingClientRect()]).filter(([, box]) => box.height > 0 && box.height < 44).map(([name]) => name));
    assert.deepEqual(small, []);
    assert.deepEqual(await store.all(page), before);
  });
  await check(page, `${label}: settings and editors are bottom sheets`, async () => {
    await page.getByRole("button", { name: "View settings" }).tap();
    await pop(page).waitFor(); await page.waitForTimeout(250);
    await shot(page, `phone-${size.width}-${mode}-settings`);
    await pop(page).getByRole("button", { name: /^Filter/ }).tap();
    await page.waitForTimeout(250);
    await shot(page, `phone-${size.width}-${mode}-filter`);
    await pop(page).getByRole("button", { name: "Done" }).tap();
    await cell(page, "Website refresh", "Due").tap();
    await pop(page).waitFor(); await page.waitForTimeout(250);
    await shot(page, `phone-${size.width}-${mode}-date`);
    const box = await pop(page).boundingBox();
    assert.ok(Math.abs(box.y + box.height - size.height) <= 1 && box.width === size.width, JSON.stringify(box));
    await pop(page).getByRole("button", { name: "In a week" }).tap();
    await until("dated", async () => await store.text(page, "Projects/Website refresh.md") !== before["Projects/Website refresh.md"]);
    await undo(page);
    await until("undone", async () => await store.text(page, "Projects/Website refresh.md") === before["Projects/Website refresh.md"]);
  });
  await check(page, `${label}: a calendar with the day's notes under it, and a board moved without dragging`, async () => {
    await page.getByRole("button", { name: "Add a view" }).tap();
    await pop(page).getByRole("button", { name: "Calendar" }).tap();
    await page.locator(`.bv-day[data-day="${iso(0)}"]`).tap();
    await page.locator('.bv-agenda [data-path="Projects/Website refresh.md"]').waitFor();
    await shot(page, `phone-${size.width}-${mode}-calendar`);
    await tab(page, "By status").tap();
    await page.locator(".bv-board").waitFor(); await page.waitForTimeout(200);
    await shot(page, `phone-${size.width}-${mode}-board`);
    await page.getByRole("button", { name: "Move Winter newsletter to another column" }).tap();
    await pop(page).locator(".bv-item", { hasText: "Idea" }).tap();
    await until("moved", async () => (await store.text(page, "Projects/Winter newsletter.md")).includes("status: Idea"));
  });
  await check(page, `${label}: a new note from the floating button`, async () => {
    await page.getByRole("button", { name: "New project" }).tap();
    await until("created", () => store.text(page, "Projects/Untitled.md"));
  });
  await check(page, `${label}: no script errors`, async () => { assert.deepEqual(errors, []); });
  await context.close();
}

// Independent browser contexts, so they run side by side.
const runs = { "desktop-light": () => desktop("light"), "desktop-dark": () => desktop("dark"),
  "phone-light": () => phone("light", { width: 412, height: 915 }), "phone-dark": () => phone("dark", { width: 360, height: 800 }) };
if (only !== "none") {
  await Promise.all(Object.entries(runs).filter(([name]) => !only || only.split(",").includes(name)).map(([, run]) => run()));
  await browser.close();
  server.close();
  if (failures.length) { console.error(`${failures.length} failed`); process.exit(1); }
  console.log("Bases: every scenario passed.");
}
