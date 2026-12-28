// Making an object of a capture: its properties offer what the type's other
// objects have, and only those of that type.
// NODE_PATH=<playwright> node scripts/web_inbox_suggest_probe.mjs   (needs apps/web/dist)
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Rig, browserType, root, serve } from "./block_editor_rig.mjs";
import { openScreen } from "./web_phone.mjs";

const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results/inbox-suggest");
await mkdir(evidence, { recursive: true });
const book = (author, genres) => `---\ntype: Book\nauthor: ${author}\ngenres: [${genres}]\n---\n# Book\n`;
const NOTES = {
  ".frostflake/notebook.json": '{"version":1,"kind":"objects"}',
  "Templates/Book.md": "---\ntype: Book\nauthor: \"\"\ngenres: []\nfrostflake:\n  plural: Books\n  icon: book\n---\n# {{title}}\n",
  "Templates/Film.md": "---\ntype: Film\nauthor: \"\"\nfrostflake:\n  plural: Films\n---\n# {{title}}\n",
  "Books/A.md": book("Le Guin", "Fantasy, Classic"), "Books/B.md": book("Lem", "Classic"),
  "Films/C.md": "---\ntype: Film\nauthor: Tarkovsky\n---\n# C\n",
};
const server = await serve(), browser = await browserType().launch();
try {
  await Promise.all([false, true].map(async (phone) => {
    const shell = phone ? "phone" : "desktop", r = await Rig.open(browser, server.url, NOTES, { phone }), { page } = r;
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    if (phone) await openScreen(page, "Inbox");
    else await page.locator(".inbox-open").first().click();
    const inbox = page.locator("section.object-inbox");
    await inbox.locator(".inbox-capture textarea").fill("Solaris");
    await inbox.getByRole("button", { name: "Save to Inbox" }).click();
    await inbox.locator('ul[aria-label^="To process"] li[data-path] [data-inbox-convert]').last().click();
    await page.getByRole("dialog", { name: /^Convert “/ }).getByRole("button", { name: /^Object/ }).click();
    const dialog = page.getByRole("dialog", { name: "Convert to an object" });
    await dialog.getByRole("radio", { name: "Book" }).click();
    const box = (key) => dialog.locator("label.task-form-field").filter({ has: page.locator("span", { hasText: new RegExp(`^${key}$`, "i") }) });
    const offered = (key) => box(key).locator("datalist option").evaluateAll((all) => all.map((one) => one.value));
    await box("author").locator("option").first().waitFor({ state: "attached" });
    assert.deepEqual((await offered("author")).sort(), ["Le Guin", "Lem"], "a film's author is not a book's");
    await box("genres").locator("input").fill("Classic, F");
    assert.deepEqual(await offered("genres"), ["Classic, Fantasy"]);
    await box("genres").locator("input").fill("Classic, Fantasy");
    await box("author").locator("input").fill("Lem");
    await page.screenshot({ path: join(evidence, `inbox-suggest-${shell}.png`) });
    await dialog.locator("button[type=submit]").click();
    await dialog.waitFor({ state: "detached" });
    const made = await page.evaluate(async () => { for (const path of ["Books/Solaris.md", "Solaris.md"]) { try { const bytes = await window.pkmSpike.store.readBytes(path); if (bytes) return new TextDecoder().decode(bytes); } catch { /* the other */ } } return ""; });
    assert.match(made, /author: "?Lem/);
    assert.match(made, /Classic[\s\S]*Fantasy/);
    assert.deepEqual(r.errors, []);
    console.log(`PASS ${shell}`);
    await r.close();
  }));
} finally { await browser.close(); await server.close(); }
