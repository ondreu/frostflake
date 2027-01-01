#!/usr/bin/env node
// What is not there yet, and what is there again: a link without a note is
// grey and makes the note, as the chosen type in an object notebook; a new
// notebook shows everything it can hold; a link to anything, "@" in a text
// property, one name with two kinds, and a type and a file made, removed and
// made again. Synthetic notes on the OPFS store, desktop and phone.
//
//   node scripts/web_missing_links_probe.mjs [--browser chromium]
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { browserType, root, serve } from "./block_editor_rig.mjs";
import { exampleNotebook } from "./example_notes.mjs";

const { values: options } = parseArgs({ options: { browser: { type: "string", default: "chromium" } } });
const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results", "missing-links");
await mkdir(evidence, { recursive: true });
const TEXT = "See [[Dune]], [[Ada Berg]], [[Inner/Deep one]], [[2026-12-30]] and [[lost.pdf]].\n";
const { url, close } = await serve();
const browser = await browserType(options.browser).launch();
const failures = [];

async function run(name, settings, { phone = false, objects = false }) {
  const context = await browser.newContext(settings);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => failures.push(`${name}: ${error}`));
  const loaded = () => page.waitForFunction(() => window.pkmSpike?.store);
  const put = async (files) => {
    await page.evaluate(async (plan) => { for (const { path, source } of plan) await window.pkmSpike.store.put(path, new TextEncoder().encode(source)); }, files);
    await page.reload();
    await loaded();
  };
  const stored = (path) => page.evaluate(async (at) => { const bytes = await window.pkmSpike.store.readBytes(at); return bytes && new TextDecoder().decode(bytes); }, path);
  const paths = () => page.evaluate(() => window.pkmSpike.store.list());
  const until = async (what, test) => {
    for (let tries = 0; tries < 80; tries += 1) { if (await test()) return; await page.waitForTimeout(100); }
    await shot("failed");
    assert.fail(`${name}: ${what}`);
  };
  const shot = (what) => page.screenshot({ path: join(evidence, `${name}-${what}.png`) });
  const link = (target) => page.locator(`.ProseMirror .wikilink[data-menu-link="${target}"]`);
  const back = () => phone ? page.goBack() : page.getByRole("button", { name: "Back", exact: true }).first().click();
  const offer = page.locator("[data-missing-note]");
  await page.goto(url);
  await loaded();

  if (objects) {
    // Before anything is written: tables and drawings wait in no fold while the types do not.
    const example = await exampleNotebook(page, "2026-12-31");
    const bare = example.filter(({ path }) => /^(Templates|\.frostflake|\.obsidian|Views)\//.test(path));
    await put(bare);
    const rows = page.locator("[data-object-type], [data-file-kind]");
    if (phone) await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: /Objects|Explorer/ }).click();
    await rows.first().waitFor();
    await until("nothing waits in a fold", async () => await page.locator('nav[aria-label="Objects"] details').count() === 0 && await page.locator('[data-object-row="tables"]').count() === 1);
    await shot("new-notebook");
    // A folder of its own is taken as is; the types have theirs.
    await put([{ path: "Notes/Start.md", source: `---\ntype: Note\n---\n# Start\n\n${TEXT}` }, { path: "Notes/Dune.md", source: "---\ntype: Note\n---\n# Dune\n" }]);
    if (phone) await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: /Objects|Explorer/ }).click();
    await page.locator('[data-object-type="Note"]').first().click();
    await page.locator("main, .phone-shell").getByText("Start", { exact: true }).first().click();
  } else {
    await put([{ path: "Start.md", source: `---\nabout: Snow\n---\n# Start\n\n${TEXT}` }, { path: "Dune.md", source: "# Dune\n" }]);
    if (phone) await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
    await page.locator('nav[aria-label="Files"] button[title="Start.md"]').click();
  }

  // Grey says that nothing is there; a day opens its note, so it is not grey.
  await link("Ada Berg").and(page.locator("[data-missing]")).waitFor();
  assert.deepEqual(await page.locator(".ProseMirror .wikilink[data-missing]").evaluateAll((all) => all.map((each) => each.dataset.menuLink)), ["Ada Berg", "Inner/Deep one", "lost.pdf"]);
  const colour = (target) => link(target).evaluate((each) => getComputedStyle(each).color);
  assert.notEqual(await colour("Ada Berg"), await colour("Dune"));
  await shot("links");
  await link("lost.pdf").click();
  await page.getByText("There is no note named lost.pdf.").first().waitFor();
  assert.equal(await offer.count(), 0, "a file cannot be made from its name");
  await link("Ada Berg").click();
  await offer.waitFor();
  await page.waitForTimeout(400);
  await shot("offer");
  if (objects) {
    await offer.getByRole("button", { name: "Person", exact: true }).click();
    await until("the person is made", async () => /^type: Person$/m.test(await stored("People/Ada Berg.md") ?? ""));
  } else {
    await offer.locator("[data-make-note]").click();
    await until("the note is made", async () => (await paths()).includes("Ada Berg.md"));
  }
  await offer.waitFor({ state: "detached" });
  await until("the new note is open", () => page.evaluate(() => /Ada Berg/.test(document.querySelector(".ProseMirror h1, .note-title, [data-note-title]")?.textContent ?? document.title)));
  await shot("made");
  await back();
  await link("Ada Berg").waitFor();
  await until("the link is no longer grey", async () => await link("Ada Berg").getAttribute("data-missing") === null);
  if (!objects) {
    await link("Inner/Deep one").click();
    await offer.locator("[data-make-note]").click();
    await until("the note is in the folder the link names", async () => (await paths()).includes("Inner/Deep one.md"));
    await back();
    await link("Dune").waitFor();
  }

  // "@" in a text property.
  if (!phone && !objects) {
    await page.getByText(/^Properties · /).click();
    const field = page.locator('.prop-input[aria-label="about"]');
    await field.fill("Snow with ");
    await field.pressSequentially("@Dun");
    await page.locator('.slash-menu[data-slash-kind="mentions"] button', { hasText: "Dune" }).first().waitFor();
    await shot("at");
    await page.keyboard.press("Enter");
    await until("the link is in the field", async () => await field.inputValue() === "Snow with [[Dune]]");
    await page.keyboard.press("Enter");
    await until("the property has the link", async () => /^about: .*Snow with \[\[Dune\]\]/m.test(await stored("Start.md")));
    await page.locator(".prop-cell .bv-link", { hasText: "Dune" }).waitFor();
    await shot("at-saved");
  }

  if (objects) {
    const failed = await page.evaluate(async () => {
      const { host, store, core } = window.pkmSpike;
      const problems = [];
      const check = (fine, what) => { if (!fine) problems.push(what); };
      const change = async (type, action) => host.applySchemaChange(type, action, (await host.previewSchemaChange(type, action)).id);
      const property = async (type, key) => (await host.objectTypes()).types.find((each) => each.name === type)?.properties.find((each) => each.key === key);
      try {
        // One name, two kinds, and a link to anything.
        await change("Person", { action: "add", key: "size", kind: "text" });
        await change("Project", { action: "add", key: "size", kind: "number" });
        await change("Project", { action: "add", key: "context", kind: "link" });
        check((await property("Person", "size")).kind === "text", "the text stays a text");
        check((await property("Project", "size")).kind === "number", "the number is a number");
        const context = await property("Project", "context");
        check(context.kind === "link" && !context.target, `a link to anything: ${JSON.stringify(context)}`);
        await change("Project", { action: "define", key: "context", kind: "link", target: "Person" });
        check((await property("Project", "context")).target === "Person", "a target chosen later");
        await change("Project", { action: "define", key: "context", kind: "link" });
        check(!(await property("Project", "context")).target, "and taken back");
        // A type made, removed and made again, with another kind.
        for (const kind of ["number", "text"]) {
          await host.createObjectType({ name: "Gadget", properties: [{ key: "weight", kind }] });
          check((await property("Gadget", "weight"))?.kind === kind, `Gadget weighs in ${kind}`);
          await change("Gadget", { action: "remove_type" });
          check(!(await store.list()).some((path) => /Gadget/.test(path)), `nothing of Gadget is left: ${await store.list()}`);
        }
        // A file deleted and added again: its page, and what was written there, is kept.
        const add = () => host.importAttachment({ name: "plan.txt", bytes: new TextEncoder().encode("one") });
        const { path } = await add();
        const card = (await store.list()).find((each) => /^Files\/plan.*\.md$/.test(each));
        check(card, `the file has a page: ${(await store.list()).filter((each) => /plan/.test(each))}`);
        await store.put(card, new TextEncoder().encode(`${new TextDecoder().decode(await store.readBytes(card))}Mine.\n`));
        await host.deleteNote({ path, expectedRevision: core.revision(await store.readBytes(path)) });
        const again = await add();
        check(again.path === path, `the file has its name again: ${again.path}`);
        check(new TextDecoder().decode(await store.readBytes(card)).endsWith("Mine.\n"), "its page is kept");
      } catch (error) { problems.push(`${error?.code} ${error?.message} ${error?.stack}`); }
      return problems;
    });
    assert.deepEqual(failed, []);
    await page.reload();
    await loaded();
  }
  if (objects && !phone) {
    // The kind is chosen in the type: "Anything" is the first to link to.
    await page.locator('[data-object-type="Project"]').first().click();
    await page.getByRole("button", { name: "Edit type" }).first().click();
    await page.locator('[data-property="context"] > button').click();
    const target = page.locator('select[aria-label="Link to"]');
    await target.waitFor();
    assert.deepEqual([await target.inputValue(), await target.locator("option").first().innerText()], ["", "Anything"]);
    await shot("type");
    await target.selectOption("Person");
    await page.locator("[data-property-save]").click();
    await page.locator('[data-property="context"] small', { hasText: "Link to Person" }).waitFor();
  }
  await context.close();
}

const wide = { viewport: { width: 1440, height: 900 } };
const small = { viewport: { width: 412, height: 915 }, hasTouch: true, ...(options.browser === "firefox" ? {} : { isMobile: true }) };
const runs = await Promise.allSettled([
  run("folders-desktop", { ...wide, colorScheme: "light" }, {}),
  run("folders-phone", { ...small, colorScheme: "dark" }, { phone: true }),
  run("objects-desktop", { ...wide, colorScheme: "dark" }, { objects: true }),
  run("objects-phone", small, { phone: true, objects: true }),
]);
await browser.close();
await close?.();
for (const each of runs) if (each.status === "rejected") failures.push(String(each.reason?.stack ?? each.reason));
if (failures.length) { console.error(failures.join("\n\n")); process.exit(1); }
console.log("missing links: ok");
process.exit(0);
