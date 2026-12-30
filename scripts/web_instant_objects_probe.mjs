#!/usr/bin/env node
// Objects made at once, templates written with variables, same names in other
// folders, and the Inbox's reading of a capture: used as a person would, in the
// built web app (apps/web/dist) on a synthetic notebook. Desktop and phone,
// light and dark. Screenshots go to SHOTS.
//
//   node scripts/web_instant_objects_probe.mjs [--only desktop-light]
import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserType, serve } from "./block_editor_rig.mjs";
import { exampleNotebook } from "./example_notes.mjs";
import { openCreate, openScreen, toDock } from "./web_phone.mjs";

const shots = process.env.SHOTS ?? await mkdtemp(join(tmpdir(), "instant-objects-"));
await mkdir(shots, { recursive: true });
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;
const views = [
  { name: "desktop-light", viewport: { width: 1440, height: 900 }, colorScheme: "light" }, { name: "desktop-dark", viewport: { width: 1280, height: 720 }, colorScheme: "dark" },
  { name: "phone-light", viewport: { width: 412, height: 915 }, colorScheme: "light", phone: true }, { name: "phone-dark", viewport: { width: 360, height: 800 }, colorScheme: "dark", phone: true },
].filter(({ name }) => !only || name === only);

const FILES = {
  "People/Atlas.md": "---\ntype: Person\n---\n# Atlas\n",
  "Notes/Plan.md": "---\ntype: Note\n---\n# Plan\n\nSee [[Vega]] first.\n\n",
  "Projects/Vega.md": "---\ntype: Project\n---\n# Vega\n",
  "Inbox/202612280901.md": "---\ntype: Inbox item\nprocessed: false\nprocessed_to:\nsource: capture\ntitle: \"Kniha: Duna od Franka Herberta\"\ncreated: 2026-12-28T09:01:00+01:00\n---\nKniha: Duna od Franka Herberta\n",
  "Inbox/202612280902.md": "---\ntype: Inbox item\nprocessed: false\nprocessed_to:\nsource: capture\ntitle: Jana Vzorová\ncreated: 2026-12-28T09:02:00+01:00\n---\nJana Vzorová\nTel: 777 123 456\nFirma: Zahrady Vzor\n",
};

