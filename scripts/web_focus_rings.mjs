#!/usr/bin/env node
// Walks the app with Tab, light and dark, and says where the keyboard's place
// cannot be seen: no ring, a ring of another look, or one that is cut. After a
// click there is no ring. FROSTFLAKE_TEST_DIST names the built web app.
import { mkdir } from "node:fs/promises";
import { browserType, Rig, serve } from "./block_editor_rig.mjs";

const shots = process.env.SHOTS;
if (shots) await mkdir(shots, { recursive: true });
const { url, close } = await serve();
const browser = await browserType("chromium").launch();
const problems = new Set();
const files = {
  "Garden.md": "---\nstatus: open\ndue: 2026-12-24\nrating: 4\ndone: false\naliases: [one]\ntags: [plants]\nlink: \"[[Pond]]\"\n---\n# Garden\n\nA [[Pond]] and a list.\n\n- [ ] Water the beans #task\n\n| a | b |\n| - | - |\n| 1 | 2 |\n",
  "Pond.md": "# Pond\n\nSee [[Garden]].\n", "Folder/Deep.md": "# Deep\n",
  "Beds.base": "views:\n  - type: table\n    name: Table\n    order: [file.name, due, status, rating, tags]\n",
};
// What the focused element shows; null is fine.
const look = () => {
  const at = document.activeElement;
  if (!at || at === document.body) return { end: true };
  const name = `${at.tagName.toLowerCase()}.${String(at.getAttribute("class") ?? "").split(" ")[0]} "${(at.getAttribute("aria-label") ?? at.textContent ?? "").trim().slice(0, 40)}"`;
  const color = (value, on) => { const probe = document.createElement("i"); probe.style.color = value; on.append(probe); const read = getComputedStyle(probe).color; probe.remove(); return read; };
  const box = at.getBoundingClientRect();
  if (at.closest("td, th, [role=gridcell], .ProseMirror[contenteditable=true], svg, .canvas-frame")) return { name };
  if (!box.width || !box.height) return { name, wrong: "focus on something that cannot be seen" };
  if (!at.matches("button, a, input, select, textarea, summary, [role=separator]") && !at.innerText?.trim()) return { name, wrong: "a stop on something empty" };
  const around = [at, at.parentElement, at.parentElement?.parentElement].filter(Boolean);
  if (at.matches("textarea, select, input:not([type=checkbox], [type=radio], [type=range], [type=color], [type=file])")) {
    const marked = [...around, at.closest("dialog.bv-pop")].filter(Boolean).some((each) => { const style = getComputedStyle(each); return ["Top", "Bottom"].some((side) => parseFloat(style[`border${side}Width`]) > 0 && [color("var(--color-focus)", document.body), color("var(--color-accent-ink)", document.body), color("var(--hearth-ember)", at.parentElement)].includes(style[`border${side}Color`])); });
    const lines = [at, at.parentElement, at.parentElement?.parentElement, at.parentElement?.parentElement?.parentElement, at.closest("dialog.bv-pop")].filter((each, place, all) => all.indexOf(each) === place).filter((each) => {
      if (!each) return false;
      const style = getComputedStyle(each), focus = color("var(--color-focus)", document.body);
      return (parseFloat(style.borderTopWidth) > 0 && style.borderTopColor === focus) || (style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0) || style.boxShadow.includes(focus);
    });
    if (lines.length > 1) return { name, wrong: "a double frame" };
    return { name, wrong: getComputedStyle(at).outlineStyle !== "none" ? "a ring round a field" : marked ? undefined : "a field without a marked border" };
  }
  if (at.matches("[role^=menuitem], [role=option]")) return { name, wrong: getComputedStyle(at).backgroundColor === "rgba(0, 0, 0, 0)" ? "a menu row that does not light up" : undefined };
  const after = getComputedStyle(at, "::after");
  const ring = around.map((each) => [each, getComputedStyle(each)]).find(([, style]) => style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0);
  if (!ring) return { name, wrong: after.outlineStyle !== "none" || /grip/.test(at.className) ? undefined : "no ring" };
  const [element, style] = ring;
  if (style.outlineWidth !== "2px" || style.outlineColor !== color("var(--color-ring)", element.parentElement)) return { name, wrong: `another ring: ${style.outline}` };
  // Cut by a box that clips, and not drawn inside?
  const reach = 2 + parseFloat(style.outlineOffset), mine = element.getBoundingClientRect();
  if (reach > 0) for (let up = element.parentElement; up && up !== document.body; up = up.parentElement) {
    if (getComputedStyle(up).overflowX === "visible" && getComputedStyle(up).overflowY === "visible") continue;
    const clip = up.getBoundingClientRect();
    if (mine.left - reach < clip.left - 1 || mine.right + reach > clip.right + 1 || mine.top - reach < clip.top - 1 || mine.bottom + reach > clip.bottom + 1) return { name, wrong: "a cut ring" };
    if (getComputedStyle(up).position === "fixed") break;
  }
  return { name };
};
const settle = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
async function walk(page, where, steps) {
  const seen = new Set();
  for (let step = 0; step < steps; step += 1) {
    await page.keyboard.press("Tab");
    await settle(page);
    const { name, wrong } = await page.evaluate(look);
    if (name) seen.add(name);
    // Tab belongs to the note's text: the walk goes on in the panel beside it.
    await page.evaluate(() => { if (document.activeElement?.closest(".ProseMirror")) document.querySelector(".ctx button, .ctx [tabindex]")?.focus(); });
    if (!wrong) continue;
    if (shots && !problems.has(`${where}: ${name}: ${wrong}`)) await page.screenshot({ path: `${shots}/${problems.size}.png` });
    problems.add(`${where}: ${name}: ${wrong}`);
  }
  if (seen.size < 4) problems.add(`${where}: Tab reached only ${seen.size} controls`);
  console.log(`${where}: ${seen.size} controls`);
}
/** Each field on the screen, focused in turn. */
async function fields(page, where) {
  const all = page.locator("input:visible, select:visible, textarea:visible");
  const count = await all.count();
  for (let at = 0; at < count; at += 1) {
    await all.nth(at).focus();
    await settle(page);
    const { name, wrong } = await page.evaluate(look);
    if (wrong) problems.add(`${where}: ${name}: ${wrong}`);
  }
  console.log(`${where}: ${count} fields`);
}
try {
  await Promise.all(["light", "dark"].map(async (theme) => {
    const rig = await Rig.open(browser, url, files, { theme });
    const { page } = rig;
    await rig.note("Garden.md");
    await page.locator(".props-fold > summary").click();
    await fields(page, `${theme} properties`);
    await page.evaluate(() => document.activeElement?.blur());
    await walk(page, `${theme} note`, 90);
    // A menu opened with the mouse lights its rows up once the arrows are used.
    await page.locator('[data-explorer-note="Garden.md"]').click({ button: "right" });
    for (const row of ["first", "second"]) {
      await page.keyboard.press("ArrowDown");
      await settle(page);
      const { name, wrong } = await page.evaluate(look);
      if (wrong || !await page.evaluate(() => document.activeElement.matches("[role=menuitem]"))) problems.add(`${theme} menu, ${row} arrow: ${name}: ${wrong ?? "not a row"}`);
    }
    await page.keyboard.press("Escape");
    const settings = page.getByRole("button", { name: "Settings", exact: true }).first();
    await settings.click();
    const after = await page.evaluate(() => { const style = getComputedStyle(document.activeElement); return document.activeElement.matches("input, textarea, select") ? "none" : style.outlineStyle; });
    if (after !== "none") problems.add(`${theme}: a ring after a click`);
    await walk(page, `${theme} settings`, 60);
    await page.getByRole("button", { name: "Close settings" }).click();
    // The small windows that edit a cell of a base.
    await page.locator('[data-open-path="Beds.base"]').first().click();
    const row = page.locator("tr", { hasText: "Garden" }).locator("td[data-edit]:visible");
    await row.first().waitFor();
    for (let cell = 0; cell < await row.count(); cell += 1) {
      await row.nth(cell).click();
      await page.waitForTimeout(150);
      if (await page.locator("dialog.bv-pop input").count()) await fields(page, `${theme} cell ${cell + 1}`);
      await page.keyboard.press("Escape");
    }
    for (const place of ["Inbox", "Tasks", "Flake"]) {
      const button = page.getByRole("button", { name: new RegExp(`^${place}`) }).first();
      await button.click();
      await page.waitForTimeout(400);
      await walk(page, `${theme} ${place}`, 45);
    }
    await page.context().close();
  }));
  // The + of the open type stands in its row, clear of the count.
  const types = { ".frostflake/notebook.json": '{"version":1,"kind":"objects"}', "Books/Dune.md": "---\ntype: Book\n---\n# Dune\n",
    "Templates/Book.md": "---\ntype: Book\nfrostflake:\n  plural: Books\n---\n" };
  const { page } = await Rig.open(browser, url, types);
  await page.locator(".object-item button", { hasText: "Books" }).click();
  await page.getByRole("button", { name: "Create the Book list" }).click();
  // Missing once in CI (December 25) and not again in 248 tries: it says what the page held.
  await page.locator(".object-add").waitFor().catch(async (error) => {
    const held = await page.evaluate(async () => ({
      files: await window.pkmSpike.store.list(), panel: document.querySelector("[data-objects-panel]")?.innerText,
      rows: [...document.querySelectorAll(".object-item button")].map((each) => `${each.innerText} ${each.getAttribute("aria-current")}`),
      base: document.querySelector(".base-view")?.innerText.slice(0, 200), dialogs: [...document.querySelectorAll("dialog[open]")].map((each) => each.innerText.slice(0, 200)),
      says: [...document.querySelectorAll("[role=status], [role=alert]")].map((each) => each.innerText).filter(Boolean),
      focus: document.activeElement?.outerHTML.slice(0, 200),
    }));
    throw new Error(`the + of the open type is missing: ${JSON.stringify(held)}`, { cause: error });
  });
  const placed = await page.evaluate(() => {
    const box = (name) => document.querySelector(`.object-item:has(.object-add) ${name}`).getBoundingClientRect();
    const row = document.querySelector(".object-item:has(.object-add)").getBoundingClientRect(), add = box(".object-add"), count = box(".count");
    return add.top >= row.top && add.bottom <= row.bottom && add.right <= row.right && add.left >= count.right;
  });
  if (!placed) problems.add("the + of a type leaves its row or covers the count");
  // A tag's own background stays in its row, also when a long name takes two lines.
  const tagged = await Rig.open(browser, url, { "Tags.md": "#averyveryveryveryveryveryveryverylongtagname #garden #spring\n" });
  await tagged.page.locator(".explorer-head .seg button", { hasText: "Tags" }).click();
  await tagged.page.locator(".tag-link", { hasText: "#garden" }).waitFor();
  if (await tagged.page.evaluate(() => [...document.querySelectorAll(".tag-row:has(.tag-link)")].some((row) => {
    const outer = row.getBoundingClientRect(), link = row.querySelector(".tag-link"), inner = link.getBoundingClientRect();
    return outer.height > 0 && (inner.top < outer.top - 1 || inner.bottom > outer.bottom + 1 || link.scrollHeight > link.clientHeight + 1);
  }))) problems.add("a tag leaves its row");
} finally { await browser.close(); close(); }
for (const problem of problems) console.error(`FAIL ${problem}`);
if (problems.size) process.exit(1);
console.log("Focus rings: every control shows the keyboard's place.");
