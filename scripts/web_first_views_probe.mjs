#!/usr/bin/env node
// An older vault's untouched views get the first view of today: people as a
// gallery, days as a table. Once, with a way back; arranged views stay.
//   NODE_PATH=<playwright> node scripts/web_first_views_probe.mjs   (needs apps/web/dist)
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Rig, browserType, root, serve } from "./block_editor_rig.mjs";
import { exampleNotebook } from "./example_notes.mjs";

const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results/first-views");
await mkdir(evidence, { recursive: true });
const server = await serve(), browser = await browserType().launch();
/** The views of a base in another order, as text. */
const order = (source, next) => {
  const [head, ...views] = source.split(/^(?=  - type: )/m);
  return head + next.map((name) => { const found = views.find((view) => view.includes(`name: ${name}\n`)); assert.ok(found, name); return found; }).join("");
};
try {
  const r = await Rig.open(browser, server.url, {}, {}), { page } = r;
  const files = await exampleNotebook(page, "2026-12-30");
  const base = (name) => files.find((file) => file.path.split("/").pop() === `${name}.base`);
  const people = base("People") ?? base("Person"), daily = base("Daily");
  const fresh = people.source;
  people.source = order(fresh, ["All people", "Gallery"]);
  daily.source = daily.source.replace("  - type: table\n    name: All daily", "  - type: cards\n    name: All daily");
  assert.notEqual(people.source, fresh, "a new vault has the gallery first");
  assert.match(daily.source, /- type: cards\n    name: All daily/);
  await page.evaluate(async (all) => { for (const { path, source } of all) await window.pkmSpike.store.put(path, new TextEncoder().encode(source)); }, files);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  const text = (path) => page.evaluate(async (at) => new TextDecoder().decode(await window.pkmSpike.store.readBytes(at)), path);
  const until = async (what, test) => { for (let left = 80; !(await test()); left -= 1) { assert.ok(left, what); await page.waitForTimeout(100); } };
  const open = async (type) => { await page.locator(`[data-object-row="type:${type}"]`).first().click(); await page.locator('[role="tab"][aria-selected="true"]').first().waitFor(); };
  const chosen = () => page.locator('.base-tabs [role="tab"][aria-selected="true"], [role="tab"][aria-selected="true"]').allTextContents();

  await open("Person");
  await page.getByText("People open as a gallery now.").waitFor();
  assert.equal(await text(people.path), fresh, "as a new vault has it");
  await until("it is open", async () => (await chosen()).includes("Gallery"));
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(evidence, "people.png") });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await until("Undo brings the old order back", async () => await text(people.path) === people.source);
  await open("Daily");
  await page.getByText("Daily opens as a table now.").waitFor();
  assert.doesNotMatch(await text(daily.path), /- type: cards\n    name: All daily/);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(evidence, "daily.png") });
  // What was put back stays, after a restart too.
  await page.reload();
  await open("Person");
  await page.waitForTimeout(1200);
  assert.equal(await text(people.path), people.source, "asked once only");
  assert.deepEqual(r.errors, []);
  await r.close();
  console.log("web_first_views_probe: passed");
} finally { await browser.close(); await server.close(); }
