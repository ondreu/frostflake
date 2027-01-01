#!/usr/bin/env node
// The shell's own controls, in the real app: side panels that glide, "New" in
// a narrow panel, focus rings nothing cuts, dropdowns in the theme's colours,
// a right-click menu that fits what is under it, the day strip, the date
// forms, About, and what the app opens when it starts. Synthetic vault.
//   node scripts/web_shell_menus_probe.mjs [--dist apps/web/dist] [--shots DIR] [--only WORD]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exampleNotebook } from "./example_notes.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const option = (name) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
const dist = resolve(option("--dist") ?? join(root, "apps/web/dist"));
const shots = option("--shots") && resolve(option("--shots"));
const only = option("--only");
if (shots) await mkdir(shots, { recursive: true });
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".webmanifest": "application/json" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfz8AAAwUBAScY42YAAAAASUVORK5CYII=";
const seed = {
  "Garden plan.md": "# Garden plan\n\nSow the beans in early May, next to the old wall.\n\nSee [[Seed list]] and [the almanac](https://example.org/almanac).\n\n![[bed.svg]]\n\n| Bed | Crop |\n| --- | --- |\n| North | Beans |\n| South | Peas |\n\nWater it in the evening.\n",
  "Seed list.md": "# Seed list\n\nBeans, peas, chard.\n",
  "Projects/Greenhouse.md": "# Greenhouse\n\nGlass and frames.\n",
  "bed.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#2b6276"/><circle cx="160" cy="90" r="50" fill="#dfeaf2"/></svg>',
};

let page;
const failures = [];
let passed = 0;
async function check(name, run) {
  if (only && !name.includes(only)) return;
  try { await run(); passed += 1; console.log(`PASS ${name}`); }
  catch (error) {
    failures.push(name);
    await page?.reload().catch(() => {});
    console.error(`FAIL ${name}: ${String(error.message ?? error).split("\n").slice(0, 6).join(" | ")}`);
  }
}
async function open(options = {}, settings = {}, objects = false) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US", deviceScaleFactor: shots ? 2 : 1, ...options });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  context.setDefaultTimeout(4000);
  await context.addInitScript((values) => {
    if (!localStorage.getItem("pkm-settings")) localStorage.setItem("pkm-settings", JSON.stringify(values));
  }, { home: "quick", hearth: false, ...settings });
  const page = await context.newPage();
  page.on("pageerror", (error) => { failures.push(`page error: ${error.message}`); console.error(`FAIL page error: ${error.message}`); });
  await page.goto(`${origin}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
  await page.evaluate(async ([files, objects]) => {
    const put = (path, text) => window.pkmSpike.store.put(path, new TextEncoder().encode(text));
    if (objects) for (const file of objects) await put(file.path, file.source);
    else for (const [path, text] of Object.entries(files)) await put(path, text);
  }, [seed, objects && await exampleNotebook(page, "2026-12-23")]);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
  await page.locator(options.isMobile ? ".phone-shell" : `nav[aria-label="${objects ? "Objects" : "Files"}"]`).waitFor();
  return page;
}
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), animations: "disabled" }); };
/** A check that failed half way may have left the panel closed; the next one is not about that. */
const sideOpen = async (page) => {
  await page.locator('nav[aria-label="Files"]').waitFor({ state: "attached" });
  const control = page.locator("button.side-control");
  if (await control.getAttribute("aria-expanded") !== "true") await control.click();
  await page.locator('nav[aria-label="Files"]').waitFor();
  // The panel glides in; a row is clicked once it stands still.
  await page.waitForFunction(() => document.getAnimations().every((one) => one.playState !== "running" || one.effect?.getTiming().iterations === Infinity));
};
const openNote = async (page, path) => {
  await page.keyboard.press("Escape");
  await sideOpen(page);
  await page.locator(`[data-explorer-note="${path}"]`).click();
  await page.locator(`[data-workspace-tab="file:${path}"][data-active="true"]`).waitFor();
  await page.locator(".ProseMirror:visible").first().waitFor();
};
const saved = (page, path) => page.evaluate(async (at) => new TextDecoder().decode((await window.pkmSpike.store.read(at)).bytes), path);
const until = async (read, what) => {
  for (let tries = 0; tries < 50; tries++) { if (await read()) return; await new Promise((done) => setTimeout(done, 80)); }
  assert.fail(what);
};

// ---- Panels ----------------------------------------------------------------
page = await open();

/** Every frame while a panel moves: where the note is drawn, how wide it was laid out, and how wide the panel's content is. */
const film = (panel, content, button) => page.evaluate(async ([panel, content, button]) => {
  const note = [...document.querySelectorAll(".doc-inner")].find((element) => element.getClientRects().length), frames = [];
  document.querySelector(button).click();
  const from = performance.now();
  while (performance.now() - from < 520) {
    await new Promise(requestAnimationFrame);
    const inside = document.querySelector(content);
    frames.push({
      at: Math.round(note.getBoundingClientRect().left), page: note.offsetWidth,
      panel: Math.round(document.querySelector(panel).offsetWidth),
      // A closed panel keeps its content laid out, out of sight and out of reach.
      text: inside?.checkVisibility({ visibilityProperty: true }) ? inside.offsetWidth : 0,
    });
  }
  return frames;
}, [panel, content, button]);
for (const [name, panel, content, close] of [
  ["left", ".side", ".side-open, .side-scroll", "button.side-control"],
  ["right", ".right-col", ".ctx", ".ctx .ctx-head button:last-of-type"],
]) {
  await check(`${name} panel: closes and opens in one movement, its content with it`, async () => {
    await openNote(page, "Garden plan.md");
    const opener = name === "left" ? "button.side-control" : ".right-rail button";
    if (name === "right" && !await page.locator(".ctx").isVisible()) { await page.locator(opener).first().click(); await page.waitForTimeout(400); }
    for (const [way, button] of [["closes", close], ["opens", opener]]) {
      const frames = await film(panel, content, button);
      const places = [...new Set(frames.map(({ at }) => at))];
      assert.ok(Math.abs(frames.at(-1).at - frames[0].at) > 20, `${way}: the note makes room (${frames[0].at} to ${frames.at(-1).at})`);
      assert.ok(places.length >= 5, `${way}: the note glides (${places.length} places)`);
      const forward = Math.sign(frames.at(-1).at - frames[0].at);
      assert.ok(places.every((at, index) => !index || (at - places[index - 1]) * forward > 0), `${way}: it goes one way (${places})`);
      // Its lines are broken once for the new width, not anew in every frame; nor are the panel's own.
      assert.ok(new Set(frames.map(({ page }) => page)).size <= 3, `${way}: the note is laid out once`);
      assert.ok(new Set(frames.map(({ text }) => text).filter(Boolean)).size <= 1, `${way}: the panel's lines do not break anew on the way`);
      assert.equal(frames.at(-1).text > 0, way === "opens", `${way}: its content is ${way === "opens" ? "there" : "gone"} at the end`);
      await page.waitForTimeout(80);
    }
  });
}
await check("panels: no movement when the system asks for none", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    const frames = await film(".side", ".side-open, .side-scroll", "button.side-control");
    assert.equal(new Set(frames.slice(1).map(({ at, panel }) => `${at} ${panel}`)).size, 1, "it is closed at once");
  } finally { await page.locator("button.side-control").click(); await page.emulateMedia({ reducedMotion: null }); }
});

