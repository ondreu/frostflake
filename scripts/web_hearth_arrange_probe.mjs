// Arranging Hearth as a person does it, by mouse, finger and keyboard: the
// other cards move aside, the drop place is always in sight, leaving changes
// nothing, and only the layout is written. Also: "No thanks" on the empty
// page, and embers that stop when nobody is there.
//
//   node scripts/web_hearth_arrange_probe.mjs [--dist apps/web/dist] [--shots DIR] [--only desktop|phone]
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { choosePhoneHome } from "./web_phone.mjs";

const option = (name, fallback) => { const at = process.argv.indexOf(name); return at < 0 ? fallback : process.argv[at + 1]; };
const dist = resolve(option("--dist", "apps/web/dist")), shots = option("--shots", ""), only = option("--only", "");
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); } catch { ({ chromium } = createRequire(join(process.cwd(), "apps/web/package.json"))("playwright")); }
if (shots) await mkdir(shots, { recursive: true });
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://x").pathname;
  try {
    const bytes = await readFile(join(dist, path === "/" ? "index.html" : path.replaceAll("..", "")));
    response.writeHead(200, { "content-type": TYPES[extname(path)] ?? (path === "/" ? "text/html" : "application/octet-stream") }).end(bytes);
  } catch { response.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;
const browser = await chromium.launch();
const FILES = { "Projects/Website relaunch.md": "# Website relaunch\n\n- [ ] Review the landing page copy #task\n- [ ] Pick photos #task\n", "Recipes/Sourdough.md": "# Sourdough\n\nFeed the starter the evening before.\n" };
/** A dashboard as an earlier version saved it: a free cell, a field nobody knows, no place for the medium width. */
const card = (id, template, title, x, y, w, h, phoneOrder) => ({ id, title, template, grid: { wide: { x, y, w, h } }, phoneOrder, later: { kept: true } });
const EARLIER = { version: 1, columns: { wide: 12, medium: 8, phone: 1 }, cards: [card("tasks", "tasks", "Tasks", 0, 0, 6, 4, 0), card("notes", "notes", "Notes", 6, 0, 6, 4, 1),
  card("capture", "quick-capture", "Quick capture", 0, 4, 6, 4, 2), card("daily", "daily-note", "Daily note", 6, 5, 6, 4, 3)] };

async function open(viewport, phone, colorScheme, reducedMotion = "no-preference") {
  const context = await browser.newContext({ viewport, isMobile: phone, hasTouch: phone, colorScheme, reducedMotion, ...(phone ? { deviceScaleFactor: 2 } : {}) });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error" && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  await page.evaluate(async (files) => { for (const [path, text] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text)); }, FILES);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  const show = async () => {
    if (phone) await choosePhoneHome(page, "Hearth"); else await page.getByRole("button", { name: "Hearth", exact: true }).first().click();
    await page.locator(".hearth:not([data-loading])").waitFor();
  };
  await show();
  const hearth = page.locator(".hearth");
  const read = () => page.evaluate(() => window.pkmSpike.host.hearthRead());
  const cell = (id) => page.evaluate((id) => { const style = document.querySelector(`[data-card-id="${id}"]`).style; return [style.gridColumn, style.gridRow]; }, id);
  const gear = async (name) => { await hearth.getByLabel("Hearth settings", { exact: true }).click(); await hearth.locator(".hearth-options").getByRole("button", { name }).click(); };
  const settled = () => page.waitForFunction(() => !document.querySelector(".hearth-card[data-held], .hearth-drop") && !document.querySelector(".hearth-grip[aria-disabled=true]")
    && ![...document.querySelectorAll(".hearth-card")].some((node) => node.getAnimations().some((running) => running.playState === "running" && !(running instanceof CSSAnimation))));
  const shot = async (label) => { if (shots) await page.screenshot({ path: join(shots, `${phone ? "phone" : "desktop"}-${colorScheme}-${label}.png`) }); };
  return { context, page, hearth, read, cell, gear, settled, show, shot, errors };
}
const middle = async (locator) => { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
/** What lies over what, and by how much. */
const overlap = (page) => page.evaluate(() => {
  const boxes = [...document.querySelectorAll(".hearth-card:not([data-held])")].map((node) => node.getBoundingClientRect());
  return boxes.some((a, i) => boxes.some((b, j) => i < j && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1));
});

async function decline(phone) {
  const { context, page, hearth, read, gear, shot, show, errors } = await open(phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, phone, "dark", "reduce");
  await shot("1-first-visit");
  const offer = hearth.getByRole("button", { name: "Start with four cards" });
  await hearth.getByRole("button", { name: "No thanks" }).click();
  await offer.waitFor({ state: "detached" });
  await hearth.locator(".hearth-toast[data-shown]").getByRole("button", { name: "Undo" }).click();
  await offer.waitFor();
  await hearth.getByRole("button", { name: "No thanks" }).click();
  await offer.waitFor({ state: "detached" });
  await shot("2-no-thanks");
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  await show();
  await page.waitForTimeout(400);
  assert.equal(await offer.count(), 0, "the offer stays away after a new start");
  assert.deepEqual((await read()).layout.cards, []);
  await gear("Add a card");
  await hearth.getByRole("dialog", { name: "Add a card" }).getByRole("button", { name: "Add Tasks", exact: true }).click();
  await hearth.locator('article[data-card="tasks"]').waitFor();
  assert.deepEqual(errors, []);
  await context.close();
}

async function desktop(colorScheme) {
  const { context, page, hearth, read, cell, gear, settled, show, shot, errors } = await open({ width: 1440, height: 900 }, false, colorScheme);
  await page.evaluate(async (layout) => {
    for (const { id, template } of layout.cards) await window.pkmSpike.host.hearthCardWrite(id, `<p>${template}</p>`, null);
    const before = await window.pkmSpike.host.hearthRead();
    await window.pkmSpike.host.hearthWrite(layout, before?.revision ?? null);
  }, EARLIER);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  await show();
  await hearth.locator('[data-card-id="daily"]').waitFor();
  const saved = await read();
  const places = async () => Object.fromEntries(await Promise.all(["tasks", "notes", "capture", "daily"].map(async (id) => [id, await cell(id)])));
  const start = await places();
  assert.deepEqual(start, { tasks: ["1 / span 6", "1 / span 4"], notes: ["7 / span 6", "1 / span 4"], capture: ["1 / span 6", "5 / span 4"], daily: ["7 / span 6", "6 / span 4"] }, "an earlier dashboard opens as it was");
  await gear("Edit layout");
  await shot("3-edit");
  const drop = hearth.locator(".hearth-drop"), grip = hearth.getByRole("button", { name: "Move Tasks", exact: true });
  const [x, y] = await middle(grip), over = await middle(hearth.locator('[data-card-id="notes"]'));

  // Past the neighbour on a dashboard with no free row: they change places, before the button is up.
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 8, y, { steps: 2 });
  await drop.waitFor();
  // Noted in the page: on a slow machine a glide begins and ends between two looks from here.
  await page.evaluate(() => {
    window.glides = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, timing) {
      if (this.dataset?.cardId === "notes") window.glides.push({ from: JSON.stringify(frames[0]), to: JSON.stringify(frames.at(-1)), ms: typeof timing === "number" ? timing : timing?.duration });
      return animate.call(this, frames, timing);
    };
  });
  for (let step = 1; step <= 12; step++) {
    await page.mouse.move(x + (over[0] - x + 240) * step / 12, y + 30, { steps: 2 });
    assert.equal(await drop.count(), 1, "the drop place is in sight all the way");
  }
  const glides = await page.evaluate(() => window.glides);
  await page.waitForTimeout(80);
  await shot("4-dragging");
  assert.deepEqual(await cell("notes"), ["1 / span 6", "1 / span 4"], "the neighbour has moved aside");
  assert.ok(glides.some(({ from, to, ms }) => from !== to && ms > 0), `it glides there: ${JSON.stringify(glides)}`);
  assert.equal((await read()).revision, saved.revision, "nothing is saved while the card is in the hand");
  await page.keyboard.press("Escape");
  await settled();
  assert.deepEqual(await places(), start, "Escape: every card is back");
  await page.mouse.up();
  assert.equal((await read()).revision, saved.revision, "and nothing was written");

  // Letting go outside Hearth changes nothing either.
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(over[0], y, { steps: 6 }); await page.mouse.move(4, 450, { steps: 6 });
  assert.deepEqual(await cell("notes"), start.notes);
  await page.mouse.up(); await settled();
  assert.deepEqual([await places(), (await read()).revision], [start, saved.revision], "outside: nothing changed");

  // The drop saves exactly what was shown, the unknown fields included; Undo gives all of it back.
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(over[0] + 200, y + 20, { steps: 10 }); await page.mouse.up();
  await hearth.locator(".hearth-toast[data-shown]").waitFor(); await settled();
  const moved = await read();
  assert.deepEqual(moved.layout.cards.map(({ id, grid }) => [id, grid.wide.x, grid.wide.y]), [["tasks", 6, 0], ["notes", 0, 0], ["capture", 0, 4], ["daily", 6, 5]]);
  assert.ok(moved.layout.cards.every(({ later }) => later.kept) && moved.layout.columns.wide === 12, "fields of other versions are kept");
  assert.equal(await overlap(page), false);
  await hearth.locator(".hearth-toast[data-shown]").getByRole("button", { name: "Undo" }).click(); await settled();
  assert.deepEqual([await places(), (await read()).layout], [start, saved.layout], "Undo restores the layout");

  // The card itself can be taken too, not only its handle.
  const head = await hearth.locator('[data-card-id="capture"] .hearth-card-head h2').boundingBox();
  await page.mouse.move(head.x + 20, head.y + 8); await page.mouse.down(); await page.mouse.move(head.x + 20, head.y - 220, { steps: 8 });
  assert.deepEqual([await cell("tasks"), await drop.count()], [["1 / span 6", "5 / span 4"], 1], "the card above makes room below");
  await page.keyboard.press("Escape"); await page.mouse.up(); await settled();

  // Resizing: the others give way, Escape takes it back.
  const corner = await middle(hearth.getByRole("button", { name: "Resize Tasks", exact: true }));
  await page.mouse.move(...corner); await page.mouse.down(); await page.mouse.move(corner[0], corner[1] + 60, { steps: 6 });
  assert.match(await drop.evaluate((node) => node.style.gridRow), /1 \/ span 5/);
  assert.deepEqual(await cell("capture"), ["1 / span 6", "6 / span 4"]);
  await shot("5-resizing");
  await page.keyboard.press("Escape"); await page.mouse.up(); await settled();
  assert.deepEqual([await places(), await read()], [start, await read()]);
  const before = (await read()).revision;
  await page.mouse.move(...corner); await page.mouse.down(); await page.mouse.move(corner[0], corner[1] + 60, { steps: 6 }); await page.mouse.up();
  await page.waitForFunction(async (revision) => (await window.pkmSpike.host.hearthRead()).revision !== revision, before); await settled();
  assert.deepEqual((await read()).layout.cards.map(({ grid }) => [grid.wide.y, grid.wide.h]), [[0, 5], [0, 4], [5, 4], [5, 4]]);

  // By keyboard: arrows show, Escape takes back, Enter keeps.
  await grip.focus();
  const quiet = (await read()).revision;
  await page.keyboard.press("ArrowRight");
  assert.deepEqual([(await cell("tasks"))[0], (await cell("notes"))[0]], ["7 / span 6", "1 / span 6"]);
  await hearth.locator(".hearth-toast[data-shown]").getByText("Tasks: column 7, row 1.").waitFor();
  await page.waitForTimeout(250);
  await shot("6-keyboard");
  await page.keyboard.press("Escape"); await settled();
  assert.deepEqual([(await cell("tasks"))[0], (await read()).revision], ["1 / span 6", quiet]);
  await page.keyboard.press("ArrowRight"); await page.keyboard.press("Enter");
  await page.waitForFunction(async (revision) => (await window.pkmSpike.host.hearthRead()).revision !== revision, quiet); await settled();
  assert.equal((await read()).layout.cards[0].grid.wide.x, 6);
  assert.ok(await grip.evaluate((node) => node === document.activeElement), "the handle keeps the focus for the next move");
  await hearth.getByRole("button", { name: "Done", exact: true }).click();
  await page.waitForTimeout(300);
  await shot("7-done");

  // Nobody there: the embers go out and stop, and a move of the mouse lights them again.
  const running = () => page.evaluate(() => document.querySelector(".hearth-light").getAnimations({ subtree: true }).filter((one) => one instanceof CSSAnimation && one.playState === "running").length);
  assert.ok(await running() > 20, "the fire burns");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.waitForTimeout(1400);
  assert.equal(await running(), 0, "nothing moves behind another window");
  await page.mouse.move(700, 500);
  await page.waitForTimeout(100);
  assert.ok(await running() > 20, "and it burns again");
  assert.deepEqual(errors, []);
  await context.close();
}

