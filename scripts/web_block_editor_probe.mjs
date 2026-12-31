// The note as a block editor, by real typing, clicking and dragging in a
// browser (scripts/web_block_editor_cases.mjs), and on a phone. After every
// case the note's bytes must be exactly the expected ones, at once and after
// the autosave. Also: no click moves or resizes anything, and no Markdown is
// in sight.
//
//   node scripts/web_block_editor_probe.mjs [--browser chromium] [--only regex] [--part typing|looks]
import assert from "node:assert/strict";
import { Rig, browserType, serve } from "./block_editor_rig.mjs";
import { cases } from "./web_block_editor_cases.mjs";

const option = (name) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const only = option("--only") && new RegExp(option("--only"));
const part = option("--part");
const PAGES = 4;

// Compositions go through Chromium's own protocol.
const name = option("--browser") ?? "chromium";
const { url, close } = await serve();
const browser = await browserType(name).launch();
const failed = [];

async function attempt(rig, title, run) {
  try {
    await run();
    if (await rig.page.locator(".preview .banner").count()) throw new Error(`a banner: ${await rig.page.locator(".preview .banner").first().innerText()}`);
    if (rig.errors.length) throw new Error(rig.errors.splice(0).join("\n"));
  } catch (error) {
    failed.push(title);
    console.error(`FAIL ${title}: ${error.message}\n  note ${JSON.stringify(await rig.source().catch(() => null))}\n  page ${JSON.stringify(await rig.lines().catch(() => null))}`);
  }
}