// ---- New -------------------------------------------------------------------
await check("New is whole in the narrowest left panel", async () => {
  const narrow = async (kind) => {
    for (const width of [180, 210, 260, 380]) {
      await page.evaluate((wide) => document.querySelector(".glacier-shell .side").style.setProperty("--side-w", `${wide}px`), width);
      await page.waitForTimeout(320);
      const cut = await page.locator(".create-row .new-obj").first().evaluate((button) => {
        const word = button.querySelector("span"), panel = button.closest(".side").getBoundingClientRect(), box = button.closest(".create-row").getBoundingClientRect();
        return { cut: word.scrollWidth > word.clientWidth + 0.5, out: box.right > panel.right + 0.5 };
      });
      assert.deepEqual(cut, { cut: false, out: false }, `${kind} at ${width} px`);
      if (width === 180) await shot(page, `panel-narrow-${kind}`);
    }
  };
  await narrow("notes");
  // With object types the button says more and has an arrow beside it.
  const type = await page.evaluate(async () => {
    const file = (await window.pkmSpike.core.seedPlan("2026-12-23", true)).find(({ path }) => path === "Templates/Person.md");
    await window.pkmSpike.store.put(file.path, new TextEncoder().encode(file.source));
    return file.path;
  });
  await page.reload();
  await sideOpen(page);
  await page.locator(".create-row .new-obj-arrow").waitFor();
  await narrow("types");
  await page.evaluate((path) => window.pkmSpike.store.remove(path), type);
  await page.reload();
  await sideOpen(page);
});

