#!/usr/bin/env node
// Canvases, drawings, tables and files have templates like the types: opened
// from the settings of their kind, changed as an ordinary file, with
// properties; a new one starts from them. Desktop and phone. Synthetic files only.
//   NODE_PATH=<playwright> node scripts/web_file_templates_probe.mjs   (needs apps/web/dist)
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Rig, browserType, root, serve } from "./block_editor_rig.mjs";
import { exampleNotebook } from "./example_notes.mjs";

const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results/file-templates");
await mkdir(evidence, { recursive: true });
const server = await serve(), browser = await browserType().launch();

async function run(name, options) {
  const phone = !!options.phone, r = await Rig.open(browser, server.url, {}, options), { page } = r;
  await page.evaluate(async (files) => { for (const { path, source } of files) await window.pkmSpike.store.put(path, new TextEncoder().encode(source)); }, await exampleNotebook(page, "2026-03-07"));
  // The kinds with nothing in them are folded away; here they stay in sight.
  await page.evaluate(() => { for (const id of ["empty", "files", "system", "types", "more"]) localStorage.setItem(`pkm-objects-${id}`, "open"); });
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  const shot = async (what) => { await page.waitForTimeout(350); await page.screenshot({ path: join(evidence, `${what}-${name}.png`) }); };
  const text = (path) => page.evaluate(async (at) => { const bytes = await window.pkmSpike.store.readBytes(at); return bytes && new TextDecoder().decode(bytes); }, path);
  const until = async (what, test) => { for (let left = 80; !(await test()); left -= 1) { assert.ok(left, what); await page.waitForTimeout(100); } };
  const paths = () => page.evaluate(() => window.pkmSpike.store.list());
  const settings = async (kind) => {
    const close = page.getByRole("button", { name: "Close settings" });
    if (phone && await close.first().isVisible()) await close.first().click();
    if (phone && !await page.getByRole("navigation", { name: "Main" }).isVisible()) await page.getByRole("button", { name: "Back" }).first().click();
    if (phone) await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Objects", exact: true }).click();
    const row = page.locator(`[data-object-row="${kind}"]`).first();
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Settings of/ }).click();
    const panel = page.locator(`[data-kind-panel="${kind}"]`);
    await panel.waitFor();
    return panel;
  };

  // A canvas: the template is made on its first opening, and changed like any canvas.
  let panel = await settings("canvases");
  await panel.locator('[data-template="Templates/Canvas.canvas"]').waitFor();
  assert.equal(await text("Templates/Canvas.canvas"), null, "nothing is written before it is opened");
  await shot("panel-before");
  await panel.locator('[data-template="Templates/Canvas.canvas"]').click();
  await until("the template is made", () => text("Templates/Canvas.canvas"));
  await page.locator(".canvas-view, .canvas-plane").first().waitFor();
  await shot("template-open");
  const node = { id: "a", type: "text", text: "Plan of {{date}}", x: 0, y: 0, width: 260, height: 120 };
  await page.evaluate(async (canvas) => {
    const { store } = window.pkmSpike, put = (path, value) => store.put(path, new TextEncoder().encode(value));
    await put("Templates/Canvas.canvas", JSON.stringify(canvas));
    await put("Templates/.Canvas.canvas.properties.md", "---\nstatus: open\nstarted: \"{{date}}\"\n---\n");
    await put("Templates/Trip.canvas", JSON.stringify({ nodes: [{ ...canvas.nodes[0], text: "Trip" }], edges: [] }));
  }, { nodes: [node], edges: [] });
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  panel = await settings("canvases");
  // The same rows as a type of object has; what an older template holds are its properties.
  await panel.locator('[data-property="started"]').waitFor();
  assert.deepEqual(await panel.locator("[data-property]").evaluateAll((all) => all.map((each) => `${each.dataset.property}: ${each.querySelector("small").textContent}`)), ["status: Text", "started: Date", "created: Filled in for you", "updated: Filled in for you"]);
  await panel.locator('[data-property="status"] > button').click();
  assert.match(await page.locator("dialog[open] .type-preset").innerText(), /open/, "what a new one starts with");
  await page.keyboard.press("Escape");
  await until("both templates are listed", async () => await panel.locator("[data-template]").count() === 2);
  await shot("panel");
  // The list offers both, the default first.
  if (!phone) {
    await page.locator('[data-object-row="canvases"]').first().click();
    await page.locator('[data-new-file="canvases"]').click();
    assert.deepEqual(await page.locator("[data-start-from]").evaluateAll((all) => all.map((one) => one.dataset.startFrom)), ["Templates/Canvas.canvas", "Templates/Trip.canvas"]);
    assert.equal(await page.locator('.bv-card[data-path^="Templates/"], [data-path^="Templates/"]').count(), 0, "a template is no canvas of the list");
    await shot("new-from");
    await page.locator('[data-start-from="Templates/Canvas.canvas"]').click();
    await until("a canvas from the template", () => text("Canvases/New canvas.canvas"));
    const made = await text("Canvases/New canvas.canvas"), day = await page.evaluate(() => { const now = new Date(), two = (n) => String(n).padStart(2, "0"); return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`; });
    assert.ok(made.includes(`Plan of ${day}`), made);
    await until("with its properties", () => text("Canvases/.New canvas.canvas.properties.md"));
    assert.match(await text("Canvases/.New canvas.canvas.properties.md"), new RegExp(`status: open\\nstarted: "?${day}`));
    await until("with the days it was made and changed", async () => new RegExp(`created: "?${day}T[^]*updated: "?${day}T`).test(await text("Canvases/.New canvas.canvas.properties.md")));
    await shot("canvas-made");
    // Another default.
    panel = await settings("canvases");
    await panel.locator('[data-make-default="Templates/Trip.canvas"]').click();
    await until("the choice is kept", async () => (await text(".frostflake/objects.json"))?.includes("Templates/Trip.canvas"));
    assert.equal(await panel.locator("[data-template]").first().getAttribute("data-template"), "Templates/Trip.canvas");
  }

  if (phone) { await page.reload(); await page.waitForFunction(() => window.pkmSpike); }
  // A property for tables, from their settings; a new table starts with it.
  panel = await settings("tables");
  await panel.locator("[data-add-property]").click();
  await page.locator("[data-property-name]").fill("Status");
  await page.locator('.kind-tiles [data-kind="choice"]').click();
  await page.getByRole("button", { name: "Add an option" }).click();
  await page.locator(".type-options li input").fill("Draft");
  await page.locator('[data-option-color="Draft"]').click();
  await page.locator('.type-colors [data-type-color="rose"]').click();
  await shot("option-colour");
  await page.locator("dialog[open] .type-preset").click();
  await page.locator("dialog[open]").last().getByRole("button", { name: "Draft" }).click();
  assert.equal(await page.locator("dialog[open] .type-preset .bv-pill").getAttribute("data-type-color"), "rose", "the colour is the option's everywhere");
  await page.locator("[data-property-save]").click();
  await panel.locator('[data-property="status"]').waitFor();
  assert.match(await panel.locator('[data-property="status"]').innerText(), /Choice · 1/);
  await until("the table template is made, with what new ones start with", async () => /status: Draft/.test(await text("Templates/.Table.csv.properties.md") ?? "") && await text("Templates/Table.csv") !== null);
  await until("the vault keeps it", async () => JSON.parse(await text(".frostflake/objects.json") ?? "{}").looks?.tables?.properties);
  const kept = JSON.parse(await text(".frostflake/objects.json"));
  assert.deepEqual([kept.looks.tables.properties, kept.tones], [[{ key: "status", kind: "text", choices: ["Draft"], default: "Draft" }], { draft: "rose" }]);
  await shot("table-panel");
  // A drawing's template opens as a drawing.
  panel = await settings("drawings");
  await panel.locator('[data-template="Templates/Drawing.excalidraw.md"]').click();
  await until("the drawing template is made", () => text("Templates/Drawing.excalidraw.md"));
  await page.locator(".excalidraw").first().waitFor({ timeout: 20000 });
  assert.equal((await paths()).filter((path) => path.startsWith("Drawings/")).length, 0);

  // Files: the settings have the look, the properties and the template; a new file gets what the template says.
  panel = await settings("files");
  await page.locator('[data-type-panel="File"] [data-template="Templates/File.md"]').waitFor();
  assert.equal(await page.locator('[data-type-panel="File"] [data-remove-type]').count(), 0, "the app's own type stays");
  await shot("files-panel");
  await page.evaluate(async () => {
    const { store } = window.pkmSpike, old = new TextDecoder().decode(await store.readBytes("Templates/File.md"));
    await store.put("Templates/File.md", new TextEncoder().encode(old.replace("file:", "shelf: Papers\nfile:") + "\n## What for\n"));
  });
  const wrapper = await page.evaluate(async () => { const { host } = window.pkmSpike; const { path } = await host.importAttachment({ bytes: new TextEncoder().encode("%PDF-1.0"), name: "Plan.pdf" }); return host.findFileWrapper(path); });
  const object = await text(wrapper);
  assert.ok(object.includes("shelf: Papers") && object.includes("[[Attachments/Plan.pdf]]") && object.includes("## What for"), object);
  assert.deepEqual(r.errors, []);
  await r.close();
}
const jobs = { desktop: { }, dark: { theme: "dark" }, phone: { phone: true } };
try {
  const done = await Promise.allSettled(Object.entries(jobs).map(([name, options]) => run(name, options)));
  Object.keys(jobs).forEach((name, at) => console.log(done[at].status === "fulfilled" ? `PASS ${name}` : `FAIL ${name}: ${done[at].reason?.stack}`));
  if (done.some(({ status }) => status === "rejected")) process.exitCode = 1;
} finally { await browser.close(); await server.close(); }
