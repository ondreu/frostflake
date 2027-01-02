#!/usr/bin/env node
// The picture cards of Hearth (Snowflake, Valley, Constellation, Snow globe,
// Breathe) as a first-time user meets them: found in the library, added with a
// press, used, on a desktop and a phone, light and dark, in an empty vault, a
// small one and one of 10,000 notes. No question, no request to any other
// machine, no change of a note before a press, Undo puts every byte back, and
// nothing moves or works while nobody can see it. Synthetic notes only.
//
//   node scripts/web_hearth_showcase_probe.mjs [--dist DIR] [--shots DIR] [--only NAME] [--measure]
//
// --measure reports pictures a second with all cards in view and the CPU slowed
// down four times; a machine without a graphics card draws in software, so that
// it is a number to compare and no check.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { choosePhoneHome } from "./web_phone.mjs";

const option = (name, fallback) => { const at = process.argv.indexOf(name); return at < 0 ? fallback : process.argv[at + 1]; };
const dist = resolve(option("--dist", "apps/web/dist")), shots = option("--shots", ""), only = option("--only", "");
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
const day = (offset) => { const at = new Date(); at.setHours(12); at.setDate(at.getDate() + offset);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`; };
const TITLES = { snowflake: "Snowflake", valley: "Valley", constellation: "Constellation", "snow-globe": "Snow globe", breathe: "Breathe" };
const NAMES = ["Garden plan", "Seed list", "Greenhouse", "Trip to Brno", "Packing list", "Reading list", "Recipes", "Winter soup", "House repairs", "Budget"];
const SMALL = {
  "Garden plan.md": "# Garden plan\n\nSee [[Seed list]], [[Greenhouse]] and [[Budget]].\n\n- [ ] Order the larch beams #task \u{1F4C5} " + day(0) + "\n- [ ] Call the neighbour #task \u{1F4C5} " + day(-1) + "\n",
  "Seed list.md": "# Seed list\n\nFor the [[Greenhouse]].\n", "Greenhouse.md": "# Greenhouse\n\n[[House repairs]]\n",
  "Trip to Brno.md": "# Trip to Brno\n\n[[Packing list]] and [[Budget]]\n\n- [ ] Book the hut #task \u{1F4C5} " + day(0) + "\n", "Packing list.md": "# Packing list\n",
  "Reading list.md": "# Reading list\n", "Recipes.md": "# Recipes\n\n[[Winter soup]]\n", "Winter soup.md": "# Winter soup\n\n[[Seed list]]\n",
  "House repairs.md": "# House repairs\n\n[[Budget]]\n", "Budget.md": "# Budget\n",
  "Log.md": "# Log\n\n" + [[-6, 1], [-4, 5], [-3, 2], [-1, 3], [0, 4]].flatMap(([offset, count]) => Array.from({ length: count }, (_, at) => `- [x] Step ${at} #task ✅ ${day(offset)}`)).join("\n") + "\n",
  ...Object.fromEntries([-365, -5, -3, -1, 0].map((offset) => [`Daily/${day(offset)}.md`, "A quiet day.\n"])),
};
const many = () => ({ ...SMALL, ...Object.fromEntries(Array.from({ length: 10_000 - Object.keys(SMALL).length }, (_, at) =>
  [`Archive/${at % 100}/Note ${at}.md`, `# Note ${at}\n\nSee [[Note ${(at * 7 + 1) % 9_000}]].\n${at % 20 ? "" : `\n- [x] Old step ${at} #task ✅ ${day(-10 - at % 280)}\n`}${at % 500 ? "" : `\n- [ ] Look at ${at} #task \u{1F4C5} ${day(1 + at % 30)}\n`}`])) });
const DESKTOP = { width: 1440, height: 1180 }, PHONE = { width: 412, height: 915 };
const browser = await chromium.launch();

/** A page with a vault of these files and Hearth open. */
async function start(name, { files = {}, phone = false, scheme = "light", still = false }) {
  const context = await browser.newContext({ serviceWorkers: "block", viewport: phone ? PHONE : DESKTOP, isMobile: phone, hasTouch: phone, colorScheme: scheme, reducedMotion: still ? "reduce" : "no-preference", deviceScaleFactor: shots ? 2 : 1 });
  const page = await context.newPage(), errors = [], scripts = [];
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (/violates|Content Security/.test(message.text())) errors.push(message.text()); });
  page.on("dialog", (dialog) => { errors.push(`asked: ${dialog.message()}`); void dialog.dismiss(); });
  context.on("request", (request) => { scripts.push(new URL(request.url()).pathname); if (!/^(?:http:\/\/127\.0\.0\.1:|data:|blob:)/.test(request.url())) errors.push(`network: ${request.url()}`); });
  const ready = () => page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  await page.goto(url);
  await ready();
  const entries = Object.entries(files), began = Date.now();
  for (let at = 0; at < entries.length; at += 1_000) await page.evaluate(async (part) => {
    const encoder = new TextEncoder(), { store } = window.pkmSpike;
    await Promise.all(part.map(([path, text]) => store.put(path, encoder.encode(text))));
  }, entries.slice(at, at + 1_000));
  // What this device remembers of the notes opened in the last days.
  if (files["Garden plan.md"]) await page.evaluate((paths) => localStorage.setItem(`frostflake.hearth.note-opens.spike-${window.pkmSpike.store.kind}`,
    JSON.stringify(paths.map((path, at) => ({ path, at: Date.now() - (paths.length - at) * 60_000 })))), NAMES.map((title) => `${title}.md`));
  await page.reload();
  await ready();
  if (entries.length > 1_000) console.log(`${name}: ${entries.length} notes written and opened in ${Math.round((Date.now() - began) / 1_000)} s`);
  const hearth = page.locator(".hearth");
  const card = (template) => hearth.locator(`article[data-card="${template}"]`);
  const open = async () => { if (phone) await choosePhoneHome(page, "Hearth"); else await page.getByRole("button", { name: "Hearth", exact: true }).first().click(); await hearth.waitFor(); };
  const show = async (template) => {
    const running = card(template).locator('.artefact-frame:not([inert]) > main[aria-busy="false"]');
    for (const end = Date.now() + 25_000; ;) {
      await card(template).scrollIntoViewIfNeeded();
      try { await running.waitFor({ timeout: 1_500 }); return; } catch (error) { if (Date.now() > end) throw error; }
    }
  };
  const library = async () => {
    await hearth.getByLabel("Hearth settings", { exact: true }).click();
    await hearth.locator(".hearth-options").getByRole("button", { name: "Add a card", exact: true }).click();
    return hearth.getByRole("dialog", { name: "Add a card" });
  };
  const shot = async (label, target = page) => { if (shots) { await page.waitForTimeout(900); await target.screenshot({ path: join(shots, `${name}-${label}.png`) }); } };
  const vault = () => page.evaluate(async () => {
    const { host } = window.pkmSpike, all = {};
    for (const path of (await host.listPaths()).filter((path) => !path.startsWith(".")).sort()) all[path] = (await host.readNote(path)).source;
    return all;
  });
  return { context, page, errors, scripts, hearth, card, open, show, library, shot, vault };
}

async function addAll(at) {
  for (const [id, title] of Object.entries(TITLES)) {
    const dialog = await at.library();
    await dialog.getByRole("button", { name: `Add ${title}`, exact: true }).click();
    await at.show(id);
  }
}

async function journey(name, options) {
  const at = await start(name, options), { page, errors, hearth, card, show, shot } = at, full = Boolean(options.files), phone = options.phone;
  const big = Object.keys(options.files ?? {}).length > 1_000;
  const before = big ? null : await at.vault();
  await at.open();
  assert.ok(!at.scripts.some((path) => /hearth-(?:showcase|previews)/.test(path)), `${name}: the sources of these cards wait until they are needed`);
  const workers = page.workers().length, dialog = await at.library();
  await dialog.getByRole("heading", { name: "Pictures" }).waitFor();
  await dialog.locator("[data-preview=breathe]").waitFor();
  assert.equal(await dialog.locator("[data-preview]").count(), 5);
  assert.ok(await dialog.evaluate((node) => node.querySelector("[data-preview]").getBoundingClientRect().top < node.querySelector(".hearth-library__item:not(.hearth-library__picture)").getBoundingClientRect().top), `${name}: pictures come first`);
  assert.equal(page.workers().length, workers, `${name}: a preview runs no card`);
  await shot("library");
  await dialog.getByPlaceholder("Search cards").fill("globe");
  await dialog.getByRole("button", { name: "Add Snow globe" }).waitFor();
  assert.equal(await dialog.locator("[data-preview]").count(), 1, `${name}: the search looks through them too`);
  await dialog.getByRole("button", { name: "Close" }).click();
  await addAll(at);
  const hidesNothing = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  assert.ok(await hidesNothing(), `${name}: nothing stands out of the page`);
  if (!phone) { await page.locator(".hearth-scroll").evaluate((node) => node.scrollTo(0, 0)); await shot("cards"); }
  for (const id of Object.keys(TITLES)) { await show(id); await shot(id, card(id)); }

  await show("snowflake");
  if (full) {
    await card("snowflake").getByText("4 tasks finished · daily note").waitFor();
    const old = card("snowflake").getByRole("button", { name: /, 3 tasks finished, daily note$/ }).first();
    await old.click();
    await card("snowflake").getByText("3 tasks finished · daily note").waitFor();
    assert.equal(await old.getAttribute("aria-pressed"), "true");
  } else await card("snowflake").getByText("Finish a task and it grows").waitFor();

  await show("valley");
  if (full) {
    await card("valley").getByText(/^\d+ tasks for today$/).waitFor();
    const lit = card("valley").getByRole("button", { name: "Book the hut", exact: true });
    await lit.click();
    await card("valley").getByText("Today · Trip to Brno").waitFor();
    await shot("valley-open", card("valley"));
    const { source } = await page.evaluate(() => window.pkmSpike.host.readNote("Trip to Brno.md"));
    await card("valley").getByRole("button", { name: "Complete Book the hut" }).click();
    await lit.waitFor({ state: "detached" });
    const read = () => page.evaluate(() => window.pkmSpike.host.readNote("Trip to Brno.md").then((note) => note.source));
    assert.match(await read(), /- \[x\] Book the hut/);
    await hearth.locator(".hearth-toast").getByRole("button", { name: "Undo" }).click();
    await hearth.locator(".hearth-toast").getByText("Undone.").waitFor();
    assert.equal(await read(), source, `${name}: Undo puts every byte back`);
    await lit.waitFor();
  } else await card("valley").getByText("Nothing is due today").waitFor();

  await show("constellation");
  if (full) {
    await card("constellation").getByText("10 notes · 10 links").waitFor();
    await card("constellation").getByRole("button", { name: /^Garden plan, 3 links$/ }).click();
    await card("constellation").getByText("Linked to 3 stars").waitFor();
    await shot("constellation-open", card("constellation"));
  } else await card("constellation").getByText("Your own night sky").waitFor();

  await show("snow-globe");
  await card("snow-globe").getByRole("button", { name: "Shake the snow globe" }).click();
  await page.waitForTimeout(700);
  if (shots) await card("snow-globe").screenshot({ path: join(shots, `${name}-snow-globe-shaken.png`) });
  if (full) { await card("snow-globe").getByText("A year ago today").waitFor(); await card("snow-globe").getByRole("button", { name: /^Open / }).waitFor(); }
  else await card("snow-globe").getByText(/Only snow this time|Found in the snow|ago/).waitFor();
  await shot("snow-globe-found", card("snow-globe"));

  await show("breathe");
  const press = card("breathe").getByRole("button", { name: "Start", exact: true });
  await press.focus();
  await page.keyboard.press("Enter");
  await card("breathe").getByText("Breathe in", { exact: true }).waitFor();
  await card("breathe").getByText("Breathe out", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Stop", `${name}: the keyboard keeps its place`);
  await shot("breathe-running", card("breathe"));
  await page.keyboard.press("Enter");
  await card("breathe").getByText("One calm minute").waitFor();
  if (before) assert.deepEqual(await at.vault(), before, `${name}: looking and playing changed a note`);
  if (full) {
    await show("constellation");
    await card("constellation").getByRole("button", { name: "Open Garden plan" }).click();
    await page.getByText("Order the larch beams").first().waitFor();
  }
  assert.deepEqual(errors, [], name);
  await at.context.close();
}

/** How many movements run, by the browser's own list. */
const running = (page, where = ".hearth") => page.evaluate((where) => document.getAnimations().filter((one) => one.playState === "running" && one.effect?.target?.closest?.(`${where} [data-moves]`)).length, where);

async function motion() {
  const at = await start("motion", { files: SMALL }), { page, card, show } = at;
  await at.open();
  await addAll(at);
  await show("valley");
  assert.ok(await running(page, '[data-card="valley"]') > 5, "what is in view moves");
  const properties = await page.evaluate(() => [...new Set(document.getAnimations().filter((one) => one.effect?.target?.closest?.("[data-moves]")).flatMap((one) => one.effect.getKeyframes().flatMap((frame) => Object.keys(frame))))]
    .filter((name) => !["offset", "easing", "composite", "computedOffset"].includes(name)).sort());
  assert.deepEqual(properties.filter((name) => !["opacity", "rotate", "scale", "translate"].includes(name)), [], "only place, size and opacity change");
  // Out of view: nothing moves, though the card still stands on the page.
  await page.setViewportSize({ width: 1440, height: 420 });
  await page.locator(".hearth-scroll").evaluate((node) => node.scrollTo(0, 0));
  await page.waitForFunction(() => document.querySelector('[data-card="breathe"] [data-unseen]') || !document.querySelector('[data-card="breathe"] [data-moves]'));
  assert.equal(await running(page, '[data-card="breathe"]'), 0, "out of view nothing moves");
  await page.setViewportSize(DESKTOP);
  // A breath stops when the window is hidden, and no card does anything then.
  await show("breathe");
  await card("breathe").getByRole("button", { name: "Start", exact: true }).click();
  await card("breathe").getByText("Breathe in", { exact: true }).waitFor();
  const hide = (state) => page.evaluate((state) => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state }); document.dispatchEvent(new Event("visibilitychange")); }, state);
  await hide("hidden");
  await card("breathe").getByText("One calm minute").waitFor();
  await page.waitForTimeout(300);
  assert.equal(await running(page), 0, "in a hidden window nothing moves");
  const changes = await page.evaluate(() => new Promise((done) => { let count = 0; const watch = new MutationObserver((list) => { count += list.length; });
    watch.observe(document.querySelector(".hearth"), { subtree: true, childList: true, attributes: true, characterData: true }); setTimeout(() => { watch.disconnect(); done(count); }, 4_000); }));
  assert.equal(changes, 0, "a hidden window draws nothing");
  await hide("visible");
  await page.waitForFunction(() => !document.querySelector('[data-card="breathe"] [data-unseen]'));
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  assert.equal(await running(page), 0, "while another window is used nothing goes on moving");
  await page.mouse.move(300, 300);
  assert.ok(await running(page) > 5);
  // Another place: no card, no sandbox.
  await page.getByRole("button", { name: /^Tasks/ }).first().click();
  await page.locator(".hearth").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.querySelectorAll("[data-moves]").length), 0);
  assert.deepEqual(at.errors, []);
  await at.context.close();

  const quiet = await start("still", { files: SMALL, still: true });
  await quiet.open();
  await addAll(quiet);
  for (const id of Object.keys(TITLES)) { await quiet.show(id); await quiet.shot(id, quiet.card(id)); }
  await quiet.card("snow-globe").getByRole("button", { name: "Shake the snow globe" }).click();
  await quiet.card("snow-globe").getByText("A year ago today").waitFor();
  assert.equal(await quiet.page.evaluate(() => document.getAnimations().filter((one) => one.effect?.target?.closest?.("[data-moves]")).length), 0, "with reduced motion the pictures stand still");
  await quiet.context.close();
}