// ---- Focus rings -----------------------------------------------------------
/** Goes through a screen with Tab and names every control whose ring something cuts. */
async function cutRings(screen, steps) {
  const cut = new Set();
  for (let step = 0; step < steps; step++) {
    await page.keyboard.press("Tab");
    const found = await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
      let ringed = document.activeElement;
      for (let up = 0; ringed && up < 3 && !(getComputedStyle(ringed).outlineStyle !== "none" && parseFloat(getComputedStyle(ringed).outlineWidth) > 0); up++) ringed = ringed.parentElement;
      if (!ringed || ringed === document.body) return done(null);
      const style = getComputedStyle(ringed), reach = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      if (style.outlineStyle === "none" || !(reach > 0)) return done(null);
      const box = ringed.getBoundingClientRect(), ring = { left: box.left - reach, right: box.right + reach, top: box.top - reach, bottom: box.bottom + reach };
      const name = `${ringed.tagName.toLowerCase()}.${String(ringed.className).split(" ")[0]} "${(ringed.getAttribute("aria-label") ?? ringed.textContent ?? "").trim().slice(0, 30)}"`;
      if (ring.left < -0.6 || ring.top < -0.6 || ring.right > innerWidth + 0.6 || ring.bottom > innerHeight + 0.6) return done(`${name} by the window`);
      for (let around = ringed.parentElement; around && around !== document.documentElement; around = around.parentElement) {
        const look = getComputedStyle(around);
        const edge = around.getBoundingClientRect(), left = edge.left + around.clientLeft, top = edge.top + around.clientTop;
        if (look.overflowX !== "visible" && (ring.left < left - 0.6 || ring.right > left + around.clientWidth + 0.6)) return done(`${name} by .${around.className}`);
        if (look.overflowY !== "visible" && (ring.top < top - 0.6 || ring.bottom > top + around.clientHeight + 0.6)) return done(`${name} by .${around.className}`);
      }
      done(null);
    }))));
    if (found) cut.add(found);
  }
  assert.deepEqual([...cut], [], `${screen}: ${cut.size} cut`);
}
const settingsPage = async (name) => {
  await page.keyboard.press("Escape");
  if (!await page.locator(".settings").isVisible().catch(() => false)) await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  await page.locator(".settings").getByRole("button", { name, exact: true }).first().click();
};
await check("focus rings: nothing cuts them in a note, the panels and the tabs", async () => {
  await openNote(page, "Garden plan.md");
  await page.locator("button.side-control").focus();
  await cutRings("note", 70);
});
await check("focus rings: nothing cuts them in Daily, Tasks and Graph", async () => {
  for (const name of ["Daily", "Tasks", "Flake"]) {
    const button = page.locator(`.side button[aria-label="${name}"], .side .row:has-text("${name}")`).first();
    if (!await button.isVisible()) continue;
    await button.click();
    await page.waitForTimeout(250);
    await page.locator(".doc-head button").first().focus();
    await cutRings(name, 35);
  }
});
await check("focus rings: nothing cuts them in Settings", async () => {
  for (const name of ["Appearance", "Editor", "Files & links", "About"]) {
    await settingsPage(name).catch(() => {});
    await cutRings(name, 30);
  }
});

// ---- Dropdowns -------------------------------------------------------------
for (const theme of ["dark", "light"]) {
  await check(`dropdowns: the list has the theme's colours (${theme})`, async () => {
    await page.evaluate((mode) => localStorage.setItem("pkm-settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("pkm-settings")), mode })), theme);
    await page.reload();
    const field = page.locator(".settings select:visible").first();
    for (const name of ["Appearance", "Editor", "Tasks", "Daily notes", "Inbox"]) {
      await settingsPage(name);
      await page.waitForTimeout(200);
      if (await field.count()) break;
    }
    const before = await field.inputValue();
    await field.click();
    const list = page.locator(".themed-list");
    await list.waitFor();
    const colours = await list.evaluate((node) => {
      const probe = document.createElement("i");
      probe.style.cssText = "background: var(--color-surface); color: var(--color-text)";
      document.body.append(probe);
      const want = getComputedStyle(probe), has = getComputedStyle(node);
      const same = has.backgroundColor === want.backgroundColor && has.color === want.color;
      probe.remove();
      return same;
    });
    assert.ok(colours, "surface and text come from the theme");
    assert.ok(await list.evaluate((node) => { const box = node.getBoundingClientRect(); return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight; }), "it is inside the window");
    await shot(page, `dropdown-${theme}`);
    // The keyboard walks it, Enter takes it, Escape leaves it as it was.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    assert.equal(await list.count(), 0);
    const after = await field.inputValue();
    assert.notEqual(after, before, "the choice is taken");
    await page.keyboard.press("Enter");
    await list.waitFor();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Escape");
    assert.equal(await field.inputValue(), after, "Escape changes nothing");
    assert.ok(await page.locator(".settings").isVisible(), "Escape closed only the list");
    await field.click();
    await list.getByRole("option").nth(0).click();
    assert.equal(await field.evaluate((node) => node.selectedIndex), 0, "a click takes one");
  });
}

// ---- Dates and About -------------------------------------------------------
await check("settings: dates follow the system, or the form chosen, short and long", async () => {
  await settingsPage("Appearance");
  const short = page.getByLabel("Short date", { exact: true }), long = page.getByLabel("Long date", { exact: true });
  assert.equal(await short.inputValue(), "system");
  assert.equal(await long.inputValue(), "system");
  await short.selectOption("iso");
  await long.selectOption("w-d-month-y");
  await short.scrollIntoViewIfNeeded();
  await shot(page, "settings-dates");
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem("pkm-settings")));
  assert.equal(kept.shortDate, "iso");
  assert.equal(kept.longDate, "w-d-month-y");
});
await check("About: logo, motto, and links that open GitHub", async () => {
  await settingsPage("About");
  const about = page.locator(".settings");
  await about.getByText("Built with ❤️ in 🇪🇺").waitFor();
  await about.getByText("Preserve your thoughts. Crystallize your knowledge.").waitFor();
  assert.ok(await about.locator(".about-mark svg, .about svg").first().isVisible(), "the logo");
  await page.context().route("https://github.com/**", (route) => route.fulfill({ body: "ok", contentType: "text/html" }));
  await shot(page, "about");
  for (const [name, address] of [[/Source code/, /^https:\/\/github\.com\/ondreu\/frostflake\/?$/], [/Report a bug/, /\/issues\/new\?/], [/Suggest a feature/, /\/issues\/new\?/]]) {
    const popup = page.waitForEvent("popup");
    await about.getByRole("link", { name }).or(about.getByRole("button", { name })).first().click();
    const opened = await popup;
    await opened.waitForLoadState().catch(() => {});
    assert.match(opened.url(), address);
    await opened.close();
  }
});

