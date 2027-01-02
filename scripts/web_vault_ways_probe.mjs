#!/usr/bin/env node
// Ways between notebooks: every step of the welcome screen leads back, the
// phone's More menu switches the vault, and the Flake of all notes marks none.
//   NODE_PATH=<playwright> node scripts/web_vault_ways_probe.mjs   (needs apps/web/dist)
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Rig, browserType, root, serve } from "./block_editor_rig.mjs";

const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results/vault-ways");
await mkdir(evidence, { recursive: true });
const NOTES = { "One.md": "# One\n\n[[Two]]\n", "Two.md": "# Two\n" };
const server = await serve(), browser = await browserType().launch();
const shot = (page, name) => page.screenshot({ path: join(evidence, `${name}.png`) });

async function welcome(phone) {
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 } }), page = await context.newPage();
  await page.goto(new URL("?welcome=1", server.url).href);
  const ways = page.locator(".welcome-choices");
  for (const [name, leave] of [["Join a synced notebook", "press"], ["Join a synced notebook", "Escape"], ["Import notes", "press"]]) {
    const way = ways.getByRole("button", { name });
    await way.click();
    const back = page.locator(".welcome-page").getByRole("button", { name: "Back", exact: true });
    await back.first().waitFor();
    assert.equal(await back.count(), 1, `${name}: one way back`);
    if (name.startsWith("Join")) {
      await page.locator(".pair-join").waitFor();
      assert.ok((await back.boundingBox()).y < (await page.locator(".pair-join").boundingBox()).y, "above the step, where the other steps have it");
      if (leave === "press") await shot(page, `join-${phone ? "phone" : "desktop"}`);
    }
    if (leave === "press") await back.click(); else await page.keyboard.press("Escape");
    await way.waitFor();
  }
  await context.close();
}

async function vaults() {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }), page = await context.newPage(), errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    if (localStorage.getItem("rust-pkm.vaults")) return;
    localStorage.setItem("rust-pkm.vaults", JSON.stringify(["Field notes", "Garden"].map((name, at) => {
      const id = String(at + 1).repeat(32);
      return { id, name, location: `notes-${id}`, store: "opfs", last_opened: Math.floor(Date.now() / 1000) - at * 86400 };
    })));
  });
  await page.goto(new URL("?welcome=1", server.url).href);
  await page.locator(".welcome-page").getByRole("button", { name: /Field notes/ }).first().click();
  const more = () => page.getByRole("button", { name: "More", exact: true }).first().click();
  const sheet = page.getByRole("group", { name: "Switch vault" });
  await page.locator(".phone-shell").waitFor();
  await more();
  await page.locator('[data-sheet-item="vaults"]').click();
  await sheet.getByRole("button", { name: "Garden" }).waitFor();
  assert.equal(await sheet.locator('[aria-current="true"] > span:last-child').textContent(), "Field notes", "the open one is marked");
  await page.waitForTimeout(400);
  await shot(page, "vaults-phone");
  await sheet.getByRole("button", { name: "Garden" }).click();
  await sheet.waitFor({ state: "detached" });
  await page.locator(".phone-shell").waitFor();
  await more();
  await page.locator('[data-sheet-item="vaults"]').click();
  await sheet.getByRole("button", { name: "Field notes" }).waitFor();
  assert.equal(await sheet.locator('[aria-current="true"] > span:last-child').textContent(), "Garden", "the other vault is open");
  assert.deepEqual(errors, []);
  await context.close();
}

async function flake() {
  const r = await Rig.open(browser, server.url, NOTES), { page } = r;
  await page.reload();
  await page.locator('[data-open-path="One.md"], [data-path="One.md"]').first().click();
  await page.locator('.ProseMirror').first().waitFor();
  await page.locator(".side-bottom, .sidebar").getByRole("button", { name: "Flake" }).first().click();
  await page.locator(".graph-node").first().waitFor({ state: "attached" });
  const marked = page.locator(".graph-node.current");
  await page.getByRole("button", { name: "This note", exact: true }).click();
  await marked.waitFor({ state: "attached" });
  await page.getByRole("button", { name: "Whole vault", exact: true }).click();
  await marked.waitFor({ state: "detached" });
  await page.locator(".graph-node").nth(1).waitFor({ state: "attached" });
  assert.equal(await marked.count(), 0, "no note stands out among all of them");
  await page.waitForTimeout(400);
  await shot(page, "flake-vault");
  assert.deepEqual(r.errors, []);
  await r.close();
}
const jobs = { "welcome desktop": () => welcome(false), "welcome phone": () => welcome(true), vaults, flake };
try {
  const done = await Promise.allSettled(Object.values(jobs).map((job) => job()));
  Object.keys(jobs).forEach((name, at) => console.log(done[at].status === "fulfilled" ? `PASS ${name}` : `FAIL ${name}: ${done[at].reason?.stack}`));
  if (done.some(({ status }) => status === "rejected")) process.exitCode = 1;
} finally { await browser.close(); await server.close(); }
