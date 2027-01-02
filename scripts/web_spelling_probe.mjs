#!/usr/bin/env node
// Spelling in several languages at once (packages/ui/src/spell-check.ts):
//   node scripts/web_spelling_probe.mjs [--shots DIR] [--real]
// A small dictionary stands where a downloaded one would be kept, so nothing
// is fetched; --real chooses Czech and English and downloads them.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Rig, browserType, serve } from "./block_editor_rig.mjs";

const { values } = parseArgs({ options: { shots: { type: "string" }, real: { type: "boolean", default: false } } });
if (values.shots) await mkdir(values.shots, { recursive: true });
const server = await serve();
const { url } = server;
const browser = await browserType().launch();
const AFF = "SET UTF-8\nTRY aeiouyšč\n";
const books = { "cs@4.0.0": ["příliš", "kočka", "spala", "na", "a", "dlouho"], "en@4.0.0": ["the", "cat", "slept", "here", "and", "well"] };
const SETTINGS = ".frostflake/spelling.json";

try {
  const r = await Rig.open(browser, url, {
    "A.md": "Kočka spala příliz dlouho and the cat slpet `kodd` https://adresa.test/slovvo #štitek.\n\nPří**liš** dlouho, [[Nezname slovvo]].\n",
    ...(values.real ? {} : { [SETTINGS]: JSON.stringify({ version: 1, languages: ["cs", "en"], words: ["test"], later: 1 }) }),
  }, {});
  const { page } = r;
  if (!values.real) {
    await page.evaluate(async ([books, aff]) => {
      const db = await new Promise((done, failed) => { const open = indexedDB.open("pkm-dictionaries", 1); open.onupgradeneeded = () => open.result.createObjectStore("books"); open.onsuccess = () => done(open.result); open.onerror = () => failed(open.error); });
      const text = (value) => new TextEncoder().encode(value);
      await new Promise((done) => { const change = db.transaction("books", "readwrite"); for (const [key, words] of Object.entries(books)) change.objectStore("books").put({ aff: text(aff), dic: text(`${words.length}\n${words.join("\n")}\n`) }, key); change.oncomplete = done; });
      db.close();
    }, [books, AFF]);
    await page.route("**/cdn.jsdelivr.net/**", (route) => { throw new Error(`asked for ${route.request().url()}`); });
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike?.store);
  }
  const marked = () => page.evaluate(() => Array.from(CSS.highlights.get("frostflake-spelling") ?? [], (range) => range.toString()));
  const until = async (what, wanted) => { let now; for (let tries = 0; tries < 60; tries += 1) { now = await marked(); if (JSON.stringify(now) === JSON.stringify(wanted)) return; await page.waitForTimeout(150); } assert.deepEqual(now, wanted, what); };
  const shot = async (name) => { if (values.shots) await page.screenshot({ path: join(values.shots, `${name}.png`) }); };
  const choose = async () => {
    await page.locator(".side-foot").getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Editor", exact: true }).click();
  };
  if (values.real) {
    await choose();
    for (const id of ["cs", "en"]) { await page.getByRole("combobox", { name: "Add a language" }).selectOption(id); await page.locator(".spelling-languages .chip").nth(id === "cs" ? 0 : 1).waitFor({ timeout: 60_000 }); }
    await shot("settings-real");
    await page.keyboard.press("Escape");
  }
  await r.note("A.md");
  await until("both languages, and nothing of code, addresses, tags and links", ["příliz", "slpet"]);
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute("spellcheck")), "false", "the browser does not underline them too");
  await shot("marked");

  // The right click offers the word that was meant, and Undo takes it back.
  const at = (word) => page.evaluate((word) => { const range = Array.from(CSS.highlights.get("frostflake-spelling")).find((each) => each.toString() === word); const box = range.getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2]; }, word);
  await page.mouse.click(...await at("příliz"), { button: "right" });
  const menu = page.locator(".app-context-menu");
  await menu.getByRole("menuitem", { name: "příliš", exact: true }).waitFor();
  await shot("menu");
  await menu.getByRole("menuitem", { name: "příliš", exact: true }).click();
  await until("the word is right now", ["slpet"]);
  await r.saved("Kočka spala příliš dlouho and the cat slpet `kodd` https://adresa.test/slovvo #štitek.\n\nPří**liš** dlouho, [[Nezname slovvo]].\n");
  await page.keyboard.press("Control+z");
  await r.saved("Kočka spala příliz dlouho and the cat slpet `kodd` https://adresa.test/slovvo #štitek.\n\nPří**liš** dlouho, [[Nezname slovvo]].\n");
  await page.keyboard.press("Control+End");
  await until("as it was", ["příliz", "slpet"]);

  // A word that is being written is not wrong yet.
  await page.mouse.click(...await at("slpet"));
  await until("the caret is in it", ["příliz"]);
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" hwere");
  await page.waitForTimeout(600);
  assert.ok(!(await marked()).includes("hwere"), "the caret is at its end");
  await page.keyboard.type(" and");
  await until("the next word is begun", ["příliz", "slpet", "hwere"]);

  // A word of one's own is right from then on, for the whole vault.
  await page.mouse.click(...await at("hwere"), { button: "right" });
  await menu.getByRole("menuitem", { name: /^Add “hwere”/ }).click();
  await until("taught", ["příliz", "slpet"]);
  // The word is right at once; the file follows.
  let kept;
  for (let tries = 0; tries < 50 && !kept?.words.includes("hwere"); tries += 1) {
    if (tries) await page.waitForTimeout(100);
    kept = JSON.parse(await page.evaluate(async (path) => new TextDecoder().decode(await window.pkmSpike.store.readBytes(path)), SETTINGS));
  }
  if (!values.real) assert.deepEqual(kept, { version: 1, languages: ["cs", "en"], words: ["hwere", "test"], later: 1 });

  // Without a language nothing is marked, and its words go from the settings as well.
  await choose();
  await page.locator(".spelling-languages").scrollIntoViewIfNeeded();
  await shot("settings");
  await page.getByRole("button", { name: "Remove hwere" }).click();
  await page.getByRole("button", { name: "Remove Čeština" }).click();
  await page.locator(".spelling-languages .chip").nth(1).waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await r.note("A.md");
  await page.waitForFunction(() => Array.from(CSS.highlights.get("frostflake-spelling") ?? [], (range) => range.toString()).includes("dlouho"));
  assert.deepEqual(r.errors ?? [], []);

  // Its part of the app cannot be loaded: the app stands all the same. (Without the service worker, which would have it.)
  const other = await (await browser.newContext({ serviceWorkers: "block" })).newPage();
  let refused = 0;
  await other.route(/\/assets\/spelling-[^/]*\.js/, (route) => { refused += 1; return route.abort(); });
  await other.goto(url);
  await other.waitForFunction(() => window.pkmSpike?.store);
  for (let tries = 0; !refused && tries < 50; tries += 1) await other.waitForTimeout(100);
  await other.waitForTimeout(500);
  assert.ok(refused > 0, "the part was asked for");
  assert.ok(await other.locator(".side-foot").isVisible(), "the app stands without it");
  console.log("spelling: passed");
} finally { await browser.close(); server.close(); }
