#!/usr/bin/env node
// The one search, used as a person does: node scripts/web_search_probe.mjs [--browser firefox] [--shots <folder>] [--model <folder>]
// Hearth's field, the switcher, Deep search and the phone give the same notes in
// the same order, show the passage with its words marked, and open the note at
// it. Deep search narrows by type, tag, folder and date and says whether a note
// was found by words or by meaning. The model is offered once with its size,
// its download shows progress and can be stopped, a wrong file is refused, and
// nothing is fetched before the click. With --model (a folder with the pinned
// onnx/model.onnx and tokenizer.json) the real model is downloaded from a local
// stand-in, reads the notes, answers, and is removed in Settings.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { openScreen } from "./web_phone.mjs";

const { values } = parseArgs({ options: { browser: { type: "string", default: "chromium" }, shots: { type: "string" }, model: { type: "string" }, slowmo: { type: "string" } } });
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const base = values.model && path.startsWith("/the-model/") ? resolve(values.model) : dist;
  const file = resolve(base, `.${path === "/" ? "/index.html" : base === dist ? path : path.slice("/the-model".length)}`);
  const info = await stat(file).catch(() => null);
  if (!file.startsWith(`${base}/`) || !info?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;

const filler = (count) => Array.from({ length: count }, (_, at) => `Paragraph ${at + 1} is about the garden and the weather, and nothing else happens in it.`).join("\n\n");
const NOTES = {
  "Trips/Alps by train.md": `---\ntype: trip\ntags: [travel, summer]\nstatus: planned\n---\n# Alps by train\n\n${filler(40)}\n\n## Where to sleep\n\nThe glacier hut above the lake must be booked in March, before the season starts.\n\n${filler(30)}\n`,
  "Trips/Packing list.md": "---\ntype: trip\ntags: [travel]\nstatus: done\n---\n# Packing list\n\nBoots, a rope and a warm sleeping bag for the hut.\n",
  "Home/Electricity.md": "---\ntype: contract\ntags: [home]\nstatus: active\n---\n# Electricity contract\n\nThe supplier raised the monthly price of power. Cancel before the end of November.\n",
  "Home/Heating.md": "---\ntags: [home]\n---\n# Heating\n\nThe boiler makes noise when it is cold outside. Call the plumber.\n",
  "Work/Glacier report.md": "---\ntype: report\ntags: [work/climate]\nstatus: active\ncreated: 2025-02-03\n---\n# Glacier report\n\nMeasurements of ice thickness. The hut served as the base camp.\n",
  "Work/Meeting.md": "# Meeting\n\n- [ ] Send the budget to Marta #task\n- [ ] Book a room #task\n",
  "Recipes/Bread.md": "---\ntype: recipe\ntags: [kitchen]\n---\n# Bread\n\nFlour, water, salt and yeast. Let the dough rest overnight.\n",
  "Data/Hut prices.csv": "hut,price\nLake,40\n",
};
const hub = "https://huggingface.co/**";

async function seed(page) {
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike?.store);
  await page.evaluate(async (notes) => {
    for (const [path, text] of Object.entries(notes)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
  }, NOTES);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store);
}
async function open(options, seedIt = true) {
  const context = await browser.newContext({ reducedMotion: "reduce", ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  const outside = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  context.on("request", (request) => { if (!request.url().startsWith("http://127.0.0.1") && /^https?:/.test(request.url())) outside.push(request.url()); });
  if (seedIt) await seed(page);
  return { context, page, errors, outside };
}
/** The notes a surface lists, once its answer is there and stands still. */
async function listed(rows) {
  let last = "";
  for (let turn = 0; turn < 60; turn += 1) {
    const now = JSON.stringify(await rows.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("title"))));
    if (now === last && now !== "[]") return JSON.parse(now);
    last = now;
    await new Promise((done) => setTimeout(done, 200));
  }
  return JSON.parse(last);
}
const shot = async (page, name) => {
  if (!values.shots) return;
  await mkdir(values.shots, { recursive: true });
  await page.screenshot({ path: join(values.shots, `${name}.png`), animations: "disabled" });
};

