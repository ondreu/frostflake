#!/usr/bin/env node
// Links in a note, as a person makes and follows them: a pasted address, a
// link's name, a footnote's words under the pointer, the middle mouse button;
// and a base deleted from Databases. Synthetic notes on the OPFS store.
//
//   node scripts/web_links_probe.mjs [--browser chromium]
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { browserType, root, serve } from "./block_editor_rig.mjs";

const { values: options } = parseArgs({ options: { browser: { type: "string", default: "chromium" } } });
const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results", "links");
await mkdir(evidence, { recursive: true });
const SEED = {
  "Start.md": "# Start\n\nRead here.\n\nSee [[Other]] and a fact[^1].\n\n[^1]: Snow is **white**, mostly.\n",
  "Other.md": "# Other\n\nText.\n",
  "Trips/Plain.md": "# Plain\n\nGo to [the lake](../Lakes/Big%20lake.md#Way%20in) and (https://example.com/map).\n\n`https://example.com/code`\n",
  "Lakes/Big lake.md": "# Big lake\n\n## Way in\n\nBy boat.\n",
  "Views/Books.base": "views:\n  - type: table\n    name: Table\n",
  "Work/Garden plan.md": "---\nlead: \"[[Ada Berg]]\"\nnext: \"[[Nobody yet]]\"\n---\n# Garden plan\n\nDig first.\n",
  "Work/People/Ada Berg.md": "# Ada Berg\n\nPlants trees.\n",
  "Views/Work.base": "filters: file.inFolder(\"Work\")\nviews:\n  - type: table\n    name: Table\n    order: [file.name, note.lead, note.next]\n",
  "Board.canvas": '{"nodes":[{"id":"a","type":"text","text":"Card","x":0,"y":0,"width":200,"height":80}],"edges":[]}',
};
const { url, close } = await serve();
const browser = await browserType(options.browser).launch();
const failures = [];

