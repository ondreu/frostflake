// The cover and the picture of an object, as a person gives them: always
// offered beside its type, written only when one is chosen, from the vault, the
// clipboard or a phone's camera; many pictures keep their size; and a link in a
// property opens.
// NODE_PATH=<playwright> node scripts/web_object_pictures_probe.mjs   (needs apps/web/dist)
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Rig, browserType, root, serve } from "./block_editor_rig.mjs";

const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results/object-pictures");
await mkdir(evidence, { recursive: true });
const DOT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const BOOK = "---\ntype: Book\nabout: \"[[Dune]]\"\nsource: \"[the note](Notes/Other.md)\"\n---\n# One\n\nText.\n";
const NOTES = {
  ".frostflake/notebook.json": '{"version":1,"kind":"objects"}',
  "Templates/Book.md": "---\ntype: Book\nabout:\nsource:\nfrostflake:\n  plural: Books\n  icon: book\n---\n# {{title}}\n",
  "Books/One.md": BOOK, "Books/Dune.md": "---\ntype: Book\n---\n# Dune\n", "Notes/Other.md": "# Other\n",
};
const server = await serve(), browser = await browserType().launch();
try {
  await Promise.all([false, true].map(async (phone) => {
    const shell = phone ? "phone" : "desktop", r = await Rig.open(browser, server.url, NOTES, { phone }), { page } = r;
    const shot = (name) => page.screenshot({ path: join(evidence, `pictures-${name}-${shell}.png`) });
    await page.evaluate(async (dot) => {
      const bytes = Uint8Array.from(atob(dot), (one) => one.charCodeAt(0));
      for (let at = 0; at < 40; at += 1) await window.pkmSpike.store.put(`Attachments/picture ${at}.png`, bytes);
    }, DOT);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await open("One", "Books/One.md");

    // Beside the type, and the note is as it was.
    const add = (role) => page.locator(`.note-type-line [data-add-media="${role}"]`);
    await add("cover").waitFor();
    await add("picture").waitFor();
    const [chip, word] = await Promise.all([page.locator(".type-chip").first().boundingBox(), add("cover").boundingBox()]);
    assert.ok(Math.abs(chip.y + chip.height / 2 - word.y - word.height / 2) < 4, "it stands on the type's line");
    await shot("offer");
    assert.equal(await r.source("Books/One.md"), BOOK, "nothing is written before one is chosen");

    // Many pictures: each keeps its height.
    await add("picture").click();
    await page.locator(".media-thumb").nth(20).waitFor({ state: "attached" });
    const heights = await page.locator(".media-thumb").evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height));
    assert.ok(Math.min(...heights) > 90, `the pictures are squashed: ${Math.min(...heights)}`);
    assert.equal(await page.locator("[data-camera]").count(), phone ? 1 : 0, "a phone can take a photo");
    await shot("picker");

    // Ctrl+V, as a screenshot comes.
    await page.evaluate((dot) => {
      const clip = new DataTransfer();
      clip.items.add(new File([Uint8Array.from(atob(dot), (one) => one.charCodeAt(0))], "image.png", { type: "image/png" }));
      document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clip, bubbles: true, cancelable: true }));
    }, DOT);
    await page.locator(".note-picture").waitFor();
    assert.match(await r.source("Books/One.md"), /^picture: "?\[\[.*image.*\.png\]\]"?$/m);
    assert.equal(await add("picture").count(), 0, "it is not offered once it is there");
    assert.doesNotMatch(await r.source("Books/One.md"), /^cover/m, "no empty cover is left");
    await shot("pasted");

    // Links open, and are shown without their Markdown.
    const link = page.locator('[data-key="source"] .bv-link');
    assert.equal(await link.innerText(), "the note");
    await link.click();
    await page.locator('.note-header[data-path="Notes/Other.md"]').first().waitFor({ state: "attached" });
    assert.deepEqual(r.errors, []);
    console.log(`PASS ${shell}`);
    await r.close();

    async function open(name, path) {
      const field = page.getByPlaceholder("Search names, text, #tags, key:value");
      for (let tries = 0; tries < 10 && !await field.isVisible(); tries += 1) { await page.keyboard.press("Control+k"); await page.waitForTimeout(300); }
      await field.fill(name);
      await page.getByRole("option", { name }).first().click();
      await page.locator(`.note-header[data-path="${path}"]`).first().waitFor({ state: "attached" });
    }
  }));
} finally { await browser.close(); await server.close(); }