const browser = await playwright[values.browser].launch();
const queries = ["hut", "glacier hut", "status:active", "#travel hut", "electr", "lake prices"];
try {
  // ---------- desktop ----------
  const { page, errors, outside, context } = await open({ viewport: { width: 1440, height: 900 } });
  const hearth = page.locator(".hearth .switcher-anchored");
  const hearthField = hearth.getByRole("combobox");
  const deep = page.getByRole("region", { name: "Deep search" });
  const deepField = deep.getByRole("searchbox");
  const dialog = page.getByRole("dialog", { name: "Go to file" });
  const answers = {};

  await hearthField.waitFor();
  for (const query of queries) {
    await hearthField.fill(query);
    answers[query] = await listed(hearth.locator('li[role="option"][title]'));
    assert.ok(answers[query].length > 0, `Hearth finds something for ${query}`);
  }
  assert.deepEqual(answers["hut"].slice(0, 1), ["Data/Hut prices.csv"], "a name comes before text");
  assert.equal(answers["glacier hut"][0], "Work/Glacier report.md");
  assert.deepEqual([...answers["status:active"]].sort(), ["Home/Electricity.md", "Work/Glacier report.md"]);
  assert.deepEqual([...answers["#travel hut"]].sort(), ["Trips/Alps by train.md", "Trips/Packing list.md"]);
  assert.deepEqual(answers["electr"], ["Home/Electricity.md"], "the beginning of a word is enough while typing");

  // Hearth's window: room for several notes with their passages.
  await hearthField.fill("hut");
  await listed(hearth.locator('li[role="option"][title]'));
  const box = await hearth.locator(".switcher-results").boundingBox();
  assert.ok(box.width >= 640, `Hearth's results are ${box.width}px wide`);
  const seen = await hearth.locator('li[role="option"][title]').evaluateAll((rows) => {
    const frame = rows[0].closest(".switcher-results").getBoundingClientRect();
    return rows.filter((row) => row.getBoundingClientRect().bottom <= frame.bottom + 1).length;
  });
  assert.ok(seen >= 4, `Hearth shows ${seen} whole results`);
  assert.ok(box.x >= 0 && box.x + box.width <= 1440 && box.y + box.height <= 900, "the window stays on the screen");
  await shot(page, "desktop-hearth");

  // The passage, its words marked; the task tag stays out of what is shown.
  const row = hearth.locator('li[title="Trips/Alps by train.md"]');
  assert.match(await row.locator(".found-text").textContent(), /glacier hut above the lake/);
  assert.deepEqual(await row.locator("mark").allTextContents(), ["hut"]);

  // A click opens the note at the passage, not at its top.
  await row.click();
  const target = page.locator(".editor, .preview").getByText("The glacier hut above the lake").first();
  await target.waitFor();
  await page.waitForFunction(() => {
    const node = [...document.querySelectorAll("p, .unit, [data-start]")].find((one) => one.textContent.startsWith("The glacier hut above the lake"));
    const top = node?.getBoundingClientRect().top ?? -1;
    return top > 0 && top < innerHeight;
  });

  // The switcher: the same notes in the same order; Enter opens the first one even when it is pressed at once.
  for (const query of queries) {
    await page.keyboard.press("Control+k");
    await dialog.getByRole("combobox").fill(query);
    assert.deepEqual(await listed(dialog.locator('li[role="option"][title]')), answers[query], `the switcher and Hearth agree on ${query}`);
    if (query === "hut") await shot(page, "desktop-switcher");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
  }
  await page.keyboard.press("Control+k");
  await page.keyboard.type("boiler");
  await page.keyboard.press("Enter");
  await page.getByRole("tab", { name: "Heating", selected: true }).waitFor();

  // Deep search.
  await page.locator(".deep-open").click();
  await deepField.waitFor();
  const offer = deep.getByRole("region", { name: "Search by meaning" });
  await offer.waitFor();
  const words = await offer.textContent();
  assert.match(words, /\d+ MB/);
  assert.match(words, /huggingface\.co/);
  assert.match(words, /never leave this device/);
  assert.match(words, /Needs up to 700 MB of memory/, "its memory is said before the download");
  await shot(page, "desktop-deep-start");
  for (const query of queries) {
    await deepField.fill(query);
    assert.deepEqual(await listed(deep.locator(".deep-hit")), answers[query], `Deep search and Hearth agree on ${query}`);
  }
  await deepField.fill("hut");
  await deep.getByRole("heading", { name: "Found by words" }).waitFor();
  assert.match(await deep.locator('[data-by="words"] header').textContent(), /4 notes have your words/);
  await shot(page, "desktop-deep-words");

  // Filters: each narrows, all are offered from the vault, and they clear in one click.
  const pick = (name) => deep.getByRole("combobox", { name, exact: true });
  await pick("Type").selectOption("trip");
  assert.deepEqual((await listed(deep.locator(".deep-hit"))).sort(), ["Trips/Alps by train.md", "Trips/Packing list.md"]);
  await pick("Tag").selectOption("summer");
  await page.waitForFunction(() => document.querySelectorAll(".deep-hit").length === 1);
  await deep.getByRole("button", { name: "Clear filters" }).click();
  await pick("Folder").selectOption("Work");
  await page.waitForFunction(() => document.querySelectorAll(".deep-hit").length === 1);
  await pick("Folder").selectOption("");
  await pick("Date").selectOption("today");
  await page.waitForFunction(() => document.querySelectorAll(".deep-hit").length >= 3);
  await pick("Which date").selectOption("created");
  await pick("Date").selectOption("own");
  await deep.getByLabel("From", { exact: true }).fill("2025-02-01");
  await deep.getByLabel("Through", { exact: true }).fill("2025-02-28");
  await page.waitForFunction(() => document.querySelectorAll(".deep-hit").length === 1);
  assert.deepEqual(await listed(deep.locator(".deep-hit")), ["Work/Glacier report.md"]);
  await deep.getByLabel("Through", { exact: true }).fill("2025-01-01");
  await deep.getByRole("alert").waitFor();
  await deep.getByRole("button", { name: "Clear filters" }).click();
  assert.equal(await pick("Tag").locator('option[value="task"]').count(), 0, "the app's own task tag is no filter");

  // No note has every word: it says so.
  await deepField.fill("boiler yeast");
  await deep.getByRole("heading", { name: "Has some of the words" }).waitFor();
  assert.deepEqual((await listed(deep.locator(".deep-hit"))).sort(), ["Home/Heating.md", "Recipes/Bread.md"]);
  await deepField.fill("qqqqqq");
  await deep.getByText("No notes match.").waitFor();

  // Nothing left the device so far, and the offer, put aside, does not come back by itself.
  assert.deepEqual(outside, []);
  await offer.getByRole("button", { name: "Not now" }).click();
  await offer.waitFor({ state: "detached" });
  await page.reload();
  await page.locator(".deep-open").click();
  await deepField.fill("hut");
  await listed(deep.locator(".deep-hit"));
  assert.equal(await offer.count(), 0);
  await deep.getByRole("button", { name: "Meaning", exact: true }).click();
  await offer.waitFor();

  // The download: stopped by the user, cut off, and with a wrong file. None of them is kept.
  let mode = "slow";
  await context.route(hub, async (route) => {
    if (mode === "slow") return;
    if (mode === "cut") return route.abort("connectionreset");
    return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, body: "not the model" });
  });
  const get = offer.getByRole("button", { name: /^Download/ });
  await get.click();
  await deep.getByText(/Downloading: \d+ MB of \d+ MB/).waitFor();
  await deep.getByRole("progressbar").waitFor();
  await deep.getByRole("button", { name: "Cancel" }).click();
  await get.waitFor();
  assert.deepEqual(await offer.getByRole("alert").allTextContents(), [], "stopping is no error");
  mode = "cut";
  await get.click();
  await offer.getByText("The download stopped.").waitFor();
  mode = "wrong";
  await get.click();
  await offer.getByText("not the expected one").waitFor();
  assert.equal(await page.evaluate(() => caches.has("frostflake-search-model-v2")), false, "a file that fails its check is not kept");
  await deep.getByRole("button", { name: "Words", exact: true }).click();
  assert.ok((await listed(deep.locator(".deep-hit"))).length > 0, "search by words goes on");
  for (const address of outside) assert.match(address, /^https:\/\/huggingface\.co\/hotchpotch\/bekko-embedding-v1-a8m\/resolve\//, "only the model is fetched");

  if (values.model) {
    // Too big for route.fulfill: the page gets them from this server instead.
    await page.evaluate(() => {
      const real = window.fetch.bind(window);
      window.fetch = (url, init) => real(String(url).replace(/^https:\/\/huggingface\.co\/.*\/resolve\/[0-9a-f]+\//, "/the-model/"), init);
    });
    await deep.getByRole("button", { name: "Words and meaning" }).click();
    await deepField.fill("");
    await deep.getByRole("button", { name: "Meaning", exact: true }).click();
    await get.click();
    // Asked before the model is ready, the question is answered once it is.
    await deep.getByRole("button", { name: "Words and meaning" }).click();
    await deepField.fill("my power bill is too expensive");
    await deep.locator('[data-by="meaning"] .deep-hit').first().waitFor();
    const all = Object.keys(NOTES).filter((path) => path.endsWith(".md")).length;
    for (;;) {
      const { state, read } = await page.evaluate(() => window.pkmSpike.host.searchModel.status());
      if (state === "ready" && read?.total === all && read.done === all) break;
      await new Promise((done) => setTimeout(done, 300));
    }
    const near = deep.locator('[data-by="meaning"] .deep-hit');
    await near.first().waitFor();
    assert.equal(await near.first().getAttribute("title"), "Home/Electricity.md");
    await shot(page, "desktop-deep-meaning");
    // The same on the other fields.
    const both = await listed(deep.locator(".deep-hit"));
    await page.keyboard.press("Control+k");
    await dialog.getByRole("combobox").fill("my power bill is too expensive");
    await dialog.getByText("Found by meaning").waitFor();
    assert.deepEqual(await listed(dialog.locator('li[role="option"][title]')), both);
    await page.keyboard.press("Escape");
    // Settings: what it is and takes, and the way to remove it.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByRole("region", { name: "Settings", exact: true });
    await settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Search", exact: true }).click();
    await settings.getByText(/It has read all \d+ notes/).waitFor();
    await shot(page, "desktop-settings");
    await settings.getByRole("button", { name: "Remove…" }).click();
    await settings.getByRole("button", { name: "Remove the model" }).click();
    await settings.getByRole("button", { name: /^Download/ }).waitFor();
    assert.equal(await page.evaluate(() => caches.has("frostflake-search-model-v2")), false);
    assert.equal(await page.evaluate(async () => (await indexedDB.databases?.() ?? []).some(({ name }) => name === "frostflake-search-vectors")), false, "what it computed is gone too");
    await page.keyboard.press("Escape");
  }
  assert.deepEqual(errors, []);
  await context.close();

  // ---------- phone ----------
  const phone = await open({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: values.browser === "chromium" });
  await phone.page.getByRole("button", { name: "Find a note" }).tap();
  const field = phone.page.getByRole("textbox", { name: "Search notes" });
  for (const query of queries) {
    await field.fill(query);
    assert.deepEqual(await listed(phone.page.locator("button.mobile-search-hit[title]")), answers[query], `the phone and Hearth agree on ${query}`);
  }
  await field.fill("glacier hut");
  await listed(phone.page.locator("button.mobile-search-hit[title]"));
  await shot(phone.page, "phone-search");
  const phoneRow = phone.page.locator('button.mobile-search-hit[title="Trips/Alps by train.md"]');
  assert.match(await phoneRow.locator(".found-text").textContent(), /glacier hut above the lake/);
  await phoneRow.tap();
  await phone.page.waitForFunction(() => {
    const node = [...document.querySelectorAll("p, .unit, [data-start]")].find((one) => one.textContent.startsWith("The glacier hut above the lake"));
    const top = node?.getBoundingClientRect().top ?? -1;
    return top > 0 && top < innerHeight;
  });
  await openScreen(phone.page, "Home");
  await phone.page.getByRole("button", { name: "Find a note" }).tap();
  await field.fill("hut");
  await phone.page.getByRole("button", { name: "Deep search" }).tap();
  const phoneDeep = phone.page.getByRole("region", { name: "Deep search" });
  await phoneDeep.waitFor();
  assert.equal(await phoneDeep.getByRole("searchbox").inputValue(), "hut", "what was typed goes along");
  assert.deepEqual(await listed(phoneDeep.locator(".deep-hit")), answers.hut);
  assert.ok(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing sticks out sideways");
  await shot(phone.page, "phone-deep");
  assert.deepEqual(phone.errors, []);
  assert.deepEqual(phone.outside, []);
  await phone.context.close();
  console.log(`web_search_probe: OK (${values.browser}${values.model ? ", with the model" : ""})`);
} finally {
  await browser.close();
  server.close();
}
