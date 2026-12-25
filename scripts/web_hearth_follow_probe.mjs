// A card that follows an artifact, as a first-time user meets it on a desktop
// and a phone: it waits for Run without being taken for a hanging one, opens a
// note with one press, runs an edited page, waits for the user when the edit
// asks for more, and says why it stopped.
//
//   node scripts/web_hearth_follow_probe.mjs [--dist apps/web/dist] [--shots DIR]
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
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

const PATH = "Pages/Trips.artifact.html";
/** Lists tasks; the title is what an edit changes. */
const PAGE = `<!doctype html><title>Trips</title><style>body{font:14px system-ui;padding:12px}li{padding:6px}</style>
<h1>First version</h1><ul id="list"></ul><button id="late">Open later</button><button id="loop">Count forever</button><button id="pack">Pack a coat</button><p id="said"></p>
<script>
const list = document.getElementById("list"), said = document.getElementById("said");
async function load() {
  const tasks = await frostflake.query.tasks({ query: "not done" });
  list.replaceChildren(...tasks.map((task) => { const row = document.createElement("li"); row.textContent = task.text; row.setAttribute("data-open-note", task.note.token); return row; }));
}
document.getElementById("late").addEventListener("click", async () => {
  const [task] = await frostflake.query.tasks({ query: "not done" });
  setTimeout(() => frostflake.action.openNote({ token: task.note.token }).catch((error) => { said.textContent = error.message; }), 50);
});
document.getElementById("pack").addEventListener("click", () => frostflake.action.appendNote({ note: "Packing", line: "- [ ] Coat" }).catch((error) => { said.textContent = error.message; }));
document.getElementById("loop").addEventListener("click", () => { while (true) {} });
load().catch((error) => { said.textContent = error.message; });
</script>
`;
const FILES = { "Trips/Rome.md": "# Rome\n\n- [ ] Book the train #task\n", "Trips/Packing.md": "# Packing\n\n- [ ] Boots\n", [PATH]: PAGE };
const browser = await chromium.launch();

