// The built-in Hearth cards as a first-time user meets them, on a desktop and a
// phone: nothing asks, nothing in the vault changes before a press, every
// change can be undone, and typed text is never lost.
//
//   node scripts/web_hearth_cards_1222.mjs [--dist apps/web/dist] [--shots DIR]
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { choosePhoneHome } from "./web_phone.mjs";

const option = (name, fallback) => { const at = process.argv.indexOf(name); return at < 0 ? fallback : process.argv[at + 1]; };
const dist = resolve(option("--dist", "apps/web/dist"));
const shots = option("--shots", "");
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
const day = (offset) => { const date = new Date(); date.setHours(12, 0, 0, 0); date.setDate(date.getDate() + offset); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; };
const FILES = {
  "Projects/Website relaunch.md": `---\nstatus: active\n---\n\n# Website relaunch\n\nThe new site goes live in January.\n\n- [ ] Review the landing page copy [due:: ${day(-2)}] #task\n- [ ] Send the invoice [due:: ${day(0)}] #task\n- [ ] Pick photos [due:: ${day(3)}] #task\n`,
  "Recipes/Sourdough.md": "# Sourdough\n\nFeed the starter the evening before.\n",
  [`Daily/${day(0)}.md`]: "Slept well.\n",
  [`Daily/${day(-7)}.md`]: "Train to Brno.\n",
};
const browser = await chromium.launch();