const picked = cases.filter((each) => (!only || only.test(each.name)) && (name === "chromium" || !/\bime\b/.test(each.name)));
async function typing(shard) {
  // The pages share one clipboard, so the cases that use it run on one page, one after another.
  const mine = picked.filter((each, i) => (/paste\(|ControlOrMeta\+[cxv]/.test(each.run) ? 0 : i % PAGES) === shard);
  if (!mine.length) return;
  const path = (i) => `c${String(i).padStart(3, "0")}.md`;
  const rig = await Rig.open(browser, url, Object.fromEntries(mine.map((each, i) => [path(i), each.src])));
  for (const [i, each] of mine.entries()) await attempt(rig, each.name, async () => {
    await rig.note(path(i));
    await each.run(rig);
    await rig.saved(each.want);
    if (each.shows) await rig.shows(each.shows);
    await rig.wait(1150);
    await rig.saved(each.want, "after the autosave");
    if (each.shows) await rig.shows(each.shows, "after the autosave");
    if (!each.shows) return;
    await rig.page.reload();
    await rig.page.waitForFunction(() => window.pkmSpike, null, { timeout: 30_000 });
    await rig.note(path(i));
    await rig.shows(each.reopened, "after reopening");
  });
  await rig.page.context().close();
}

const EVERYTHING = `# Head ##

a **b** *c* ~~d~~ ==e== \`f\` \\*j\\* &amp; H<sub>2</sub>O <u>k</u> [l](https://x.cz) [[Other|lab]] #tag [^1] $x^2$

- plus
- [ ] done

> quote
> - in quote

> [!note] Title
> body **b**

[r]: https://r.cz

[^1]: Foot **note**

---

~~~py title="x"
code
~~~

| a | b |
|:-:|---|
| \`x\` **y** &lt; | [[Other\\|z]] |

$$
y
$$

end ^blk
`;

/** Everything in the note with its place in it. */
const places = (rig) => rig.page.evaluate(() => {
  const editor = document.querySelector(".preview .ProseMirror");
  const top = editor.getBoundingClientRect().top;
  // Distinct boxes: a wrapper that comes or goes without a size of its own moves nothing.
  return [...new Set([...editor.querySelectorAll("*")].filter((node) => !node.closest(".block-controls, .embed-bar, .katex, svg, .table-handle, .table-edge-add") && !node.matches(":is(td, th) :is(div, span)") && !/ProseMirror-|cell-text/.test(node.getAttribute("class") ?? "") || node.matches("td, th, [data-unit]"))
    .map((node) => { const box = node.getBoundingClientRect(); return box.width ? `${node.tagName} ${Math.round(box.x)} ${Math.round(box.y - top)} ${Math.round(box.width)} ${Math.round(box.height)}` : null; }).filter(Boolean))].join("\n");
});

async function still(phone) {
  const where = phone ? "phone" : "desktop";
  const rig = await Rig.open(browser, url, { "All.md": EVERYTHING, "Other.md": "x\n" }, { phone });
  await attempt(rig, `${where}: nothing moves and no Markdown shows`, async () => {
    await rig.note("All.md");
    await rig.wait(1200);
    const shown = (await rig.page.locator(".preview .ProseMirror").innerText()).replace("*j*", "");
    assert.doesNotMatch(shown, /\*|~~|==|`|\[\[|\]\]|\]\(|\$|&\w+;|<\/?\w|\^|^#+ | #+$|^>|\[!|\[[ x]\]|\|/m, "Markdown is in sight");
    const before = await places(rig);
    const count = await rig.page.locator(".preview .ProseMirror > *").count();
    for (let i = 0; i < count; i += 1) {
      const block = rig.page.locator(".preview .ProseMirror > *").nth(i);
      const targets = await block.locator("td, th").count() ? await block.locator("td, th").all() : [block];
      for (const target of targets) {
        await target.scrollIntoViewIfNeeded();
        const box = await target.boundingBox();
        const at = [box.x + box.width * 0.9, box.y + box.height / 2];
        if (phone) await rig.page.touchscreen.tap(...at); else await rig.page.mouse.click(...at);
        await rig.wait(80);
        assert.equal(await places(rig), before, `a click in block ${i} moved something`);
      }
    }
    await rig.wait(1100);
    assert.equal(await rig.source(), EVERYTHING, "clicks wrote to the note");
  });
  await rig.page.context().close();
}

async function onPhone() {
  const start = "# T\n\none\n\ntwo\n\nthree\n";
  const rig = await Rig.open(browser, url, { "a.md": start, "b.md": start, "c.md": "- a\n- b\n- c\n", "e.md": `# Taps\n\n${"Words in a line.\n\n".repeat(60)}`, "d.md": "one\n\n| a | b |\n| --- | --- |\n| c | d |\n" }, { phone: true });
  const tool = (label) => rig.page.getByRole("toolbar", { name: "Formatting" }).getByRole("button", { name: label, exact: true });
  const select = async (index, more) => {
    await rig.click(index);
    await tool("Style and block").click();
    await rig.page.getByRole("button", { name: "Select block" }).click();
    for (let i = 0; i < more; i += 1) await tool("Take in the next block").click();
    assert.equal(await rig.page.locator(".block-selected").count(), more + 1);
  };
  await attempt(rig, "phone: typing, Enter and a list", async () => {
    await rig.note("a.md");
    await rig.click(1);
    await rig.type(" příliš\n- x\ny");
    await rig.saved(start.replace("one\n", "one příliš\n\n- x\n- y\n"));
  });
  await attempt(rig, "phone: quick taps on two blocks are two taps, a double tap selects a word", async () => {
    await rig.note("e.md");
    await rig.wait(400);
    const block = (i) => rig.page.locator(".preview .ProseMirror > *").nth(i);
    const seen = () => rig.page.evaluate(() => ({ text: getSelection().toString(), menu: document.querySelectorAll(".app-context-menu").length,
      block: [...document.querySelectorAll(".preview .ProseMirror > *")].findIndex((each) => each.contains(getSelection().anchorNode)) }));
    await block(3).tap();
    await rig.wait(600);
    // The note scrolls between the taps, so the same place of the screen is over the next block.
    const [one, two] = [await block(3).boundingBox(), await block(4).boundingBox()];
    const at = [one.x + 20, one.y + one.height / 2];
    await rig.page.touchscreen.tap(...at);
    await rig.page.evaluate((by) => { document.querySelector(".doc-scroll").scrollTop += by; }, two.y - one.y);
    await rig.page.touchscreen.tap(...at);
    await rig.wait(400);
    assert.deepEqual(await seen(), { text: "", menu: 0, block: 4 });
    await rig.wait(400);
    const word = await block(4).boundingBox();
    for (let i = 0; i < 2; i += 1) await rig.page.touchscreen.tap(word.x + 20, word.y + word.height / 2);
    await rig.wait(400);
    assert.match((await seen()).text, /^\w+$/, "a double tap selects the word");
    await rig.page.keyboard.press("Escape");
  });
  await attempt(rig, "phone: selected blocks move and go", async () => {
    await rig.note("b.md");
    await select(1, 1);
    await tool("Move down").click();
    await rig.saved("# T\n\nthree\n\none\n\ntwo\n");
    await tool("Delete block").click();
    await rig.saved("# T\n\nthree\n");
  });
  await attempt(rig, "phone: a table's tools stand alone at the bottom", async () => {
    await rig.note("d.md");
    const { page } = rig;
    const cell = page.locator(".preview [data-cell='1:0']");
    const was = await cell.boundingBox();
    await cell.tap();
    await page.locator(".table-dock").waitFor();
    const seen = await page.locator(".phone-shell :is(.phone-bar, .phone-foot, .phone-tools)").evaluateAll((bars) =>
      bars.filter((bar) => bar.getClientRects().length && getComputedStyle(bar).visibility !== "hidden").map((bar) => bar.className));
    assert.deepEqual(seen, [], "another bar shows behind the table's tools");
    assert.deepEqual(await cell.boundingBox(), was, "the table moved");
    if (process.env.PROBE_SHOT) await page.screenshot({ path: process.env.PROBE_SHOT });
    await page.keyboard.press("Escape");
    await page.locator(".phone-shell .phone-bar").waitFor();
  });
  await attempt(rig, "phone: selected items indent", async () => {
    await rig.note("c.md");
    await select(1, 1);
    await rig.page.getByRole("button", { name: "Show more tools" }).click().catch(() => {});
    await tool("Indent").click();
    await rig.saved("- a\n  - b\n  - c\n");
  });
  await rig.page.context().close();
}

try {
  if (part !== "looks") await Promise.all(Array.from({ length: PAGES }, (_unused, i) => typing(i)));
  if (!only && part !== "typing") await Promise.all([still(false), still(true), ...(name === "firefox" ? [] : [onPhone()])]);
} finally {
  await browser.close();
  close();
}
if (failed.length) {
  console.error(`${failed.length} failed: ${failed.join("; ")}`);
  process.exit(1);
}
if (part !== "looks") console.log(`Block editor: ${picked.length} typing cases passed.`);
if (!only && part !== "typing") console.log("Block editor: clicks move nothing, no Markdown shows, and the phone's block tools passed.");