/** Every size a card can have, from the least to the whole width. */
async function sizes() {
  for (const scheme of ["light", "dark"]) {
    const at = await start(`sizes-${scheme}`, { files: SMALL, scheme }), { page } = at;
    await at.open();
    await addAll(at);
    for (const [label, w, h] of [["least", 3, 3], ["low", 6, 3], ["tall", 3, 8], ["wide", 12, 6]]) {
      await page.evaluate(async ([ids, w, h]) => {
        const { host } = window.pkmSpike, { layout, revision } = await host.hearthRead();
        let x = 0, y = 0;
        const cards = ids.map((id) => layout.cards.find((card) => card.template === id)).map((card) => {
          if (x + w > 12) { x = 0; y += h; }
          const rect = { x, y, w, h }; x += w;
          return { ...card, grid: { ...card.grid, wide: rect } };
        });
        await host.hearthWrite({ ...layout, scrollable: true, cards }, revision);
      }, [Object.keys(TITLES), w, h]);
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
      if (!await at.hearth.isVisible()) await at.open();
      for (const id of Object.keys(TITLES)) {
        await at.show(id);
        const over = await at.card(id).evaluate((node) => { const body = node.querySelector(".hearth-card-body"), scene = node.querySelector('[data-ui="scene"]').getBoundingClientRect();
          const said = node.querySelector('[data-ui="scene"] + [data-ui="row"]').getBoundingClientRect(), all = body.getBoundingClientRect();
          return { scrolls: body.scrollHeight - body.clientHeight, height: scene.height, inside: said.top >= scene.bottom - 1 && said.bottom <= all.bottom + 1 && said.right <= all.right + 1 }; });
        assert.ok(over.scrolls <= 1 && over.height >= 64 && over.inside, `${scheme} ${label} ${id}: ${JSON.stringify(over)}`);
      }
      await page.locator(".hearth-scroll").evaluate((node) => node.scrollTo(0, 0));
      await at.shot(label);
    }
    assert.deepEqual(at.errors, []);
    await at.context.close();
  }
}