// ---- Right click -----------------------------------------------------------
const menu = page.locator(".app-context-menu");
const entries = () => menu.locator("[role^=menuitem]").evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label") ?? row.textContent));
const command = (id) => menu.locator(`[data-menu-command="${id}"]`);
const rightOn = async (target, options = {}) => { await page.keyboard.press("Escape"); await target.click({ button: "right", ...options }); await menu.waitFor(); };
/** Selects words the way a person does, and clicks them with the right button. */
async function selectWords(words) {
  const at = await page.locator(".ProseMirror").first().evaluate((editor, find) => {
    const walk = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const from = node.data.indexOf(find);
      if (from < 0) continue;
      const range = document.createRange();
      range.setStart(node, from);
      range.setEnd(node, from + find.length);
      const box = range.getBoundingClientRect();
      return { left: box.left, right: box.right, y: box.top + box.height / 2 };
    }
    return null;
  }, words);
  assert.ok(at, `no "${words}" in the note`);
  await page.mouse.move(at.left + 0.5, at.y);
  await page.mouse.down();
  await page.mouse.move(at.right - 0.5, at.y, { steps: 4 });
  await page.mouse.up();
  await page.mouse.click((at.left + at.right) / 2, at.y, { button: "right" });
  await menu.waitFor();
}
await page.keyboard.press("Escape");
await page.locator(".settings").getByRole("button", { name: "Close settings" }).click().catch(() => {});

