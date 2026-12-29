// The Daily view in the web app: New daily asks for its day, a deleted day is
// noticed at once, and the dates the app keeps are written and shown.
// NODE_PATH=<playwright> node scripts/web_daily_probe.mjs   (needs apps/web/dist)
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Rig, browserType, root, serve } from "./block_editor_rig.mjs";

const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results/daily");
await mkdir(evidence, { recursive: true });
const local = (at) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
const NOTES = {
  ".frostflake/notebook.json": '{"version":1,"kind":"objects"}', "Start.md": "# Start\n",
  "Templates/Daily.md": "---\ntype: Daily\nfrostflake:\n  plural: Daily\n  icon: calendar\n  auto:\n    created: true\n    updated: true\n---\n# {{title}}\n",
  "Daily/2026-01-02.md": "---\ntype: Daily\n---\n# 2026-01-02\n\nOld day.\n",
};
const server = await serve(), browser = await browserType().launch();
try {
  await Promise.all([false, true].map(async (phone) => {
    const shell = phone ? "phone" : "desktop", r = await Rig.open(browser, server.url, NOTES, { phone }), { page } = r;
    const shot = (name) => page.screenshot({ path: join(evidence, `daily-${name}-${shell}.png`) });
    const paths = () => page.evaluate(() => window.pkmSpike.store.list());
    const palette = async (text) => {
      // The app listens for its keys a moment after the first draw.
      const field = page.getByPlaceholder("Search names, text, #tags, key:value");
      for (let tries = 0; tries < 10 && !await field.isVisible(); tries += 1) { await page.keyboard.press("Control+k"); await page.waitForTimeout(300); }
      await field.fill(`/${text}`);
      await page.getByRole("option", { name: text }).first().click();
    };
    // New daily: the day, never a title.
    await palette("New Daily");
    const day = page.locator('.new-object input[type="date"]');
    await day.waitFor();
    assert.equal(await day.inputValue(), local(new Date()), "today is offered");
    await shot("ask");
    await day.fill("2026-03-04");
    await page.getByRole("button", { name: "Open day" }).click();
    await page.locator('.daily-editor[data-date="2026-03-04"] .ProseMirror').waitFor();
    assert.deepEqual((await paths()).filter((path) => path.startsWith("Daily/")).sort(), ["Daily/2026-01-02.md", "Daily/2026-03-04.md"]);
    await shot("new");
    // It is a Daily, with the dates the app keeps, and they stand among its properties.
    const made = await r.source("Daily/2026-03-04.md");
    for (const line of [/^type: Daily$/m, /^created: .*\d{4}-/m, /^updated: .*\d{4}-/m]) assert.match(made, line);
    const value = (key) => page.locator(`.obj-row[data-key="${key}"] .obj-value`);
    await value("updated").waitFor();
    assert.match(await value("date").innerText(), /\b4\b/, "the day is one of its properties");
    for (const key of ["created", "updated"]) assert.match(await value(key).innerText(), /\d:\d{2}/, "the kept dates are readable");
    const lefts = await page.locator(".obj-row > .obj-label").evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().left)));
    assert.equal(new Set(lefts).size, 1, `every property begins its own line: ${lefts}`);
    await shot("dates");
    // A day that has its note is opened as it is.
    if (phone) { assert.deepEqual(r.errors, []); console.log(`PASS ${shell}`); await r.close(); return; }
    const before = await r.source("Daily/2026-01-02.md");
    await palette("New Daily");
    await day.fill("2026-01-02");
    await page.getByRole("button", { name: "Open day" }).click();
    await page.locator('.daily-editor[data-date="2026-01-02"]', { hasText: "Old day." }).waitFor();
    assert.equal(await r.source("Daily/2026-01-02.md"), before);
    assert.deepEqual(r.errors, []);

    // A day deleted while it is open: a button in place of a page that swallows what is typed.
    {
      const today = local(new Date()), path = `Daily/${today}.md`;
      const f = await Rig.open(browser, server.url, { "Start.md": "# Start\n", "Daily/2026-01-02.md": "Old day.\n" });
      await f.page.getByRole("button", { name: "Daily", exact: true }).first().click();
      await f.page.locator(`.daily-editor[data-date="${today}"] .ProseMirror`).waitFor();
      const row = f.page.locator(`nav[aria-label="Files"] button[title="${path}"]`);
      if (!await row.isVisible()) await f.page.locator('nav[aria-label="Files"] button[title="Daily"]').click();
      await row.click({ button: "right" });
      await f.page.getByRole("menuitem", { name: /trash/i }).click();
      const sure = f.page.locator("dialog[open]").getByRole("button", { name: /trash/i });
      if (await sure.waitFor({ timeout: 1500 }).then(() => true, () => false)) await sure.click();
      const again = f.page.getByRole("button", { name: "Create this day's note" });
      await again.waitFor();
      assert.equal(await f.page.locator(".daily-editor").count(), 0, "the deleted day is not on the page");
      await f.page.screenshot({ path: join(evidence, "daily-deleted.png") });
      await again.click();
      await f.page.locator(`.daily-editor[data-date="${today}"] .ProseMirror`).click();
      await f.page.keyboard.type("Back again");
      await f.page.waitForFunction(async (at) => new TextDecoder().decode((await window.pkmSpike.store.read(at)).bytes).includes("Back again"), path);
      assert.deepEqual(f.errors, []);
      await f.close();
    }
    console.log(`PASS ${shell}`);
    await r.close();
  }));
} finally { await browser.close(); await server.close(); }