async function measure() {
  for (const phone of [false, true]) {
    const at = await start("measure", { files: SMALL, phone }), { page } = at;
    await at.open();
    await addAll(at);
    const session = await at.context.newCDPSession(page);
    await session.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    for (const id of phone ? Object.keys(TITLES) : ["all"]) {
      if (phone) await at.show(id); else await page.locator(".hearth-scroll").evaluate((node) => node.scrollTo(0, 0));
      await page.mouse.move(5, 5); await page.mouse.move(8, 8);
      await page.waitForTimeout(1_500);
      await session.send("Performance.enable");
      const read = async () => Object.fromEntries((await session.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]));
      const first = await read();
      const result = await page.evaluate(() => new Promise((done) => {
        const gaps = []; let last = performance.now(), long = 0; const end = last + 5_000;
        const watch = new PerformanceObserver((list) => { long += list.getEntries().length; }); watch.observe({ type: "longtask" });
        const next = (now) => { gaps.push(now - last); last = now; if (now < end) requestAnimationFrame(next); else { gaps.sort((a, b) => a - b);
          done({ fps: Math.round(10_000 * gaps.length / gaps.reduce((a, b) => a + b, 0)) / 10, p95: Math.round(gaps[Math.floor(gaps.length * .95)] * 10) / 10, worst: Math.round(gaps.at(-1)), long }); } };
        requestAnimationFrame(next);
      }));
      const now = await read(), moving = await running(page);
      const per = (name) => Math.round((now[name] - first[name]) / 5 * 1_000 * 10) / 10;
      console.log(`MEASURE ${phone ? "phone" : "desktop"} ${id}: ${result.fps} pictures a second, 95% within ${result.p95} ms, worst ${result.worst} ms, ${result.long} long tasks; ${moving} movements; per second ${per("ScriptDuration")} ms script, ${per("LayoutDuration")} ms layout, ${per("RecalcStyleDuration")} ms style`);
    }
    await at.context.close();
  }
}