await check("right click on text: only what can be done, and each does it", async () => {
  await openNote(page, "Garden plan.md");
  await selectWords("beans");
  const first = await entries();
  assert.ok(["Cut", "Copy", "Paste", "Select all", "Format"].every((name) => first.includes(name)), first.join(", "));
  assert.ok(!first.includes("Undo") && !first.includes("Redo"), `nothing to undo yet: ${first.join(", ")}`);
  await shot(page, "menu-text");
  await command("format").click();
  await command("strong").click();
  await until(async () => (await saved(page, "Garden plan.md")).includes("**beans**"), "Bold is written");
  await selectWords("early May");
  await command("copy").click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "early May");
  await selectWords("the old wall");
  await command("paste").click();
  await until(async () => (await saved(page, "Garden plan.md")).includes("next to early May."), "Paste replaces the selection");
  await selectWords("evening");
  assert.ok((await entries()).includes("Undo"));
  await command("undo").click();
  await until(async () => (await saved(page, "Garden plan.md")).includes("next to the old wall."), "Undo takes the paste back");
  await selectWords("evening");
  await command("redo").click();
  await until(async () => (await saved(page, "Garden plan.md")).includes("next to early May."), "Redo");
  await selectWords("evening");
  await command("cut").click();
  await until(async () => (await saved(page, "Garden plan.md")).includes("Water it in the ."), "Cut removes it");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "evening");
});
await check("right click on a link: inside the vault, and to the web", async () => {
  await openNote(page, "Garden plan.md");
  await rightOn(page.locator("button.wikilink").first());
  assert.deepEqual((await entries()).slice(0, 3), ["Open link", "Open in side panel", "Copy link"]);
  await shot(page, "menu-link");
  await command("copyLink").click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "Seed list");
  await rightOn(page.locator("button.wikilink").first());
  await command("openLinkBeside").click();
  await page.locator(".right-col").getByText("Beans, peas, chard.").waitFor();
  await rightOn(page.locator(".ProseMirror a[href]").first());
  assert.deepEqual(await entries(), ["Open in browser", "Copy address", "Edit link…"]);
  await command("copyLink").click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "https://example.org/almanac");
  await rightOn(page.locator("button.wikilink").first());
  await command("openLink").click();
  await page.locator('[data-workspace-tab="file:Seed list.md"][data-active="true"]').waitFor();
});
await check("right click on an image: what its own bar offers, and copy", async () => {
  await openNote(page, "Garden plan.md");
  const image = page.locator(".ProseMirror img.att-image").first();
  await image.scrollIntoViewIfNeeded();
  await rightOn(image);
  const names = await entries();
  assert.equal(new Set(names).size, names.length, `nothing twice: ${names.join(", ")}`);
  assert.ok(["Copy image", "Small", "Original size", "Open file", "Show as a link"].every((name) => names.includes(name)), names.join(", "));
  await shot(page, "menu-image");
  await command("copyImage").click();
  await until(() => page.evaluate(async () => (await navigator.clipboard.read())[0].types.includes("image/png")), "the picture is on the clipboard");
  await rightOn(image);
  await command("small").click();
  await until(async () => /!\[\[bed\.svg\|240\]\]/.test(await saved(page, "Garden plan.md")), "Small is written");
});
await check("right click on a table: the table's own menu, one only", async () => {
  await openNote(page, "Garden plan.md");
  const cell = page.locator(".ProseMirror td, .ProseMirror [data-cell]").first();
  await page.keyboard.press("Escape");
  await cell.click({ button: "right" });
  const table = page.locator(".pop-menu");
  await table.waitFor();
  assert.equal(await menu.count(), 0);
  assert.match(await table.innerText(), /row/i);
  await shot(page, "menu-table");
  await page.keyboard.press("Escape");
});
await check("right click on a file and a folder: file actions, nothing about text", async () => {
  await sideOpen(page);
  await rightOn(page.locator('[data-explorer-note="Seed list.md"]'));
  assert.deepEqual(await entries(), ["Open", "Open in side panel", "Rename", "Copy path", "Delete (to Trash)"]);
  await shot(page, "menu-file");
  await rightOn(page.locator('[data-explorer-folder="Projects"]'));
  const folder = await entries();
  assert.ok(folder.includes("New note here") && folder.includes("Copy path"), folder.join(", "));
  assert.ok(!folder.some((name) => /^(Cut|Copy|Paste|Select all|Redo)$/.test(name)), folder.join(", "));
  assert.equal(await menu.locator("button:disabled").count(), 0);
  // A picture: its menu holds what the app can do with it, and that works.
  await rightOn(page.locator('[data-explorer-note="bed.svg"]'));
  const picture = await entries();
  assert.deepEqual(picture, ["Open", "Rename", "Copy path", "Delete (to Trash)"]);
  await command("delete").click();
  await page.locator('[data-explorer-note="bed.svg"]').waitFor({ state: "detached" });
});
await check("right click on a tab: rename and delete work, also with the left panel closed", async () => {
  await openNote(page, "Seed list.md");
  await page.locator("button.side-control").click();
  await rightOn(page.locator('[data-workspace-tab="file:Seed list.md"]'));
  await shot(page, "menu-tab");
  await command("rename").click();
  await page.locator("dialog[open]").getByText(/Rename/).first().waitFor();
  await page.keyboard.press("Escape");
  await page.locator("button.side-control").click();
});
await check("right click on a tab: rename and delete never fall on the note shown before", async () => {
  const page = await open();
  try {
    const menu = page.locator(".app-context-menu");
    const inNewTab = async (path) => {
      await sideOpen(page);
      await page.locator(".workspace-new-tab").click();
      await page.locator(`[data-explorer-note="${path}"]`).click();
      await page.locator(`[data-workspace-tab="file:${path}"]`).waitFor();
    };
    const tabMenu = async (path) => {
      const control = page.locator("button.side-control");
      if (await control.getAttribute("aria-expanded") === "true") await control.click();
      await page.locator(`[data-workspace-tab="file:${path}"]`).click({ button: "right" });
      await menu.waitFor();
    };
    await page.evaluate(() => window.pkmSpike.store.put("Plants.base", new TextEncoder().encode("views:\n  - type: table\n    name: Table\n")));
    await page.reload();
    await openNote(page, "Garden plan.md");
    await inNewTab("Plants.base");
    await tabMenu("Plants.base");
    assert.equal(await menu.locator('[data-menu-command="rename"], [data-menu-command="delete"]').count(), 0, "a base is not renamed through the note before it");
    await page.keyboard.press("Escape");
    // A note that another device deleted, its tab still open.
    await inNewTab("Seed list.md");
    await page.locator('[data-workspace-tab="file:Garden plan.md"]').click();
    await page.locator(".ProseMirror:visible", { hasText: "Sow the beans" }).waitFor();
    await tabMenu("Seed list.md");
    await page.evaluate(() => window.pkmSpike.store.remove("Seed list.md"));
    await menu.locator('[data-menu-command="delete"]').click();
    await page.waitForTimeout(1200);
    assert.equal(await page.locator("dialog[open]").count(), 0, "no dialog for another note");
  } finally { await page.context().close(); }
});
await check("right click on an empty place: new, today, search, settings; on a button nothing", async () => {
  await openNote(page, "Seed list.md");
  await page.keyboard.press("Escape");
  // While something is being saved, nothing new can be made.
  await page.locator(".create-row .new-obj:enabled").first().waitFor();
  const area = await page.locator(".doc-scroll:visible").first().boundingBox();
  await page.mouse.click(area.x + 6, area.y + area.height - 12, { button: "right" });
  await menu.waitFor();
  assert.deepEqual(await entries(), ["New", "Today's note", "Find in note", "Search the vault", "Settings"]);
  await shot(page, "menu-empty");
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "New", "the arrow keys go in");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.locator(".settings").waitFor();
  await page.locator(".settings").getByRole("button", { name: "Close settings" }).click();
  await page.locator("button.side-control").click({ button: "right" });
  assert.equal(await menu.count(), 0);
});
await check("right click in a field: paste reaches the app, and a dialog has the app's menu too", async () => {
  await page.evaluate(() => navigator.clipboard.writeText("Shed"));
  await openNote(page, "Seed list.md");
  await page.locator("button.side-control").click();
  await rightOn(page.locator('[data-workspace-tab="file:Seed list.md"]'));
  await command("rename").click();
  const field = page.locator("dialog[open] input:visible").first();
  await field.fill("");
  await field.click({ button: "right" });
  await menu.waitFor();
  assert.deepEqual((await entries()).filter((name) => name !== "Undo"), ["Paste"]);
  await command("paste").click();
  await until(async () => await field.inputValue() === "Shed", "the field has it");
  await page.keyboard.press("Escape");
  await page.locator("button.side-control").click();
});

