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
    // The same rows and the same editors as in a note.
    const value = (key) => dialog.locator(`.obj-row[data-key="${key}"] .obj-value`);
    const pop = page.locator("dialog.bv-pop[open]");
    const close = async () => { await page.mouse.click(4, 4); await pop.waitFor({ state: "detached" }); };
    await value("author").click();
    await pop.getByText("Le Guin").waitFor();
    assert.equal(await pop.getByText("Tarkovsky").count(), 0, "a film's author is not a book's");
    await page.screenshot({ path: join(evidence, `inbox-suggest-${shell}-open.png`) });
    await pop.locator("input, textarea").first().fill("Lem");
    await page.keyboard.press("Enter");
    if (await pop.count()) await close();
    assert.equal((await value("author").innerText()).trim(), "Lem");
    assert.equal(await dialog.count(), 1, "saving a value does not make the object");
    await value("genres").click();
    for (const genre of ["Classic", "Fantasy"]) { await pop.locator("input").first().fill(genre); await page.keyboard.press("Enter"); }
    if (await pop.count()) await close();
    assert.match(await value("genres").innerText(), /Classic[\s\S]*Fantasy/);
    // Escape closes the editor alone.
    await value("author").click(); await pop.waitFor(); await page.keyboard.press("Escape"); await pop.waitFor({ state: "detached" });
    assert.equal(await dialog.count(), 1, "the window stays");
    if (phone) { // So does the phone's Back.
      await value("author").click(); await pop.waitFor(); await page.goBack(); await pop.waitFor({ state: "detached" });
      assert.equal(await dialog.count(), 1, "Back leaves the window");
    }
    await page.screenshot({ path: join(evidence, `inbox-suggest-${shell}.png`) });
    await dialog.locator("button[type=submit]").click();
    await dialog.waitFor({ state: "detached" });
    const made = await page.evaluate(async () => { for (const path of ["Books/Solaris.md", "Solaris.md"]) { try { const bytes = await window.pkmSpike.store.readBytes(path); if (bytes) return new TextDecoder().decode(bytes); } catch { /* the other */ } } return ""; });
    assert.match(made, /author: "?Lem/);
    assert.match(made, /Classic[\s\S]*Fantasy/);

    // Append to: today's daily note, made when there is none, and the pinned ones come first.
    await page.evaluate(() => window.pkmSpike.host.pin("Books/A.md"));
    for (const [text, choose, holds] of [["To today", "[data-pick-today]", (path) => /^Daily\/.*\.md$/.test(path)], ["To a pinned one", '[data-pick-pinned="Books/A.md"]', (path) => path === "Books/A.md"]]) {
      await inbox.locator(".inbox-capture textarea").fill(text);
      await inbox.getByRole("button", { name: "Save to Inbox" }).click();
      const row = inbox.locator('ul[aria-label^="To process"] li[data-path]', { hasText: text });
      const append = row.locator("[data-inbox-append]");
      if (await append.isVisible()) await append.click(); else { await row.locator("[data-inbox-more]").click(); await page.getByRole("menuitem", { name: /Append/ }).click(); }
      const window_ = page.getByRole("dialog", { name: "Append to…" });
      await window_.locator(choose).waitFor();
      await window_.locator('[data-pick-path]').first().waitFor();
      assert.equal(await window_.locator('[data-pick-path="Books/A.md"]').count(), 0, "a pinned note is offered once");
      // The first round made today's note; it has its place at the top.
      if (choose !== "[data-pick-today]") assert.equal(await window_.locator('[data-pick-path^="Daily/"]').count(), 0, "today's note is offered once");
      await page.screenshot({ path: join(evidence, `inbox-append-${shell}.png`) });
      await window_.locator(choose).click();
      await window_.waitFor({ state: "detached" });
      const got = await page.evaluate(async (words) => { const { store } = window.pkmSpike; const out = []; for (const path of await store.list()) if (/\.md$/.test(path) && new TextDecoder().decode(await store.readBytes(path)).includes(words)) out.push(path); return out; }, text);
      assert.ok(got.some(holds), `${text}: ${got}`);
    }
    assert.equal(await page.getByText("Put it in a folder").count(), 0);
    assert.deepEqual(r.errors, []);
    console.log(`PASS ${shell}`);
    await r.close();
  }));
} finally { await browser.close(); await server.close(); }