/** The Tasks card beside them: a link in a task is a link (user, January 2, 2027). */
async function links() {
  for (const phone of [false, true]) {
    const at = await start(phone ? "links-phone" : "links", { phone, files: { ...SMALL, "Calls.md": "# Calls\n\n- [ ] Ask the [[Budget|club]] about [[Trip to Brno]] and [[Nobody]] #task \u{1F4C5} " + day(-2) + "\n" } }), { page, card } = at;
    await at.open();
    await at.hearth.getByRole("button", { name: "Start with four cards" }).click();
    await at.show("tasks");
    await card("tasks").getByRole("button", { name: "Complete Ask the club about Trip to Brno and Nobody" }).waitFor();
    assert.ok(!(await card("tasks").innerText()).includes("[["), "no brackets are shown");
    await at.shot("tasks", card("tasks"));
    await card("tasks").getByRole("button", { name: "Open Nobody", exact: true }).click();
    await card("tasks").getByText("There is no note with this name yet.").waitFor();
    await card("tasks").getByRole("button", { name: "Open Trip to Brno", exact: true }).first().click();
    await page.getByText("Packing list").first().waitFor();
    assert.deepEqual(at.errors, []);
    await at.context.close();
  }
}

const CHECKS = {
  "desktop-light": () => journey("desktop-light", { files: SMALL }), "desktop-dark": () => journey("desktop-dark", { files: SMALL, scheme: "dark" }),
  "phone-light": () => journey("phone-light", { files: SMALL, phone: true }), "phone-dark": () => journey("phone-dark", { files: SMALL, phone: true, scheme: "dark" }),
  "empty-light": () => journey("empty-light", {}), "empty-phone-dark": () => journey("empty-phone-dark", { phone: true, scheme: "dark" }),
  "large-desktop": () => journey("large-desktop", { files: many(), scheme: "dark" }), "large-phone": () => journey("large-phone", { files: many(), phone: true }),
  motion, sizes, links,
};
const failures = [];
if (process.argv.includes("--measure")) await measure();
else {
  const wanted = Object.entries(CHECKS).filter(([name]) => !only || only.split(",").includes(name));
  const run = async (waiting) => { for (let next = waiting.shift(); next; next = waiting.shift()) {
    const [name, check] = next, began = Date.now();
    try { await check(); console.log(`PASS ${name} (${Math.round((Date.now() - began) / 1_000)} s)`); }
    catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error.stack ?? error}`); }
  } };
  // Two at a time, each with a browser context and a vault of its own; the large vaults have the machine to themselves.
  const small = wanted.filter(([name]) => !name.startsWith("large"));
  await Promise.all([run(small), run(small)]);
  await run(wanted.filter(([name]) => name.startsWith("large")));
}
await browser.close();
server.close();
if (failures.length) { console.error(`FAILED: ${failures.join(", ")}`); process.exit(1); }
console.log("Hearth picture cards: all checks passed.");