// ---- Daily -----------------------------------------------------------------
await check("Daily: Editor and Timeline only; the strip goes on by one day and names the month", async () => {
  await sideOpen(page);
  await page.locator('.side button[aria-label="Daily"], .side .row:has-text("Daily")').first().click();
  const daily = page.locator(".date-strip").first();
  await daily.waitFor();
  assert.equal(await page.getByRole("button", { name: "Outline", exact: true }).or(page.getByRole("tab", { name: "Outline", exact: true })).or(page.getByRole("radio", { name: "Outline", exact: true })).count(), 0);
  // The head of Daily is low, asks for no typed date, and cuts no day at an edge.
  for (const width of [1280, 1700, 900]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(300);
    const head = await page.evaluate(() => {
      const strip = document.querySelector(".date-strip"), box = strip.getBoundingClientRect(), whole = [...strip.children].map((day) => day.getBoundingClientRect());
      return { height: document.querySelector(".daily-top").getBoundingClientRect().height, inputs: document.querySelectorAll(".daily-top input, .daily-jump").length,
        cut: whole.filter((day) => day.right > box.left + 8 && day.left < box.right - 8 && (day.left < box.left - 1 || day.right > box.right + 1)).length };
    });
    assert.ok(head.height <= 100 && !head.inputs && !head.cut, `Daily's head at ${width}: ${JSON.stringify(head)}`);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  assert.match(await page.locator(".date-strip-month").innerText(), /^[A-Z][a-z]+ \d{4}$/);
  await page.waitForTimeout(500);
  const left = () => daily.evaluate((node) => node.scrollLeft);
  const day = await daily.evaluate((node) => { const [a, b] = node.querySelectorAll("button[data-date]"); return b.getBoundingClientRect().left - a.getBoundingClientRect().left; });
  const from = await left();
  const seen = await page.evaluate(async () => {
    const strip = document.querySelector(".date-strip"), places = new Set();
    document.querySelector('.date-strip-step:not([data-step="back"])').click();
    const start = performance.now();
    while (performance.now() - start < 700) { await new Promise(requestAnimationFrame); places.add(Math.round(strip.scrollLeft)); }
    return places.size;
  });
  assert.ok(Math.abs(await left() - from - day) <= 1.5, `one day is ${day} px, it went ${await left() - from}`);
  assert.ok(seen >= 4, `smoothly (${seen} places on the way)`);
  await daily.hover();
  await page.mouse.wheel(0, 100);
  await until(async () => Math.abs(await left() - from - 2 * day) <= 1.5, "one turn of the wheel is one day").catch(async (error) => { throw new Error(`${error.message}: ${await left() - from} px, a day is ${day} px`); });
  await page.waitForTimeout(400);
  assert.ok(Math.abs(await left() - from - 2 * day) <= 1.5, "one turn of the wheel is one day, not more");
  assert.ok(await daily.evaluate((node) => [...node.querySelectorAll(".ds-mark")].every((mark) => mark.getBoundingClientRect().bottom <= mark.closest("button").getBoundingClientRect().bottom + 0.5)), "the mark of a day with a note is inside its day");
  await shot(page, "daily");
});

// ---- Start -----------------------------------------------------------------
await check("start: the app opens the last vault; the picker leads to the welcome screen", async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const first = await context.newPage();
    first.setDefaultTimeout(30_000);
    await first.goto(`${origin}/`);
    await first.locator(".welcome-choice").first().click();
    await first.locator("input[type=text]:visible, input:not([type]):visible").first().fill("Orchard");
    for (let step = 0; step < 5 && !await first.locator('nav[aria-label="Files"]').isVisible(); step++) {
      await first.locator("main button.primary:visible, main button[type=submit]:visible, main form button:not(.ghost):not(.secondary):visible").last().click({ timeout: 3000 }).catch(() => {});
      await first.waitForTimeout(700);
    }
    await first.locator(".glacier-shell").waitFor();
    await first.goto(`${origin}/`);
    await first.locator(".glacier-shell").waitFor();
    assert.equal(await first.locator(".welcome-choice").count(), 0);
    await first.locator(".vault-row button").first().click();
    await first.getByRole("menuitem", { name: "Welcome screen" }).or(first.getByRole("button", { name: "Welcome screen" })).first().click();
    await first.locator(".welcome-choice").first().waitFor();
  } finally { await context.close(); }
});
await page.context().close();

