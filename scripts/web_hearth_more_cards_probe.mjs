// Month, List, Focus timer and Clock as a first-time user meets them, on a
// desktop and a phone: no question, no request to any other machine, nothing
// in a note before a press, and Undo puts back every byte.
//
//   node scripts/web_hearth_more_cards_probe.mjs [--dist apps/web/dist] [--shots DIR]
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { choosePhoneHome } from "./web_phone.mjs";

const option = (name, fallback) => { const at = process.argv.indexOf(name); return at < 0 ? fallback : process.argv[at + 1]; };
const dist = resolve(option("--dist", "apps/web/dist"));
const shots = option("--shots", "");
const { chromium } = createRequire(resolve("apps/web/package.json"))("playwright");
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
const two = (number) => String(number).padStart(2, "0");
const now = new Date(), today = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
const SHOPPING = "# Shopping\r\n\r\nFor the weekend.\r\n\r\n- [ ] Milk\r\n- [x] Bread\r\n- [ ] Call the baker #task\r\n";
const FILES = {
  "Shopping.md": SHOPPING,
  "Projects/Website.md": `# Website\n\n- [ ] Send the invoice [due:: ${today}] #task\n`,
  [`Daily/${today}.md`]: "Slept well.\n",
};
const browser = await chromium.launch();

