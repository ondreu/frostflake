// One cover for all objects of a type, from the type's settings: those without
// one get it, an own one stays, new objects start with it, and Undo takes it back.
// NODE_PATH=<playwright> node scripts/web_type_cover_probe.mjs   (needs apps/web/dist)
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Rig, browserType, root, serve } from "./block_editor_rig.mjs";
import { openPhoneSettings } from "./web_phone.mjs";

const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results/type-cover");
await mkdir(evidence, { recursive: true });
const NOTES = {
  ".frostflake/notebook.json": '{"version":1,"kind":"objects"}',
  "Templates/Book.md": "---\ntype: Book\nauthor: \"\"\nfrostflake:\n  plural: Books\n  icon: book\n---\n# {{title}}\n",
  "Books/A.md": "---\ntype: Book\nauthor: Lem\n---\n# A\n",
  "Books/B.md": "---\ntype: Book\ncover: \"#a596dc\"\n---\n# B\n",
  "Notes/C.md": "# C\n",
};
const server = await serve(), browser = await browserType().launch();
try {
  await Promise.all([false, true].map(async (phone) => {
    const shell = phone ? "phone" : "desktop", r = await Rig.open(browser, server.url, NOTES, { phone }), { page } = r;
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    const shot = (name) => page.screenshot({ path: join(evidence, `type-cover-${name}-${shell}.png`) });
    const all = async () => Object.fromEntries(await Promise.all(Object.keys(NOTES).filter((path) => path.endsWith(".md")).map(async (path) => [path, await r.source(path)])));
    const before = await all();
    if (phone) await openPhoneSettings(page);
    else await page.getByRole("button", { name: "Settings" }).first().click();
    const settings = page.locator("section.settings-workspace, dialog.phone-settings");
    await settings.getByRole("button", { name: /^Objects/ }).click();
    await settings.locator(".type-settings .bv-menu").getByRole("button", { name: /^Book/ }).click();
    const panel = settings.locator('[data-type-panel="Book"]');
    await panel.locator('[data-fill="cover"]').click();
    await page.getByRole("dialog", { name: "Cover for all books" }).getByRole("button", { name: "Ready-made" }).or(page.getByRole("radio", { name: "Ready-made" })).or(page.getByRole("tab", { name: "Ready-made" })).first().click();
    await page.locator('[data-pick-ready="dawn"]').click();
    const plan = page.locator("[data-bulk-plan]");
    await plan.waitFor();
    assert.equal(await plan.getAttribute("data-bulk-plan"), "1", "the book with its own cover is left out");
    assert.deepEqual(await all(), before, "nothing is written before it is agreed to");
    await shot("asks");
    await page.locator("[data-bulk-confirm]").click();
    await until(async () => /cover: "?frostflake:dawn/.test(await r.source("Books/A.md")));
    const now = await all();
    assert.match(now["Templates/Book.md"], /cover: "?frostflake:dawn/);
    for (const path of ["Books/B.md", "Notes/C.md"]) assert.equal(now[path], before[path], path);
    await shot("done");
    await page.getByRole("button", { name: "Undo", exact: true }).first().click();
    await until(async () => JSON.stringify(await all()) === JSON.stringify(before));
    assert.deepEqual(r.errors, []);
    console.log(`PASS ${shell}`);
    await r.close();
    async function until(ready) { for (let tries = 0; tries < 80; tries += 1) { if (await ready()) return; await page.waitForTimeout(100); } assert.fail("it did not come"); }
  }));
} finally { await browser.close(); await server.close(); }