// ---- Small findings of December 24 ------------------------------------------
if (!only || "folder vault".includes(only)) {
  page = await open({}, {});
  await page.evaluate(() => window.pkmSpike.store.put("Welcome links.md", new TextEncoder().encode("# Welcome links\n")));
  await page.reload();
  await page.locator('nav[aria-label="Files"]').waitFor();
  await check("folder vault: closed tabs come back with the keys, where they were", async () => {
    const plus = () => page.getByRole("button", { name: "New tab", exact: true }).click();
    await openNote(page, "Garden plan.md");
    await plus();
    await openNote(page, "Seed list.md");
    await plus();
    await openNote(page, "Welcome links.md");
    const tabs = () => page.locator("[data-workspace-tab^='file:']").evaluateAll((all) => all.map((one) => one.dataset.workspaceTab));
    const before = await tabs();
    const keys = () => page.evaluate(() => dispatchEvent(new KeyboardEvent("keydown", { key: "T", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })));
    const middle = page.locator('[data-workspace-tab="file:Seed list.md"]');
    await middle.getByRole("tab").click();
    await page.locator('[data-workspace-tab="file:Seed list.md"][data-active="true"]').waitFor();
    await middle.locator(".workspace-tab-close").click();
    await until(async () => (await tabs()).length === before.length - 1, "the tab is closed");
    // The next note is open before the keys: until then the app is busy with it.
    await page.locator('[data-workspace-tab][data-active="true"]').waitFor();
    await page.waitForTimeout(300);
    await keys();
    await until(async () => JSON.stringify(await tabs()) === JSON.stringify(before), "the tab is back in its place").catch(async (error) => { throw new Error(`${error.message}: ${before} -> ${await tabs()}`); });
    await page.locator('[data-workspace-tab="file:Seed list.md"][data-active="true"]').waitFor();
    await page.locator(".ProseMirror:visible", { hasText: "Beans, peas, chard." }).waitFor();
  });
  await check("folder vault: a link shows the note's name, and the file keeps the whole path", async () => {
    await page.waitForFunction(() => window.pkmSpike);
    const text = "# Paths\n\nSee [[Projects/Greenhouse]] now.\n";
    await page.evaluate((text) => window.pkmSpike.store.put("Paths.md", new TextEncoder().encode(text)), text);
    await page.reload();
    await page.locator('nav[aria-label="Files"]').waitFor();
    await openNote(page, "Paths.md");
    const link = page.locator(".ProseMirror:visible").getByText("Greenhouse", { exact: true });
    await link.waitFor();
    assert.equal(await page.locator(".ProseMirror:visible").getByText("Projects/Greenhouse").count(), 0);
    await shot(page, "link-name");
    assert.equal(await saved(page, "Paths.md"), text);
  });
  await check("folder vault: a closed choice has the app's own look", async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    await page.locator(".settings").getByRole("button", { name: "Daily notes", exact: true }).first().click();
    const box = page.locator(".settings select:visible").first();
    await box.waitFor();
    const look = await box.evaluate((node) => { const style = getComputedStyle(node); return [style.appearance, style.backgroundImage.includes("gradient"), style.backgroundColor]; });
    await box.focus();
    assert.deepEqual(look.slice(0, 2), ["none", true]);
    assert.ok(await box.evaluate((node) => getComputedStyle(node).backgroundImage.includes("gradient")), "the arrow stays when it has the keyboard");
    await shot(page, "select");
  });
  await page.context().close();
}