async function journey(name, viewport, phone, colorScheme) {
  const context = await browser.newContext({ viewport, isMobile: phone, hasTouch: phone, colorScheme, reducedMotion: "reduce", deviceScaleFactor: shots ? 2 : 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => { errors.push(`asked: ${dialog.message()}`); void dialog.dismiss(); });
  context.on("request", (request) => { if (!/^(?:http:\/\/127\.0\.0\.1:|data:|blob:)/.test(request.url())) errors.push(`network: ${request.url()}`); });
  const ready = () => page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  await page.goto(url);
  await ready();
  await page.evaluate(async (files) => {
    for (const [path, text] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
  }, FILES);
  await page.reload();
  await ready();
  const vault = () => page.evaluate(async () => {
    const host = window.pkmSpike.host, all = {};
    for (const path of (await host.listPaths()).filter((path) => !path.startsWith(".")).sort()) all[path] = (await host.readNote(path)).source;
    return all;
  });
  const before = await vault();
  const hearth = page.locator(".hearth"), toast = hearth.locator(".hearth-toast");
  const card = (template) => hearth.locator(`article[data-card="${template}"]`);
  const shot = async (label) => { if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: join(shots, `${name}-${label}.png`) }); } };
  const show = async (template) => {
    // The cards above grow while they load and push this one out of view again,
    // where it rests by design: so scroll after it, as a person does.
    const runs = card(template).locator('.artefact-frame:not([inert]) > main[aria-busy="false"]');
    for (const end = Date.now() + 12_000; ;) {
      await card(template).scrollIntoViewIfNeeded();
      try { return await runs.waitFor({ timeout: 1_000 }); } catch (error) { if (Date.now() > end) throw error; }
    }
  };
  const undo = async () => { await toast.getByRole("button", { name: "Undo" }).click(); await toast.getByText("Undone.").waitFor(); };
  const add = async (title) => {
    await hearth.getByLabel("Hearth settings", { exact: true }).click();
    await hearth.locator(".hearth-options").getByRole("button", { name: "Add a card", exact: true }).click();
    if (title === "Month") await shot("library");
    await hearth.getByRole("dialog", { name: "Add a card" }).getByRole("button", { name: `Add ${title}`, exact: true }).click();
  };
  if (phone) await choosePhoneHome(page, "Hearth");
  else await page.getByRole("button", { name: "Hearth", exact: true }).first().click();

  await add("Month");
  await show("month");
  assert.equal(await card("month").getByRole("button", { name: /^\w+day, \w+ \d+/ }).count(), new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate(), `${name}: every day of the month`);
  if (!phone) assert.ok(await card("month").evaluate((node) => { const body = node.querySelector(".hearth-card-body").getBoundingClientRect();
    return [...node.querySelectorAll('[data-ui="day"]')].every((day) => day.getBoundingClientRect().bottom <= body.bottom + 1); }), `${name}: the whole month is in sight`);
  await card("month").getByRole("button", { name: /, 1 task, daily note$/ }).waitFor();
  await card("month").getByText("Send the invoice").waitFor();
  await card("month").getByRole("button", { name: "Next month" }).click();
  await card("month").getByRole("button", { name: "Today", exact: true }).click();
  await card("month").getByText("Send the invoice").waitFor();

  await add("List");
  await hearth.getByRole("combobox", { name: "Choose a note" }).fill("shop");
  await hearth.getByRole("option", { name: /Shopping/ }).click();
  await show("list");
  await card("list").getByText("Milk", { exact: true }).waitFor();

  await add("Focus timer");
  await show("timer");
  assert.equal(await card("timer").getByRole("timer").innerText(), "25:00");
  await add("Clock");
  await show("clock");
  const expected = await page.evaluate(() => { const at = new Date(), hour12 = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12;
    return hour12 ? `${at.getHours() % 12 || 12}:` : `${String(at.getHours()).padStart(2, "0")}:`; });
  assert.ok((await card("clock").innerText()).includes(expected), `${name}: the clock tells this device's hour`);
  await shot("cards");
  assert.deepEqual(await vault(), before, `${name}: showing cards changed a note`);

  // A plain checkbox gets its mark and nothing else; Undo gives back the bytes.
  await show("list");
  await card("list").getByRole("button", { name: "Tick Milk" }).click();
  await toast.getByText("Task updated.").waitFor();
  assert.equal((await vault())["Shopping.md"], SHOPPING.replace("- [ ] Milk", "- [x] Milk"));
  await undo();
  assert.deepEqual(await vault(), before, `${name}: Undo of a tick`);
  await card("list").getByLabel("Add to the list").fill("Eggs");
  await page.keyboard.press("Enter");
  await toast.getByText("Line added to the note.").waitFor();
  assert.equal((await vault())["Shopping.md"], `${SHOPPING}- [ ] Eggs\r\n`);
  await card("list").getByText("Eggs", { exact: true }).waitFor();
  await undo();
  assert.deepEqual(await vault(), before, `${name}: Undo of a new entry`);
  await card("list").getByRole("button", { name: "Show 1 ticked" }).click();
  await card("list").getByText("Bread", { exact: true }).waitFor();

  // The timer counts by itself and is still right after the app was closed.
  await show("timer");
  await card("timer").getByRole("button", { name: "Start", exact: true }).click();
  await card("timer").getByText(/^24:5\d$/).waitFor();
  await show("clock");
  await card("clock").getByRole("button", { name: "Add a city" }).click();
  await card("clock").getByLabel("Find a city").click();
  await page.keyboard.type("tok");
  await card("clock").getByRole("button", { name: "Tokyo", exact: true }).click();
  await card("clock").getByRole("button", { name: "Remove Tokyo" }).waitFor();
  await card("clock").getByRole("button", { name: "Done" }).click();
  const tokyo = await page.evaluate(() => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tokyo", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
  const row = await card("clock").locator('[data-ui="row"]').innerText();
  assert.ok(row.includes(`${tokyo}:`) || row.includes(`${Number(tokyo) % 12 || 12}:`), `${name}: Tokyo is at ${tokyo}, the card says ${row}`);
  await shot("used");
  await page.reload();
  await ready();
  if (!await hearth.count()) await page.getByRole("button", { name: phone ? "Home" : "Hearth", exact: true }).first().click();
  await show("timer");
  await card("timer").getByText(/^24:\d\d$/).waitFor();
  await card("timer").getByRole("button", { name: "Pause" }).click();
  await card("timer").getByText("Paused").waitFor();
  await show("clock");
  await card("clock").getByText("Tokyo").waitFor();
  assert.deepEqual(await vault(), before, `${name}: the timer and the clock keep their own data out of the notes`);

  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth
    && [...document.querySelectorAll(".hearth-card-body")].every((body) => body.scrollWidth <= body.clientWidth + 1)), `${name}: nothing scrolls sideways`);
  if (phone) {
    const small = await page.evaluate(() => [...document.querySelectorAll('.hearth-card-body button[data-ui]:not([data-ui="check"]):not([data-ui="meta"] *)')]
      .filter((node) => node.offsetParent && node.getBoundingClientRect().height < 36).map((node) => node.outerHTML.slice(0, 90)));
    assert.deepEqual(small, [], `${name}: controls too small for a finger`);
  }
  assert.equal(await page.locator(".artifact-permission-dialog").count(), 0, `${name}: a built-in card asked for permission`);
  assert.deepEqual(errors, [], name);
  await context.close();
  console.log(`ok ${name}`);
}

const runs = await Promise.allSettled([
  journey("desktop-light", { width: 1440, height: 900 }, false, "light"),
  journey("desktop-dark", { width: 1440, height: 900 }, false, "dark"),
  journey("phone-dark", { width: 412, height: 915 }, true, "dark"),
  journey("phone-narrow-light", { width: 320, height: 640 }, true, "light"),
]);
await browser.close();
server.close();
const failed = runs.filter((run) => run.status === "rejected");
for (const { reason } of failed) console.error(reason);
if (failed.length) process.exit(1);
console.log("Hearth cards Month, List, Focus timer and Clock: no question, no network, Undo to the byte, kept over a restart");