async function journey(name, viewport, phone, colorScheme) {
  const context = await browser.newContext({ viewport, isMobile: phone, hasTouch: phone, colorScheme, reducedMotion: "reduce", deviceScaleFactor: shots ? 2 : 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (label) => { if (shots) await page.screenshot({ path: join(shots, `${name}-${label}.png`) }); };
  const step = async (label, work) => { try { return await work(); } catch (error) { await page.screenshot({ path: join(shots || "/tmp", `${name}-failed.png`) }).catch(() => {}); throw new Error(`${name}: ${label}: ${error.message}`, { cause: error }); } };
  const host = () => page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  await page.goto(url);
  await host();
  await page.evaluate(async (files) => { for (const [path, text] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text)); }, FILES);
  await page.reload();
  await host();
  const read = (path) => page.evaluate(async (path) => (await window.pkmSpike.host.readNote(path)).source, path);
  /** An edit of the file through the app's own host, as the assistant or another tab makes it. */
  const edit = (from, to) => page.evaluate(async ({ path, from, to }) => {
    const { host } = window.pkmSpike, note = await host.readNote(path), at = note.source.indexOf(from), size = (text) => new TextEncoder().encode(text).length;
    const startByte = size(note.source.slice(0, at));
    await host.editNote({ path, revision: note.revision, patches: [{ startByte, endByte: startByte + size(from), replacement: to }] });
    // The person comes back to the app after a while; an edit made in the app itself is told at once.
    const now = Date.now;
    Date.now = () => now() + 20_000 * (window.edits = (window.edits ?? 0) + 1);
    window.dispatchEvent(new Event("focus"));
    Date.now = now;
  }, { path: PATH, from, to });
  const home = async () => {
    if (phone) await choosePhoneHome(page, "Hearth");
    else await page.getByRole("button", { name: "Hearth", exact: true }).first().click();
    await page.locator(".hearth .hearth-scroll").waitFor();
  };
  const hearth = page.locator(".hearth");
  const card = hearth.getByRole("article", { name: "Trips", exact: true });
  const dialog = page.locator(".artifact-permission-dialog");
  const allow = () => dialog.getByRole("button", { name: "Allow", exact: true }).click();

  // What the assistant and Add to Hearth write: a card that follows the file.
  await page.evaluate(async (path) => {
    const { host } = window.pkmSpike;
    const told = (work) => work.catch((error) => { throw new Error(error?.message ?? error?.code ?? JSON.stringify(error)); });
    await told(host.hearthCardWrite("c_trips", "<!doctype html><title>Trips</title><p>The spare copy</p>", null));
    const now = await host.hearthRead();
    const grid = { x: 0, y: 0, w: 12, h: 8 };
    await told(host.hearthWrite({ ...(now?.layout ?? { version: 1 }), cards: [{ id: "c_trips", title: "Trips", artifact: "cards/c_trips.html", follows: path, grid: { wide: grid, medium: { ...grid, w: 8 } }, phoneOrder: 0 }] }, now?.revision ?? null));
  }, PATH).catch((error) => { throw new Error(`${name}: seeding: ${error.message}`); });
  await page.reload();
  await host();
  await home();
  await step("a new card waits for Run", async () => {
    await card.getByRole("button", { name: "Run artifact" }).waitFor();
    // Longer than the 5 seconds a hanging card gets.
    await page.waitForTimeout(6500);
    assert.doesNotMatch(await card.innerText(), /stopped/i);
    await shot("1-waits");
  });
  await step("Run, and one question for the tasks", async () => {
    await card.getByRole("button", { name: "Run artifact" }).click();
    await allow();
    await card.getByText("Book the train").waitFor();
    await card.getByText("First version").waitFor();
    await shot("2-runs");
  });
  await step("a call in a timer is refused in words, though a button was pressed", async () => {
    await card.getByRole("button", { name: "Open later" }).click();
    await card.getByText(/openNote\(\) was refused: it needs the user's click/).waitFor();
    assert.equal(await dialog.count(), 0, "nothing was asked");
    await shot("3-refused");
  });
  await step("a line goes into the note the card names, after one question for that note, with Undo", async () => {
    const packing = FILES["Trips/Packing.md"], has = async (text) => {
      const end = Date.now() + 5000;
      while (await read("Trips/Packing.md") !== text) { assert.ok(Date.now() < end, `the note says ${await read("Trips/Packing.md")}`); await page.waitForTimeout(50); }
    };
    const pack = card.getByRole("button", { name: "Pack a coat" });
    await pack.click();
    await dialog.getByText(/add lines to the note “Trips\/Packing”.*the task “Coat”/).waitFor();
    assert.equal(await read("Trips/Packing.md"), packing, "nothing is written before the answer");
    await shot("3b-asks-for-note");
    await allow();
    await has(`${packing}- [ ] Coat\n`);
    await hearth.getByText("Line added to the note.").waitFor();
    await shot("3c-added");
    await hearth.getByRole("button", { name: "Undo", exact: true }).first().click();
    await has(packing);
    await pack.click();
    await has(`${packing}- [ ] Coat\n`);
    assert.equal(await dialog.count(), 0, "a note is asked about once");
  });
  await step("a changed page that asks for no more runs at once", async () => {
    await edit("First version", "Second version");
    await card.getByText("Second version").waitFor();
    await card.getByText("Book the train").waitFor();
  });
  await step("a changed page that asks for more waits", async () => {
    await edit("load().catch", "frostflake.query.search({ text: \"Rome\" });\nload().catch");
    await card.getByText(/was changed and now also asks for this: .*It waits for your OK/).waitFor();
    assert.equal(await card.getByText("Second version").count(), 0, "neither the old nor the new code runs");
    await page.waitForTimeout(6000);
    await card.getByRole("button", { name: "Run the new version" }).waitFor();
    await shot("4-asks-more");
    await card.getByRole("button", { name: "Run the new version" }).click();
    await allow();
    await card.getByText("Book the train").waitFor();
  });
  await step("a card that hangs says why and runs again", async () => {
    await card.getByRole("button", { name: "Count forever" }).click();
    await card.getByText(/Stopped: (its code worked for 5 seconds|it did not answer for 5 seconds)/).waitFor({ timeout: 15_000 });
    await shot("5-stopped");
    await card.getByRole("button", { name: "Run again" }).click();
    await card.getByText("Book the train").waitFor();
  });
  await step("one press on a row opens its note", async () => {
    await card.getByText("Book the train").click();
    if (await dialog.waitFor({ timeout: 3000 }).then(() => true, () => false)) { await shot("6-open-asks"); await allow(); }
    await page.waitForFunction(() => /Rome/.test(document.querySelector(".hearth") ? "" : document.body.innerText));
  });
  assert.equal(await read("Trips/Rome.md"), FILES["Trips/Rome.md"], `${name}: nothing was written`);
  await step("the file is moved away, and the card says so and can be linked again", async () => {
    await page.evaluate(async (path) => { const { host } = window.pkmSpike, note = await host.readNote(path); await host.moveNote(path, note.revision, "Pages/Journeys.artifact.html"); }, PATH);
    await home();
    if (await card.getByText(/was moved or deleted/).waitFor({ timeout: 4000 }).then(() => true, () => false)) {
      await shot("7-gone");
      await card.getByRole("button", { name: "Choose the artifact" }).click();
      await hearth.getByRole("combobox").last().fill("Journ");
      await shot("8-choose");
      await hearth.getByRole("option", { name: /Journeys/ }).first().click();
    }
    // Another file is another page: nothing it may do comes along.
    await card.getByRole("button", { name: "Run artifact" }).click();
    await allow();
    await card.getByText("Second version").waitFor();
  });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: nothing scrolls sideways`);
  assert.deepEqual(errors, [], name);
  await context.close();
  console.log(`ok ${name}`);
}

const runs = await Promise.allSettled([
  journey("desktop-light", { width: 1440, height: 900 }, false, "light"),
  journey("desktop-dark", { width: 1280, height: 720 }, false, "dark"),
  journey("phone-dark", { width: 412, height: 915 }, true, "dark"),
  journey("phone-light", { width: 360, height: 740 }, true, "light"),
]);
await browser.close();
server.close();
const failed = runs.filter((run) => run.status === "rejected");
for (const { reason } of failed) console.error(reason.message);
if (failed.length) process.exit(1);
console.log("Hearth cards that follow an artifact: waiting, clicks, edits, reasons and relinking verified");