// ---- An object vault -------------------------------------------------------
if (!only || "object vault".includes(only)) {
  page = await open({}, {}, true);
  const settings = page.locator(".settings");
  const show = async (name) => {
    if (!await settings.isVisible()) await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    await settings.getByRole("button", { name, exact: true }).first().click();
  };
  await check("object vault: Objects uses the whole page, not a box of its own that scrolls", async () => {
    await show("Objects");
    await page.waitForTimeout(500);
    await shot(page, "settings-objects");
    const boxed = await settings.locator(".set-body").first().evaluate((body) => [...body.querySelectorAll("*")]
      .filter((node) => node.scrollHeight > node.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(node).overflowY) && !node.matches("textarea, select, pre, .set-scroll")).map((node) => String(node.className)));
    assert.deepEqual(boxed, []);
    assert.equal(await settings.locator(".set-card .type-settings, .set-card .object-types, .set-card .objects-settings").count(), 0);
  });
  await check("object vault: the daily note offers no place for a template", async () => {
    await show("Daily notes");
    await page.waitForTimeout(400);
    await settings.getByRole("heading", { name: "Daily notes", level: 2 }).waitFor();
    assert.equal(await settings.getByText("What is a daily note", { exact: true }).count(), 0);
    assert.equal(await settings.getByRole("button", { name: "Files", exact: true }).count(), 0, "an object notebook has its own places for files");
    assert.equal(await settings.getByText("Template note", { exact: true }).count(), 0);
    await shot(page, "settings-daily-objects");
  });
  await check("object vault: files and objects are one list, and a type leads to its settings", async () => {
    await page.keyboard.press("Escape");
    await settings.getByRole("button", { name: "Close settings" }).click().catch(() => {});
    const nav = page.locator('nav[aria-label="Objects"]');
    await nav.locator('[data-object-row^="type:"]').first().waitFor();
    assert.equal(await nav.locator("details").count(), 0, "no section apart, a type without objects stands in the same list");
    await shot(page, "objects-list");
    const row = nav.locator('[data-object-row="type:Person"]');
    await row.click({ button: "right" });
    await shot(page, "type-menu");
    await page.getByRole("menuitem", { name: "Settings of Person" }).click();
    await settings.getByText("Person", { exact: true }).first().waitFor();
    await page.locator('[data-type-panel="Person"]').waitFor();
    await shot(page, "type-settings");
  });
  await check("object vault: a tab's Rename opens the dialog, there is no Explorer to do it", async () => {
    await page.keyboard.press("Escape");
    await settings.getByRole("button", { name: "Close settings" }).click().catch(() => {});
    await page.locator('nav[aria-label="Objects"] [data-object-row="type:Person"]').click();
    await page.locator("button.base-open").first().click();
    const tab = page.locator('[data-workspace-tab][data-active="true"]');
    await until(async () => /\.md$/.test(await tab.getAttribute("data-tab-path") ?? ""), "an object is open");
    await tab.click({ button: "right" });
    const names = await page.locator(".app-context-menu [role=menuitem]").evaluateAll((rows) => rows.map((row) => row.ariaLabel));
    assert.ok(names.includes("Rename") && !names.includes("Reveal in Explorer"), names.join(", "));
    await page.locator('[data-menu-command="rename"]').click();
    await page.locator("dialog[open]").waitFor();
  });
  await page.context().close();
}

// ---- Phone -----------------------------------------------------------------
if (!only || only === "phone") {
  const phone = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await check("phone: a dropdown is a sheet in the theme's colours, and its choice is taken", async () => {
    await phone.evaluate(() => localStorage.setItem("pkm-settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("pkm-settings")), mode: "dark" })));
    await phone.reload();
    await phone.locator(".phone-shell").waitFor();
    await phone.getByRole("button", { name: /^(More|Menu|App menu)$/ }).first().tap();
    await phone.getByRole("menuitem", { name: "Settings" }).tap();
    await phone.locator(".settings").getByRole("button", { name: "Appearance" }).first().tap();
    const field = phone.locator(".settings select:visible").first();
    await field.tap();
    const list = phone.locator(".themed-list[data-sheet]");
    await list.waitFor();
    await phone.waitForTimeout(250);
    await shot(phone, "phone-dropdown");
    const box = await list.boundingBox();
    assert.ok(box.x === 0 && Math.abs(box.y + box.height - 844) < 2, "it stands at the lower edge");
    await list.getByRole("option").last().tap();
    assert.ok(await field.evaluate((node) => node.selectedIndex === node.options.length - 1));
  });
  await check("phone: a held empty place and a held link open a sheet with what fits them", async () => {
    await phone.reload();
    await phone.locator(".phone-shell").waitFor();
    await phone.evaluate(() => window.pkmSpike.host.readNote("Garden plan.md"));
    await phone.locator('button[data-open-path="Garden plan.md"], .phone-shell [title="Garden plan.md"]').first().tap().catch(async () => {
      await phone.getByRole("navigation", { name: /phone|dock|main/i }).getByRole("button", { name: /Files|Explorer/ }).first().tap();
      await phone.locator('[data-explorer-note="Garden plan.md"]').tap();
    });
    await phone.locator(".ProseMirror:visible").first().waitFor();
    const hold = (selector) => phone.locator(selector).first().evaluate((node) => {
      const box = node.getBoundingClientRect();
      node.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: box.left + 8, clientY: box.top + 8 }));
    });
    const rows = () => phone.locator(".phone-sheet [data-sheet-item]").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")));
    await hold("button.wikilink");
    await phone.locator(".phone-sheet").waitFor();
    assert.deepEqual((await rows()).slice(0, 2), ["Open link", "Copy link"]);
    await phone.waitForTimeout(300);
    await shot(phone, "phone-menu-link");
    await phone.keyboard.press("Escape");
    await phone.locator(".phone-sheet").waitFor({ state: "detached" });
    await hold(".ProseMirror img.att-image");
    await phone.locator(".phone-sheet").waitFor();
    assert.ok((await rows()).includes("Copy image"));
    await phone.waitForTimeout(300);
    await shot(phone, "phone-menu-image");
  });
  await phone.context().close();
}

await browser.close();
server.close();
console.log(`${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