async function run(name, settings, phone) {
  const context = await browser.newContext(settings);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => failures.push(`${name}: ${error}`));
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(async (files) => {
    await Promise.all(Object.entries(files).map(([path, text]) => window.pkmSpike.store.put(path, new TextEncoder().encode(text))));
  }, SEED);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  const stored = (path) => page.evaluate(async (at) => new TextDecoder().decode((await window.pkmSpike.store.read(at)).bytes), path);
  const until = async (what, test) => {
    for (let tries = 0; tries < 60; tries += 1) { if (await test()) return; await page.waitForTimeout(100); }
    assert.fail(`${name}: ${what}\n${await stored("Start.md")}`);
  };
  const shot = (what) => page.screenshot({ path: join(evidence, `${name}-${what}.png`) });
  const paste = (text) => page.locator(".ProseMirror").first().evaluate((node, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    node.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
  const file = (path) => page.locator(`nav[aria-label="Files"] button[title="${path}"]`);
  if (phone) await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
  // A plain Markdown file: its link to another note and its written address can be followed, and it stays as it is.
  const folder = page.locator('nav[aria-label="Files"] [data-explorer-folder="Trips"]').first();
  if (!await file("Trips/Plain.md").isVisible()) await folder.click();
  await file("Trips/Plain.md").click();
  const written = page.locator('.ProseMirror a[href="https://example.com/map"]');
  await written.waitFor();
  assert.equal(await written.innerText(), "https://example.com/map");
  assert.equal(await page.locator('.ProseMirror a[href*="code"]').count(), 0, "code stays code");
  await shot("plain-links");
  await page.locator(".ProseMirror .link-note", { hasText: "the lake" }).click();
  await page.locator(".ProseMirror", { hasText: "By boat." }).waitFor();
  assert.equal(await stored("Trips/Plain.md"), SEED["Trips/Plain.md"]);
  if (phone) { await page.goto(url); await page.waitForFunction(() => window.pkmSpike); }
  if (phone) await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
  await file("Start.md").click();
  await page.locator(".ProseMirror", { hasText: "Read here." }).waitFor();

  await page.getByText("Read here.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" ");
  await paste("https://example.com/a_(b)?x=1");
  await until("a pasted address is a link", async () => (await stored("Start.md")).includes("](https://example.com/a_%28b%29?x=1)"));
  await page.locator('.ProseMirror a[href^="https://example.com"]').waitFor();

  // A property and a base name a note as its text does: by name, wherever its folder is.
  if (!phone) {
    const link = (within, words) => page.locator(`${within} .bv-link`, { hasText: words }).first();
    const ada = page.locator(".ProseMirror", { hasText: "Plants trees." });
    const work = page.locator('nav[aria-label="Files"] [data-explorer-folder="Work"]').first();
    if (!await file("Work/Garden plan.md").isVisible()) await work.click();
    await file("Work/Garden plan.md").click();
    await page.locator(".ProseMirror", { hasText: "Dig first." }).waitFor();
    await page.getByText("Properties · 2").click();
    await shot("property-links");
    await link(".prop-cell", "Ada Berg").click();
    await ada.waitFor();
    await file("Work/Garden plan.md").click();
    await page.locator(".ProseMirror", { hasText: "Dig first." }).waitFor();
    if (!await link(".prop-cell", "Nobody yet").isVisible()) await page.getByText("Properties · 2").click();
    await link(".prop-cell", "Nobody yet").click();
    // Nobody is there yet, so the link offers to make the note.
    await page.locator("[data-missing-note]").getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Databases" }).or(page.getByRole("tab", { name: "Databases" })).or(page.getByRole("radio", { name: "Databases" })).first().click();
    await page.locator('[data-base="Views/Work.base"]').click();
    await shot("base-links");
    await link(".base-view", "Ada Berg").click();
    await ada.waitFor();
    // Deleted, it gives its place back to the base it was opened from; from there Back leads on.
    await page.locator('details.editor-options > summary').click();
    await page.locator("[data-delete-note]").click();
    await page.locator("dialog.new-object button.danger").click();
    await page.locator(".base-view .bv-link", { hasText: "Ada Berg" }).first().waitFor();
    // A view is a place to come back to as well, and a closed tab leaves the one that was open before it.
    const shownTab = page.locator('.workspace-tab[data-active="true"]');
    await page.getByRole("button", { name: "Tasks", exact: true }).first().click();
    await until("Tasks has a tab", async () => /Tasks/.test(await shownTab.innerText()));
    await page.locator('[data-base="Views/Books.base"]').click();
    await until("the base took its place", async () => /Books/.test(await shownTab.innerText()));
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await until("Back leads to Tasks", async () => /Tasks/.test(await shownTab.innerText()));
    await page.getByRole("button", { name: "Forward", exact: true }).click();
    await until("Forward leads to the base", async () => /Books/.test(await shownTab.innerText()));
    await shownTab.getByRole("button", { name: /^Close/ }).click();
    await until("the base from before is open", async () => /Work/.test(await shownTab.innerText()));
    await page.getByRole("button", { name: "Files" }).or(page.getByRole("tab", { name: "Files" })).or(page.getByRole("radio", { name: "Files" })).first().click();
    await file("Start.md").click();
    await page.locator(".ProseMirror", { hasText: "Read here." }).waitFor();
  }

  if (!phone) {
    await page.locator('.ProseMirror a[href^="https://example.com"]').click({ button: "right" });
    await shot("link-menu");
    await page.locator('[data-menu-command="editLink"]').click();
    const form = page.locator(".format-link");
    assert.equal(await form.locator("input").first().inputValue(), "https://example.com/a_%28b%29?x=1");
    await form.locator("input").nth(1).fill("The example");
    await shot("link-window");
    await form.locator('button[type="submit"]').click();
    await until("the link has a name", async () => (await stored("Start.md")).includes("Read here. [The example](https://example.com/a_%28b%29?x=1)"));

    // A wikilink among the selected words stays: the name cannot be typed over it.
    await page.getByText("and a fact").click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await page.getByRole("button", { name: /^Link/ }).first().click();
    await form.waitFor();
    assert.equal(await form.locator("input").count(), 1, "no name to type");
    await form.locator("input").first().fill("https://example.com/all");
    await form.locator('button[type="submit"]').click();
    await until("the line is a link", async () => (await stored("Start.md")).includes("https://example.com/all"));
    assert.match(await stored("Start.md"), /See .*\[\[Other\]\].* and a fact.*\[\^1\]/);
    await page.keyboard.press("Control+z");
    await until("undo takes it back", async () => (await stored("Start.md")).includes("See [[Other]] and a fact[^1]."));

    await page.locator(".footnote-ref a").hover();
    const card = page.locator(".footnote-card");
    await card.waitFor();
    // The line is drawn anew under the resting pointer, as an edit or a save does: the words are there again.
    const reference = await page.locator(".footnote-ref").elementHandle();
    await page.keyboard.press("Control+Shift+z");
    await page.waitForFunction((old) => !old.isConnected, reference);
    await page.keyboard.press("Control+z");
    await until("the line is back once more", async () => (await stored("Start.md")).includes("See [[Other]] and a fact[^1]."));
    await page.waitForTimeout(300);
    await card.waitFor();
    assert.equal(await card.innerText(), "Snow is white, mostly.");
    await shot("footnote");
    // A save draws the note anew under a mouse that rests: the card is there again.
    await page.evaluate(() => { window.__reference = document.querySelector(".footnote-ref a"); });
    await page.keyboard.press("Control+Shift+z");
    await page.keyboard.press("Control+z");
    await until("the footnote is drawn anew", () => page.evaluate(() => !window.__reference.isConnected));
    await page.waitForTimeout(500);
    assert.equal(await card.count(), 1, "the card stays while the mouse rests on the footnote");
    await page.mouse.move(5, 5);
    await card.waitFor({ state: "detached" });

    const tabs = page.locator("[data-workspace-tab]");
    const before = await tabs.count();
    await page.locator(".ProseMirror button.wikilink, .ProseMirror [data-menu-link]", { hasText: "Other" }).first().click({ button: "middle" });
    await until("the middle button opens a tab", async () => await tabs.count() === before + 1);
    assert.ok(await page.locator(".ProseMirror", { hasText: "Read here." }).isVisible(), "the note stays in front");
    await tabs.filter({ hasText: "Other" }).first().click();
    await page.locator(".ProseMirror", { hasText: "Text." }).waitFor();

    await file("Board.canvas").click();
    await page.locator(".canvas-view").waitFor();
    await page.locator('details:has([data-export-canvas]) > summary').click();
    const away = page.locator("[data-delete-note]");
    assert.equal(await away.innerText(), "Delete…");
    assert.equal(await away.evaluate((button) => getComputedStyle(button).color), await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.color = "var(--color-danger)";
      const wanted = getComputedStyle(probe).color;
      probe.remove();
      return wanted;
    }), "deleting is red");
    await shot("canvas-menu");
    const saved = page.waitForEvent("download");
    await page.locator('[data-export-canvas="svg"]').click();
    assert.match((await saved).suggestedFilename(), /\.svg$/);
    await page.locator('details:has([data-export-canvas]) > summary').click();
    await away.click();
    await page.locator("dialog.new-object button.danger").click();
    await file("Board.canvas").waitFor({ state: "detached" });

    await page.getByRole("button", { name: "Databases" }).or(page.getByRole("tab", { name: "Databases" })).or(page.getByRole("radio", { name: "Databases" })).first().click();
    await page.locator('[data-base="Views/Books.base"]').click({ button: "right" });
    const remove = page.locator('[data-menu-command="delete"]');
    const red = await remove.evaluate((button) => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.color = "var(--color-danger)";
      const wanted = getComputedStyle(probe).color;
      probe.remove();
      return [getComputedStyle(button).color, wanted];
    });
    assert.equal(red[0], red[1], "deleting is red");
    await shot("base-menu");
    await remove.click();
    await page.locator('[data-base="Views/Books.base"]').waitFor({ state: "detached" });
    await page.locator("[data-explorer-undo]").click();
    await page.locator('[data-base="Views/Books.base"]').waitFor();
  }
  await context.close();
}

const wide = { viewport: { width: 1440, height: 900 } };
const runs = await Promise.allSettled([
  run("desktop-light", { ...wide, colorScheme: "light" }, false),
  run("desktop-dark", { ...wide, colorScheme: "dark" }, false),
  run("phone", { viewport: { width: 412, height: 915 }, hasTouch: true, ...(options.browser === "firefox" ? {} : { isMobile: true }) }, true),
]);
await browser.close();
await close?.();
for (const each of runs) if (each.status === "rejected") failures.push(String(each.reason?.stack ?? each.reason));
if (failures.length) { console.error(failures.join("\n\n")); process.exit(1); }
console.log("links: ok");
process.exit(0);