async function journey(name, viewport, phone, colorScheme) {
  const context = await browser.newContext({ viewport, isMobile: phone, hasTouch: phone, colorScheme, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => { errors.push(`asked: ${dialog.message()}`); void dialog.dismiss(); });
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  await page.evaluate(async (files) => {
    for (const [path, text] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
  }, FILES);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  const read = (path) => page.evaluate(async (path) => (await window.pkmSpike.host.readNote(path)).source, path);
  const vault = () => page.evaluate(async () => {
    const host = window.pkmSpike.host, all = {};
    for (const path of (await host.listPaths()).filter((path) => !path.startsWith(".")).sort()) all[path] = (await host.readNote(path)).source;
    return all;
  });
  const before = await vault();
  if (phone) await choosePhoneHome(page, "Hearth");
  else await page.getByRole("button", { name: "Hearth", exact: true }).first().click();
  const hearth = page.locator(".hearth");
  const card = (template) => hearth.locator(`article[data-card="${template}"]`);
  const toast = hearth.locator(".hearth-toast");
  const shot = async (label) => { if (shots) await page.screenshot({ path: join(shots, `${name}-${label}.png`) }); };
  const wide = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth
    && [...document.querySelectorAll(".hearth-card-body")].every((body) => body.scrollWidth <= body.clientWidth + 1)), `${name}: nothing scrolls sideways`);
  // Cards off the screen are stopped; one is ready again once its last picture is live.
  const ready = async (template) => {
    const live = () => page.evaluate((template) => !!document.querySelector(`article[data-card="${template}"] .artefact-frame:not([inert]) > main[aria-busy="false"]`), template);
    for (const until = Date.now() + 12_000; ;) {
      // Cards above it can still grow and push it out of view again.
      await card(template).scrollIntoViewIfNeeded();
      // The page learns that a card came into view a frame later; ask after that.
      await page.waitForTimeout(250);
      if (await live()) return;
      assert.ok(Date.now() < until, `${name}: ${template} did not come to life`);
    }
  };
  const add = async (title) => {
    await hearth.getByLabel("Hearth settings", { exact: true }).click();
    await hearth.locator(".hearth-options").getByRole("button", { name: "Add a card", exact: true }).click();
    await hearth.getByRole("dialog", { name: "Add a card" }).getByRole("button", { name: `Add ${title}`, exact: true }).click();
  };

  // One press on an empty Hearth gives four working cards.
  await hearth.getByRole("button", { name: "Start with four cards" }).click();
  await card("tasks").getByRole("button", { name: "Complete Review the landing page copy" }).waitFor();
  await ready("daily-note");
  await card("daily-note").getByText("Slept well.").waitFor();
  await add("This week");
  await card("upcoming").getByRole("button", { name: /1 task, daily note/ }).waitFor();
  assert.ok(await card("upcoming").evaluate((node) => { const box = node.getBoundingClientRect(); return box.top < innerHeight && box.bottom > 0; }), `${name}: the added card is in view`);
  await add("Look back");
  await card("resurface").getByText("A week ago").waitFor();
  await add("Note");
  await hearth.getByRole("combobox", { name: "Choose a note" }).fill("sour");
  await hearth.getByRole("option", { name: /Sourdough/ }).waitFor();
  await page.keyboard.press("Enter");
  await hearth.getByRole("article", { name: "Sourdough", exact: true }).getByText("Feed the starter").waitFor();
  await add("Habits");
  await hearth.getByLabel("Habit 1", { exact: true }).fill("Read");
  await hearth.getByRole("button", { name: "Add habits", exact: true }).click();
  await ready("habit");
  await card("habit").getByText("No streak yet").waitFor();
  await wide();
  // Coming back to the app reads again. Still nothing has been written.
  await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("focus")); });
  await page.waitForTimeout(500);
  assert.deepEqual(await vault(), before, `${name}: showing cards changed the vault`);
  assert.equal(await page.locator(".artifact-permission-dialog").count(), 0, `${name}: a built-in card asked for permission`);
  await shot("cards");

  // A tick writes one property, and the day it edits its own date; Undo takes it back, to the byte.
  await ready("habit");
  await card("habit").getByRole("button", { name: `Tick Read, ${day(0)}` }).click();
  await card("habit").getByText("Streak: 1 day").waitFor();
  assert.equal(await read(`Daily/${day(0)}.md`), `---\nread: true\ndate: ${day(0)}\n---\nSlept well.\n`);
  await toast.getByText("Habit saved.").waitFor();
  await toast.getByRole("button", { name: "Undo" }).click();
  await toast.getByText("Undone.").waitFor();
  await card("habit").getByText("No streak yet").waitFor();
  assert.deepEqual(await vault(), before, `${name}: Undo of a habit restores the note`);

  // The same for a task.
  await ready("tasks");
  await card("tasks").getByRole("button", { name: "Complete Send the invoice" }).click();
  await toast.getByText("Task updated.").waitFor();
  assert.match(await read("Projects/Website relaunch.md"), /- \[x\] Send the invoice/);
  await toast.getByRole("button", { name: "Undo" }).click();
  await toast.getByText("Undone.").waitFor();
  await card("tasks").getByRole("button", { name: "Complete Send the invoice" }).waitFor();
  assert.deepEqual(await vault(), before, `${name}: Undo of a task restores the note`);

  // Fast typing keeps every letter; the draft survives scrolling and leaving.
  const text = "Fast typing must keep every single letter in order";
  const field = card("quick-capture").getByPlaceholder("Write a quick note");
  await ready("quick-capture");
  await field.click();
  await page.keyboard.type(text);
  assert.equal(await field.inputValue(), text);
  await page.waitForTimeout(300);
  assert.equal(await field.inputValue(), text, `${name}: an echo changed the text`);
  if (phone) await page.locator(".phone-shell nav").getByRole("button", { name: "Explorer", exact: true }).click();
  else await page.getByRole("button", { name: "Deep search" }).first().click();
  await hearth.waitFor({ state: "detached" });
  if (phone) await page.locator(".phone-shell nav").getByRole("button", { name: "Home", exact: true }).click();
  else await page.getByRole("button", { name: "Hearth", exact: true }).first().click();
  await ready("quick-capture");
  await page.waitForFunction((text) => document.querySelector('article[data-card="quick-capture"] textarea')?.value === text, text);
  assert.deepEqual(await vault(), before, `${name}: a draft is not a note`);
  await field.click();
  await page.keyboard.press("Control+Enter");
  await card("quick-capture").getByText("Saved to Inbox.").waitFor();
  assert.equal(await field.inputValue(), "");
  const added = Object.keys(await vault()).filter((path) => !(path in before));
  assert.equal(added.length, 1, `${name}: one capture, one note: ${added}`);
  await toast.getByRole("button", { name: "Undo" }).click();
  await toast.getByText("Undone.").waitFor();
  assert.deepEqual(await vault(), before, `${name}: Undo removes the captured note`);

  // The line for today goes to the end of today's note.
  await ready("daily-note");
  await card("daily-note").getByPlaceholder("Add a line to today").fill("Bought bread");
  await page.keyboard.press("Enter");
  await card("daily-note").getByText("Added to today’s note.").waitFor().catch(async (error) => { throw new Error(`${name}: ${await card("daily-note").innerText()} / ${await toast.innerText()}`, { cause: error }); });
  assert.equal(await read(`Daily/${day(0)}.md`), "Slept well.\n\nBought bread\n");
  await toast.getByRole("button", { name: "Undo" }).click();
  await toast.getByText("Undone.").waitFor();
  assert.deepEqual(await vault(), before, `${name}: Undo removes the line`);

  // The card menu fits on the screen; on the phone it is a sheet that Back closes.
  await card("resurface").locator(".hearth-card-actions > summary").click();
  const menu = card("resurface").locator(".hearth-card-actions__menu");
  await menu.waitFor();
  await page.waitForTimeout(350);
  const box = await menu.boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= viewport.height + 1 && box.x >= 0 && box.x + box.width <= viewport.width + 1, `${name}: the menu is cut off: ${JSON.stringify(box)}`);
  assert.ok(await menu.getByRole("button", { name: "Remove card" }).evaluate((node) => {
    node.scrollIntoView({ block: "nearest" });
    const at = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2));
  }), `${name}: the last command can be pressed`);
  await shot("menu");
  if (phone) {
    await page.goBack();
    await menu.waitFor({ state: "hidden" });
    assert.equal(await hearth.count(), 1, `${name}: Back closed only the sheet`);
    // The habits stand below the first view: without them there is nothing to measure.
    await page.locator('.hearth-card-body button[data-ui="tick"]').first().waitFor({ state: "attached" });
    const small = await page.evaluate(() => [...document.querySelectorAll('.hearth-card-body button[data-ui]:not([data-ui="check"]):not([data-ui="meta"] *)')]
      .filter((node) => node.offsetParent && node.getBoundingClientRect().height < 36).map((node) => node.outerHTML.slice(0, 90)));
    assert.deepEqual(small, [], `${name}: controls too small for a finger`);
  } else await page.keyboard.press("Escape");
  await wide();

  // A failed restore says so, keeps its dialog and replaces nothing.
  const cards = await hearth.locator(".hearth-card").count();
  await page.evaluate(() => { const host = window.pkmSpike.host; host.__write = host.hearthWrite; host.hearthWrite = async () => { throw new Error("synthetic full disk"); }; });
  await hearth.getByLabel("Hearth settings", { exact: true }).click();
  await hearth.getByRole("button", { name: "Restore default layout" }).click();
  const restore = page.getByRole("dialog", { name: "Restore default layout" });
  await restore.getByRole("button", { name: "Restore default layout" }).click();
  await restore.getByRole("alert").waitFor();
  assert.equal(await hearth.getByText("Default layout restored.").count(), 0);
  await restore.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await hearth.locator(".hearth-card").count(), cards);
  assert.deepEqual(errors, [], name);
  await context.close();
  console.log(`ok ${name}`);
}

const runs = await Promise.allSettled([
  journey("desktop-light", { width: 1440, height: 900 }, false, "light"),
  journey("desktop-short-dark", { width: 1280, height: 720 }, false, "dark"),
  journey("phone-dark", { width: 412, height: 915 }, true, "dark"),
  journey("phone-narrow-light", { width: 320, height: 640 }, true, "light"),
]);
await browser.close();
server.close();
const failed = runs.filter((run) => run.status === "rejected");
for (const { reason } of failed) console.error(reason);
if (failed.length) process.exit(1);
console.log("Hearth cards: first use, no questions, Undo, drafts, menus and failed restore verified");