async function walk(browser, server, { name: label, phone = false, ...device }) {
  const context = await browser.newContext({ ...device, deviceScaleFactor: 2, hasTouch: phone, isMobile: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let step = 0;
  const shot = async (name) => {
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `${label}-${String(++step).padStart(2, "0")}-${name}.png`), animations: "disabled" });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: ${name} is not wider than the screen`);
  };
  const start = async () => { await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 }); };
  const text = (path) => page.evaluate(async (at) => {
    const bytes = await window.pkmSpike.store.readBytes(at);
    return bytes && new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  }, path);
  const paths = () => page.evaluate(() => window.pkmSpike.store.list());
  const until = async (what, check) => {
    for (const end = Date.now() + 12_000; ;) {
      if (await check()) return;
      if (Date.now() > end) throw new Error(`${label}: timed out waiting for ${what}: ${(await paths()).filter((path) => !path.startsWith(".")).join(", ")}`);
      await page.waitForTimeout(80);
    }
  };
  const selected = (title) => page.waitForFunction((words) => window.getSelection()?.toString().trim() === words, title);
  const header = (path) => page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
  const nav = page.getByRole("navigation", { name: "Objects" });
  const make = async (type) => {
    if (phone) { await openScreen(page, "Objects"); await (await openCreate(page)).getByRole("menuitem", { name: new RegExp(`^${type}\\b`) }).first().click(); return; }
    await page.locator(".new-object-row .new-obj").first().click();
    await page.locator(`.new-object-menu [data-new-entry="${type}"]`).first().click();
  };
  const open = async (path) => {
    if (phone) await openScreen(page, "Objects");
    await page.evaluate((at) => window.pkmSpike.open ? window.pkmSpike.open(at) : null, path);
    if (!(await page.locator(`.note-header[data-path="${path}"]`).count())) {
      if (phone) await page.locator(".phone-shell").getByRole("button", { name: /^(?:Search|Find|Quick open)/ }).first().click(); else await page.keyboard.press("ControlOrMeta+k");
      const field = phone ? page.locator(".phone-find-field input") : page.getByRole("combobox").last();
      await field.fill(path.slice(path.lastIndexOf("/") + 1, -3));
      await page.locator(`:is([role=option], .mobile-search-hit)[title="${phone ? path.replace(/\.md$/, "") : path}"], .mobile-search-hit[title="${path}"]`).first().click();
    }
    await header(path);
  };
  const leave = async () => { if (phone) await toDock(page); else await open("Notes/Start here.md"); };
  const ui = (part) => page.evaluate((within) => document.querySelector(within)?.innerText ?? "", part);

  try {
    await page.goto(server.url);
    await start();
    await page.evaluate(async (files) => { for (const [path, source] of files) await window.pkmSpike.store.put(path, new TextEncoder().encode(source)); },
      [...(await exampleNotebook(page, "2026-12-28")).map(({ path, source }) => [path, source]), ...Object.entries(FILES)]);
    await page.reload();
    await start();

    // 1. New recipe: it is there, open, its title chosen; typing over it names the file.
    await make("Recipe");
    await header("Recipes/Untitled recipe.md");
    assert.equal(await page.getByRole("dialog", { name: "New object" }).count(), 0, `${label}: nothing is asked`);
    await selected("Untitled recipe");
    await shot("new-recipe");
    await make("Recipe");
    await header("Recipes/Untitled recipe 2.md");
    await selected("Untitled recipe 2");
    await page.keyboard.type("Lentil soup");
    await leave();
    await until("the file named after its title", async () => (await text("Recipes/Lentil soup.md"))?.includes("# Lentil soup\n"));
    assert.ok(await text("Recipes/Untitled recipe.md"), "the first one is as it was");

    // 2. A meeting is called what it is named, also where its template has the pattern the app once wrote there.
    await page.evaluate(async () => { const store = window.pkmSpike.store; const path = "Templates/Meeting.md"; const text = new TextDecoder().decode(await store.readBytes(path));
      if (!text.includes("frostflake:\n")) throw new Error(text);
      await store.put(path, new TextEncoder().encode(text.replace("frostflake:\n", 'frostflake:\n  file_name: "{{date}} {{title}}"\n'))); });
    await page.reload();
    await start();
    await make("Meeting");
    const meeting = async () => (await paths()).find((path) => /^Meetings\/Untitled meeting\.md$/.test(path));
    await until("the meeting", async () => !!(await meeting()));
    assert.match(await text(await meeting()), /\nheld_on: \d{4}-\d\d-\d\d\n/, "the day is a property");
    await selected("Untitled meeting");
    await page.keyboard.type("Budget");
    await leave();
    await until("the meeting's own name", async () => !!(await text("Meetings/Budget.md")));

    // Who does want the day in front chooses it, and gets it.
    await page.evaluate(async () => {
      const { host } = window.pkmSpike;
      const type = (await host.objectTypes()).types.find((one) => one.name === "Meeting");
      if (type.file_name !== "{{title}}") throw new Error(type.file_name);
      const { name, plural, icon, folder, template, base, properties, view } = type;
      const { revision } = await host.objectTemplateFile(template);
      await host.updateObjectType({ type: name, name, plural, icon, color: type.color ?? null, folder, file_name: "{{date}} {{title}}", template, base, properties, view, expected_revision: revision });
      const made = await host.createObject({ type: name, title: "Standup" });
      if (!/^Meetings\/\d{4}-\d\d-\d\d Standup\.md$/.test(made.path)) throw new Error(made.path);
    });
    await page.reload();
    await start();

    // 3. A template: variables are chips, come from a list, and change with a click.
    const edit = async (type) => {
      if (phone) await openScreen(page, "Objects");
      await nav.locator(`[data-object-row="type:${type}"]`).click();
      await page.locator("[data-edit-type]").click();
      await page.locator(`[data-type-panel="${type}"]`).waitFor();
    };
    await edit("Meeting");
    await page.locator('[data-type-panel="Meeting"] summary', { hasText: "More" }).click();
    const name = page.locator('[data-type-panel="Meeting"] .var-field').first();
    await name.scrollIntoViewIfNeeded();
    assert.deepEqual(await name.locator(".var-chip").allInnerTexts(), ["Date", "Title"]);
    assert.match(await page.locator("[data-pattern-example]").innerText(), /\d{4}-\d\d-\d\d/);
    assert.doesNotMatch(await page.locator('[data-type-panel="Meeting"]').innerText(), /\{\{/);
    await shot("name-pattern");
    if (phone) await page.keyboard.press("Escape");
    await edit("Recipe");
    await page.locator('[data-template="Templates/Recipe.md"]').first().click();
    await header("Templates/Recipe.md");
    await page.locator(".var-in-text").first().waitFor();
    assert.doesNotMatch(await page.evaluate(() => [...document.querySelectorAll(".preview .var-in-text")].map((chip) => getComputedStyle(chip).fontSize).join()), /[1-9]/, "the braces are not seen");
    await page.locator("[data-insert-variable]").click();
    await page.locator('[data-variable="weekday"]').waitFor();
    assert.doesNotMatch(await page.locator("dialog.bv-pop[open]").last().innerText(), /\{\{/);
    await shot("variable-list");
    await page.locator('[data-variable="date"]').click();
    await until("the date in the template", async () => (await text("Templates/Recipe.md")).includes("{{date}}"));
    const chip = page.locator('.var-in-text[data-says="Date"]').first();
    await chip.waitFor();
    await shot("template-chip");
    await chip.click();
    await page.locator("[data-format]").first().waitFor();
    await shot("chip-format");
    await page.locator('[data-format="{{date:D. M. YYYY}}"]').click();
    await until("the other way to write it", async () => /\{\{date:D\. M\. YYYY\}\}/.test(await text("Templates/Recipe.md")));
    // The same from the slash menu.
    const last = page.locator(".preview .ProseMirror > *").last();
    await last.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/tomor");
    await page.locator(".slash-menu, [data-slash-menu], [role=listbox]").last().waitFor();
    await shot("slash-variables");
    await page.keyboard.press("Enter");
    await until("tomorrow in the template", async () => (await text("Templates/Recipe.md")).includes("{{tomorrow"));
    await make("Recipe");
    await until("a recipe with the days filled in", async () => /\d{1,2}\. \d{1,2}\. \d{4}/.test(await text("Recipes/Untitled recipe 2.md") ?? ""));
    assert.doesNotMatch(await text("Recipes/Untitled recipe 2.md"), /\{\{/);

    // 4. Same names: allowed in another folder, refused in the same one, and links stay where they led.
    assert.match(await text("Notes/Plan.md"), /See \[\[Vega\]\] first/);
    await page.evaluate(() => window.pkmSpike.host.createObject({ type: "Person", title: "Vega" }));
    assert.ok(await text("People/Vega.md"));
    assert.match(await text("Notes/Plan.md"), /See \[\[Projects\/Vega(?:\|Vega)?\]\] first/, "the link still means the project");
    const refused = await page.evaluate(() => window.pkmSpike.host.createObject({ type: "Person", title: "vega" }).then(() => null, (error) => error.message));
    assert.match(refused, /already in this folder/);
    await open("Notes/Plan.md");
    await page.locator(".preview .wikilink").first().waitFor();
    assert.doesNotMatch(await ui(".preview"), /Projects\//, `${label}: the folder is not in the text`);
    await page.locator(".preview .ProseMirror > *").last().click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("@Vega");
    await page.getByText("Person · People").first().waitFor();
    await page.getByText("Project · Projects").first().waitFor();
    await shot("at-same-names");
    await page.keyboard.press("Enter");
    await until("a link with its folder", async () => /\n\[\[(People|Projects)\/Vega\]\]/.test(await text("Notes/Plan.md")));
    await page.keyboard.type(" and @Karel");
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");
    assert.doesNotMatch(await ui(".preview"), /(?:People|Projects)\//, `${label}: nor in the new link`);
    await shot("links-by-name");
    if (phone) { await openScreen(page, "Objects"); await page.locator(".phone-shell").getByRole("button", { name: "Search", exact: true }).first().click(); } else await page.keyboard.press("ControlOrMeta+k");
    await (phone ? page.locator(".phone-find-field input") : page.getByRole("combobox").last()).fill("Vega");
    await page.locator(":is([role=option], .mobile-search-hit)").getByText("Person · People").waitFor();
    await page.locator(":is([role=option], .mobile-search-hit)").getByText("Project · Projects").waitFor();
    await shot("quick-open");
    if (!phone) await page.keyboard.press("Escape");

    // 5. The Inbox reads a capture, and says nothing it does not know.
    const convert = async (title) => {
      if (phone) await openScreen(page, "Inbox"); else await page.locator(".inbox-open").first().click();
      await page.locator("section.object-inbox li[data-path]").filter({ hasText: title }).first().locator("[data-inbox-convert]").click();
      await page.getByRole("dialog", { name: /^Convert “/ }).getByRole("button", { name: /^Object/ }).click();
      const dialog = page.getByRole("dialog", { name: "Convert to an object" });
      await dialog.waitFor();
      return dialog;
    };
    let dialog = await convert("Jana Vzorová");
    await dialog.getByRole("radio", { name: "Person" }).and(page.locator("[aria-checked=true]")).waitFor();
    assert.equal(await dialog.getByRole("textbox", { name: "Name" }).inputValue(), "Jana Vzorová");
    await shot("inbox-person");
    await dialog.locator("button[type=submit]").click();
    await dialog.waitFor({ state: "detached" });
    const jana = await text("People/Jana Vzorová.md");
    assert.match(jana, /\nphone: "?777 123 456"?\n/);
    assert.match(jana, /\norganization: Zahrady Vzor\n/);
    assert.match(jana, /\nbirthday:\s*\n/);
    dialog = await convert("Kniha: Duna");
    await dialog.getByRole("radio", { name: "Book" }).and(page.locator("[aria-checked=true]")).waitFor();
    assert.equal(await dialog.getByRole("textbox", { name: "Name" }).inputValue(), "Duna");
    await shot("inbox-book");
    await dialog.locator("button[type=submit]").click();
    await dialog.waitFor({ state: "detached" });
    const book = await text("Books/Duna.md");
    assert.match(book, /Kniha: Duna od Franka Herberta/, "what the title leaves out stays in the text");
    assert.match(book, /\nauthor:\s*\n/, "a name in another case is not written as his name");
    assert.equal(await text("Inbox/202612280901.md"), null);
    await shot("inbox-made");
    await page.getByRole("button", { name: /^Undo/ }).first().click();
    await until("the capture back", async () => (await text("Inbox/202612280901.md")) === FILES["Inbox/202612280901.md"]);
    // The note goes last, once every link leads back to the capture.
    await until("the book gone", async () => (await text("Books/Duna.md")) === null);

    assert.deepEqual(errors, [], label);
    console.log(`PASS ${label}`);
  } catch (error) {
    await page.screenshot({ path: join(shots, `${label}-failed.png`) }).catch(() => undefined);
    throw new Error(`${label}: ${error.stack}`);
  } finally { await context.close(); }
}

const server = await serve(), browser = await browserType().launch();
let failed = 0;
try {
  for (let at = 0; at < views.length; at += 2) {
    for (const result of await Promise.allSettled(views.slice(at, at + 2).map((view) => walk(browser, server, view)))) if (result.status === "rejected") { failed += 1; console.error(result.reason.message); }
  }
} finally { await browser.close(); await server.close(); }
console.log(`Screenshots: ${shots}`);
process.exitCode = failed ? 1 : 0;