async function phone(colorScheme) {
  const { context, page, hearth, read, gear, settled, shot, errors } = await open({ width: 412, height: 915 }, true, colorScheme);
  await hearth.getByRole("button", { name: "Start with four cards" }).click();
  await hearth.locator('article[data-card="daily-note"]').waitFor();
  assert.equal(await page.locator(".hearth-light i").count(), 10, "the phone keeps its ten embers");
  const order = async () => (await read()).layout.cards.toSorted((a, b) => a.phoneOrder - b.phoneOrder).map(({ template }) => template);
  const drawn = () => page.evaluate(() => [...document.querySelectorAll(".hearth-card")].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((node) => node.dataset.card));
  const first = await order(), saved = await read();
  await gear("Edit layout");
  await page.waitForTimeout(400);
  await hearth.locator(".hearth-scroll").evaluate((node) => { node.scrollTop = 0; });
  await shot("3-edit");
  const cdp = await context.newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" || type === "touchCancel" ? [] : [{ x, y }] });
  const [x, y] = await middle(hearth.locator('article[data-card="tasks"] .hearth-grip'));
  const to = (await middle(hearth.locator('article[data-card="quick-capture"]')))[1];
  const drag = async () => { await touch("touchStart", x, y); for (let step = 1; step <= 14; step++) { await touch("touchMove", x, y + (to - y) * step / 14); await page.waitForTimeout(16); } };
  await drag();
  assert.equal(await hearth.locator(".hearth-drop").count(), 1);
  await page.waitForTimeout(250);
  await shot("4-dragging");
  assert.equal((await read()).revision, saved.revision);
  await touch("touchCancel"); await settled();
  assert.deepEqual([await order(), await drawn(), (await read()).revision], [first, first, saved.revision], "a drag that the phone takes away changes nothing");
  await drag(); await touch("touchEnd");
  await page.waitForFunction(async (revision) => (await window.pkmSpike.host.hearthRead()).revision !== revision, saved.revision); await settled();
  const next = await order();
  assert.equal(next[0], "notes"); assert.ok(next.indexOf("tasks") >= 1);
  assert.deepEqual(await drawn(), next, "drawn in the saved order");
  assert.deepEqual((await read()).layout.cards.map(({ grid }) => grid).length, 4);
  await hearth.getByRole("button", { name: "Move Tasks earlier" }).tap();
  await page.waitForFunction(async (count) => JSON.stringify((await window.pkmSpike.host.hearthRead()).layout.cards.toSorted((a, b) => a.phoneOrder - b.phoneOrder).map(({ template }) => template)) !== count, JSON.stringify(next));
  await settled(); await hearth.getByRole("button", { name: "Done", exact: true }).tap();
  await page.waitForTimeout(300);
  await shot("5-done");
  assert.deepEqual(errors, []);
  await context.close();
}

try {
  // Independent browser contexts: side by side they take as long as the slowest.
  const parts = [["decline desktop", "desktop", () => decline(false)], ["decline phone", "phone", () => decline(true)],
    ["desktop dark", "desktop", () => desktop("dark")], ["desktop light", "desktop", () => desktop("light")], ["phone dark", "phone", () => phone("dark")], ["phone light", "phone", () => phone("light")]];
  const chosen = parts.filter(([, kind]) => !only || kind === only);
  const results = [];
  for (let at = 0; at < chosen.length; at += 2) results.push(...await Promise.allSettled(chosen.slice(at, at + 2).map(([, , run]) => run())));
  results.forEach((result, index) => console.log(`${result.status === "fulfilled" ? "ok" : "FAILED"}  ${chosen[index][0]}${result.status === "fulfilled" ? "" : `\n${result.reason.stack}`}`));
  if (results.some(({ status }) => status === "rejected")) process.exitCode = 1;
  else console.log("Hearth arranging checks passed: drag, resize and keyboard move the others aside, leaving changes nothing, an earlier layout opens unchanged, No thanks stays, the fire rests.");
} finally { await browser.close(); server.close(); }
