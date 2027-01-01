#!/usr/bin/env node
// More than three open notes: a bin stands before the tabs. A press lifts its
// lid, the tabs fall in, and only the home page stays; they can be reopened.
// And what is pressed while a note is still on its way is what opens.
//   NODE_PATH=<playwright> node scripts/web_tab_bin_probe.mjs   (needs apps/web/dist)
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Rig, browserType, root, serve } from "./block_editor_rig.mjs";

const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results/tab-bin");
await mkdir(evidence, { recursive: true });
const names = ["One", "Two", "Three", "Four"];
const NOTES = Object.fromEntries(names.map((name) => [`${name}.md`, `# ${name}\n\nText of ${name}.\n`]));
const server = await serve(), browser = await browserType().launch();

async function run(mode, still) {
  const r = await Rig.open(browser, server.url, NOTES, { theme: mode }), { page } = r;
  await page.reload();
  if (still) await page.emulateMedia({ reducedMotion: "reduce" });
  const bin = page.getByRole("button", { name: "Close all tabs" }), tabs = page.locator(".workspace-tablist .workspace-tab");
  for (const [at, name] of names.entries()) {
    if (at) await page.getByRole("button", { name: "New tab", exact: true }).click();
    await page.locator(".side").locator(`[data-open-path="${name}.md"]`).first().click();
    await page.locator(`.workspace-tab[data-tab-path="${name}.md"]`).waitFor();
    if (at < 3) assert.equal(await bin.count(), 0, `none with ${at + 1} notes`);
  }
  await bin.waitFor();
  assert.ok((await bin.boundingBox()).x < (await tabs.first().boundingBox()).x, "it stands first");
  await page.screenshot({ path: join(evidence, `bin-${mode}.png`), clip: { x: 280, y: 0, width: 860, height: 60 } });
  // What was just written is kept.
  await page.locator(".ProseMirror").first().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Last words.");
  const seen = page.evaluate(() => new Promise((done) => {
    const angles = [], start = performance.now(); let most = 0;
    const read = () => {
      const lid = document.querySelector(".tab-bin-lid");
      if (lid) { const { a, b } = new DOMMatrix(getComputedStyle(lid).transform); angles.push(Math.round(Math.atan2(b, a) * 180 / Math.PI)); }
      most = Math.max(most, document.querySelectorAll(".tab-flight .workspace-tab").length);
      if (performance.now() - start < 1500) requestAnimationFrame(read); else done({ lift: Math.min(...angles), most, left: document.querySelectorAll(".tab-flight").length });
    };
    read();
  }));
  await bin.click();
  if (!still) { await page.waitForTimeout(260); await page.screenshot({ path: join(evidence, `flight-${mode}.png`), clip: { x: 280, y: 0, width: 860, height: 60 } }); }
  const { lift, most, left } = await seen;
  if (still) assert.equal(most, 0, "with less motion nothing flies");
  else { assert.ok(lift < -30, `the lid tilts, not only ${lift}`); assert.ok(most >= 4, "every tab falls in"); }
  assert.equal(left, 0, "nothing of it stays");
  assert.equal(await tabs.count(), 1, "one tab stays");
  assert.equal(await tabs.first().getAttribute("data-tab-path"), "", "the home page");
  assert.equal(await bin.count(), 0);
  await page.waitForFunction(async () => { const bytes = await window.pkmSpike.store.readBytes("Four.md"); return new TextDecoder().decode(bytes).includes("Last words."); }).catch(() => {});
  assert.match(await page.evaluate(async () => new TextDecoder().decode(await window.pkmSpike.store.readBytes("Four.md"))), /Last words\./, "the last words are saved");
  await page.keyboard.press("Control+Shift+T");
  await page.locator('.workspace-tab[data-tab-path="Four.md"]').waitFor();
  assert.deepEqual(r.errors, []);
  await r.close();
}
/** A slow disk: a press on another file, or on a view, is not lost while the first one is read, and the first does not come back over it. */
async function slow() {
  const r = await Rig.open(browser, server.url, NOTES), { page } = r;
  await page.evaluate(() => {
    const { host } = window.pkmSpike, read = host.readNote.bind(host);
    window.asked = 0;
    host.readNote = async (path) => { if (path === "Two.md") { window.asked += 1; await new Promise((done) => setTimeout(done, 1200)); } return read(path); };
  });
  const file = (name) => page.locator(".side").locator(`[data-open-path="${name}.md"]`).first(), shown = (name) => page.locator(`.note-header[data-path="${name}.md"]`);
  const begin = async (count) => { await file("Two").click(); await page.waitForFunction((count) => window.asked === count, count); };
  await begin(1);
  await file("Three").click({ timeout: 800 });
  await shown("Three").waitFor({ state: "attached", timeout: 800 });
  await page.waitForTimeout(1500);
  assert.equal(await shown("Three").count(), 1, "the last one asked for stays");
  await begin(2);
  await page.getByRole("button", { name: /^Flake/ }).first().click({ timeout: 800 });
  await page.locator('[role="tab"][aria-selected="true"]', { hasText: "Flake" }).waitFor({ timeout: 800 });
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('[role="tab"][aria-selected="true"]', { hasText: "Flake" }).count(), 1, "a view stays too");
  await file("One").click();
  await shown("One").waitFor({ state: "attached" });
  assert.deepEqual(r.errors, []);
  await r.close();
}
const jobs = { slow, light: () => run("light"), dark: () => run("dark"), still: () => run("light", true) };
try {
  const done = await Promise.allSettled(Object.values(jobs).map((job) => job()));
  Object.keys(jobs).forEach((name, at) => console.log(done[at].status === "fulfilled" ? `PASS ${name}` : `FAIL ${name}: ${done[at].reason?.stack}`));
  if (done.some(({ status }) => status === "rejected")) process.exitCode = 1;
} finally { await browser.close(); await server.close(); }
