// The Daily view in the web app: New daily asks for its day, a deleted day is
// noticed at once, and the dates the app keeps are written and shown. Then the
// daily note editor and its Timeline, each promise of docs/ui-spec.md "Daily"
// as a check of its own, with forty days and with a thousand.
// DAILY_PART=basics|editor|timeline|phone|many runs one part.
// NODE_PATH=<playwright> node scripts/web_daily_probe.mjs   (needs apps/web/dist)
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Rig, browserType, root, serve } from "./block_editor_rig.mjs";
import { ago, dailyVault, local } from "./daily_days.mjs";

const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results/daily");
await mkdir(evidence, { recursive: true });
const NOTES = {
  ".frostflake/notebook.json": '{"version":1,"kind":"objects"}', "Start.md": "# Start\n",
  "Templates/Daily.md": "---\ntype: Daily\nfrostflake:\n  plural: Daily\n  icon: calendar\n  auto:\n    created: true\n    updated: true\n---\n# {{title}}\n\nMorning of {{date}}.\n",
  "Daily/2026-01-02.md": "---\ntype: Daily\n---\n# 2026-01-02\n\nOld day.\n",
};
const server = await serve(), browser = await browserType().launch();
const only = process.env.DAILY_PART, part = (name) => !only || only === name;
const failures = [];
/** One promise, checked by itself: the others are still looked at when it is broken. */
async function check(name, run) {
  try { await run(); console.log(`ok   ${name}`); }
  catch (error) { failures.push(name); console.log(`FAIL ${name}\n     ${String(error.message).split("\n").slice(0, 6).join("\n     ")}\n     ${String(error.stack).match(/web_daily_probe\.mjs:\d+/)?.[0] ?? ""}`); }
}
try {
  if (part("basics")) await Promise.all([false, true].map(async (phone) => {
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
    for (const line of [/^type: Daily$/m, /^created: .*\d{4}-/m, /^updated: .*\d{4}-/m, /^Morning of 2026-03-04\.$/m]) assert.match(made, line);
    assert.doesNotMatch(made, /frostflake:/, "a day is no template");
    // The view says the day, and the app keeps the rest: folded until they are asked for.
    assert.equal(await page.locator(".obj-row").count(), 0, "nothing stands between the day and its text");
    await page.getByRole("button", { name: "Show details" }).click();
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
      await saved(f, path, (text) => text.includes("Back again"));
      assert.deepEqual(f.errors, []);
      await f.close();
    }
    console.log(`PASS ${shell}`);
    await r.close();
  }));
  await Promise.all([part("editor") && editor(), part("timeline") && timeline(), part("phone") && phoneTimeline(), part("many") && many()]);
} finally { await browser.close(); await server.close(); }
if (failures.length) { console.log(`FAILED ${failures.length}: ${failures.join("; ")}`); process.exit(1); }
console.log("PASS daily");

/** Waits for what a note holds in the vault. (A page function that answers later would pass at once: a promise is true.) */
async function saved(r, path, holds) {
  let text = "";
  for (const end = Date.now() + 6000; Date.now() < end; await r.page.waitForTimeout(50)) {
    text = await r.source(path).catch(() => "");
    if (holds(text)) return;
  }
  assert.fail(`${path} holds ${JSON.stringify(text.slice(-200))}`);
}

/** What the parts share: the view, its days, and where things stand. */
function hands(r) {
  const { page } = r;
  const day = (date) => page.locator(`.daily-day[data-date="${date}"]`);
  return {
    day,
    open: async () => {
      await (r.phone ? page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: /^Daily/ }) : page.locator(".daily-open")).click();
      await page.locator(".daily-view .ProseMirror").first().waitFor();
    },
    strip: (date) => page.locator(`.date-strip-day[data-date="${date}"]`).evaluate((one) => one.click()),
    chosen: () => page.locator('.date-strip-day[aria-pressed="true"]').getAttribute("data-date", { timeout: 1500 }),
    chosenIs: (date) => page.waitForFunction((which) => document.querySelector('.date-strip-day[aria-pressed="true"]')?.dataset.date === which, date, { timeout: 4000 }),
    editorOn: (date) => page.locator(`.daily-editor[data-date="${date}"] .ProseMirror`).waitFor({ timeout: 4000 }),
    view: (name) => page.locator(".daily-switch").getByRole("button", { name }).click(),
    card: () => page.locator('.ctx-card[aria-label="Daily note"]').innerText({ timeout: 2000 }),
    files: () => page.evaluate(async () => (await window.pkmSpike.store.list()).filter((path) => path.startsWith("Daily/")).sort()),
    /** The calendar on the month of a day. */
    calendar: async (date) => {
      await page.locator(".date-strip-month").click({ timeout: 2000 });
      const grid = page.getByRole("dialog", { name: "Go to a day" }).locator(".tdate-grid");
      await grid.waitFor({ timeout: 2000 });
      for (let tries = 0; date && tries < 60 && !await grid.locator(`[data-day="${date}"]:not([data-out])`).count(); tries += 1) {
        const shown = await grid.locator("[data-day]:not([data-out])").first().getAttribute("data-day");
        await page.getByRole("button", { name: date < shown ? "Previous month" : "Next month" }).click();
      }
      return grid;
    },
    /** The first days show once the column stands. */
    settled: () => page.waitForFunction(() => {
      const days = [...document.querySelectorAll(".daily-day")].filter((one) => { const box = one.getBoundingClientRect(); return box.bottom > 0 && box.top < innerHeight; });
      return days.length > 0 && days.every((one) => !one.dataset.path || one.querySelector(".ProseMirror > *"));
    }, null, { timeout: 8000 }),
    scrollBy: (y) => page.evaluate((by) => { document.querySelector(".daily-view").closest(".doc-scroll, .phone-tab").scrollTop += by; }, y),
    /** How far a day's heading stands under what stays above the column. */
    under: (date) => page.evaluate((which) => new Promise((say) => {
      // As it was painted: between two frames a text may have come in that is not put right yet.
      const head = document.querySelector(".daily-head"), one = document.querySelector(`.daily-day[data-date="${which}"]`);
      if (!one) { say(NaN); return; }
      const seen = new IntersectionObserver((all) => {
        const at = (element) => all.find((entry) => entry.target === element).boundingClientRect;
        seen.disconnect();
        say(at(one).top - Math.max(head.parentElement.closest(".doc-scroll, .phone-tab").getBoundingClientRect().top, at(head).bottom));
      });
      seen.observe(head);
      seen.observe(one);
    }), date),
  };
}

async function editor() {
  for (const objects of [true, false]) {
    const kind = objects ? "objects" : "folder", vault = dailyVault({ objects }), r = await Rig.open(browser, server.url, vault), { page } = r, h = hands(r);
    await h.open();
    await h.editorOn(ago(0));
    await page.waitForTimeout(500);
    await check(`${kind}: the day is said once, and its file keeps its title`, async () => {
      const said = await page.locator(".daily-editor").innerText();
      assert.ok(!said.includes(ago(0)), `the bare date is not shown again: ${said.slice(0, 200)}`);
      assert.equal(said.split(await page.locator(".daily-editor h1").first().innerText()).length, 2);
      assert.equal(await page.locator('.daily-editor [data-key="date"]').count(), 0);
      assert.equal(await r.source(`Daily/${ago(0)}.md`), vault[`Daily/${ago(0)}.md`]);
    });
    await check(`${kind}: the toolbar leaves the title whole`, async () => {
      const [title, bar] = await page.evaluate(() => [document.querySelector(".daily-editor h1"), document.querySelector(".daily-editor .format-stack")].map((one) => { const box = one.getBoundingClientRect(); return { top: box.top, bottom: box.bottom }; }));
      assert.ok(bar.top >= title.bottom - 1, `the bar begins at ${bar.top}, the title ends at ${title.bottom}`);
    });
    await check(`${kind}: only what a person gave the day stands over its text`, async () => {
      await h.strip(ago(1));
      await h.editorOn(ago(1));
      await page.waitForFunction(() => { const one = document.querySelector(".daily-editor"); return one && [one.innerText, ...[...one.querySelectorAll("input, textarea")].map((field) => field.value)].join(" ").includes("calm"); }, null, { timeout: 3000 });
      const look = () => page.evaluate(() => { const one = document.querySelector(".daily-editor"); return { keys: ["created", "updated", "date"].filter((key) => one.querySelector(`[data-key="${key}"], input[aria-label="${key}"]`) || [...one.querySelectorAll("dt")].some((name) => name.innerText.trim().toLowerCase() === key)), adds: one.querySelectorAll("[data-add-media]").length,
        gap: one.querySelector(".ProseMirror .unit:not(.day-title-said)").getBoundingClientRect().top - one.querySelector("h1").getBoundingClientRect().bottom }; });
      const closed = await look();
      assert.deepEqual(closed.keys, []);
      assert.equal(closed.adds, 0);
      assert.ok(closed.gap < 130, `the text begins ${closed.gap}px under the title`);
      await page.getByRole("button", { name: "Show details" }).click({ timeout: 2000 });
      await page.waitForTimeout(200);
      const open = await look();
      assert.ok(open.keys.includes("date"), "one click shows them");
      if (objects) { assert.equal(open.keys.length, 3); assert.equal(open.adds, 2); }
      await page.locator(".daily-editor").getByRole("button", { name: "Add property" }).waitFor({ timeout: 2000 });
      await page.screenshot({ path: join(evidence, `daily-details-${kind}.png`) });
      await page.getByRole("button", { name: "Hide details" }).click();
    });
    await check(`${kind}: a title of the day's own is shown`, async () => {
      await h.strip(ago(5));
      await h.editorOn(ago(5));
      assert.ok(await page.getByText("The day the pond froze").first().isVisible());
      const sizes = await page.evaluate(() => [...document.querySelectorAll(".daily-editor h1")].map((one) => parseFloat(getComputedStyle(one).fontSize)));
      assert.ok(sizes[1] < sizes[0], `one title leads the page: ${sizes}`);
    });
    await check(`${kind}: the month opens a calendar with the days that have a note, and looking makes none`, async () => {
      const before = await h.files(), grid = await h.calendar(ago(3));
      const [marked, noted] = [await grid.locator("[data-noted]").evaluateAll((all) => all.map((one) => one.dataset.day)), new Set(before.map((path) => path.slice(6, 16)))];
      const shown = await grid.locator("[data-day]").evaluateAll((all) => all.map((one) => one.dataset.day));
      assert.deepEqual(marked, shown.filter((one) => noted.has(one)));
      await page.screenshot({ path: join(evidence, `daily-calendar-${kind}.png`) });
      await grid.locator(`[data-day="${ago(3)}"]:not([data-out])`).click();
      await h.chosenIs(ago(3));
      await page.getByText("There is no note for this day yet").waitFor({ timeout: 3000 });
      await page.waitForTimeout(300);
      assert.deepEqual(await h.files(), before);
      if (objects) assert.match(await h.card(), /No note yet/, "the card is there for a day without a note, too");
    });
    await check(`${kind}: keys for the day before, the day after and today`, async () => {
      const from = await h.chosen(), at = new Date(`${from}T12:00:00`), next = (by) => { const other = new Date(at); other.setDate(other.getDate() + by); return local(other); };
      await page.keyboard.press("Alt+PageUp");
      await h.chosenIs(next(-1));
      await page.keyboard.press("Alt+PageDown"); await page.keyboard.press("Alt+PageDown");
      await h.chosenIs(next(1));
      await page.keyboard.press("Alt+Home");
      await h.chosenIs(ago(0));
      // From inside the text as well, which stays as it was.
      await h.editorOn(ago(0));
      await page.locator(".daily-editor .ProseMirror p").first().click();
      await page.keyboard.press("Alt+PageUp");
      await h.chosenIs(ago(1));
      assert.equal(await r.source(`Daily/${ago(0)}.md`), vault[`Daily/${ago(0)}.md`]);
    });
    await check(`${kind}: the caret stands in the text also after the properties came above it`, async () => {
      await page.waitForTimeout(700);
      const off = await page.evaluate(() => { const own = document.querySelector(".daily-editor .smooth-caret").getBoundingClientRect(), line = getSelection().anchorNode.getBoundingClientRect?.() ?? getSelection().getRangeAt(0).getBoundingClientRect(); return Math.abs(own.top - line.top); });
      assert.ok(off < 8, `the caret is ${off}px from its line`);
      // A picture over the text that comes late moves the line, and the caret with it.
      const moved = await page.evaluate(async () => {
        const caret = document.querySelector(".daily-editor .smooth-caret"), before = caret.getBoundingClientRect().top, late = document.createElement("div");
        late.style.height = "90px";
        caret.offsetParent.prepend(late);
        await new Promise((done) => setTimeout(done, 400));
        const by = caret.getBoundingClientRect().top - before;
        late.remove();
        return by;
      });
      assert.ok(Math.abs(moved - 90) < 2, `the line went 90px down, the caret ${moved}px`);
    });
    if (objects) await check("the keys are listed with the other shortcuts", async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).first().click();
      await page.locator(".settings").getByText("Keyboard", { exact: false }).first().click();
      const list = await page.locator(".settings").innerText();
      for (const word of ["Previous day", "Next day", "Page Up", "Page Down", "Home"]) assert.ok(list.includes(word), `${word} is listed`);
    });
    assert.deepEqual(r.errors, []);
    await r.close();
  }
}

async function timeline() {
  await check("the first letters after the first click count, under a table as well", async () => {
    const fresh = await Rig.open(browser, server.url, dailyVault({ objects: true, days: 10 }), { settings: { dailyOutliner: true } }), path = `Daily/${ago(4)}.md`, f = hands(fresh);
    await f.open();
    await f.settled();
    await fresh.page.waitForTimeout(1200);
    await f.day(ago(4)).locator(".ProseMirror > *").last().click();
    await fresh.page.keyboard.type("At once");
    try { await saved(fresh, path, (text) => text.endsWith("At once\n")); }
    finally { await fresh.close(); }
  });
  const vault = dailyVault({ objects: true }), r = await Rig.open(browser, server.url, vault), { page } = r, h = hands(r);
  await h.open();
  await check("the switch stays on the day", async () => {
    await h.strip(ago(8));
    await h.editorOn(ago(8));
    await h.view("Timeline");
    await h.settled();
    await h.chosenIs(ago(8));
    const off = await h.under(ago(8));
    assert.ok(Math.abs(off) < 3, `the day is at the top, off by ${off}`);
    await h.view("Editor");
    await h.editorOn(ago(8));
  });
  if (!await page.locator(".daily-outliner").count()) { await h.view("Timeline"); await h.settled(); }
  await check("Today goes back to today", async () => {
    await page.locator(".daily-top").getByRole("button", { name: "Today", exact: true }).click({ timeout: 2000 });
    await h.chosenIs(ago(0));
    await page.waitForTimeout(500);
    await h.settled();
  });
  await check("a day is its date, once, and its text", async () => {
    const said = await page.locator(".daily-day").evaluateAll((all) => all.slice(0, 5).map((one) => ({ date: one.dataset.date, text: one.innerText, rows: one.querySelectorAll(".obj-row, .u-props, .phone-chip").length, adds: one.querySelectorAll("[data-add-media], [data-add-property]").length })));
    for (const one of said) { assert.ok(!one.text.includes(one.date), `${one.date} is not said twice`); assert.equal(one.rows, 0); assert.equal(one.adds, 0); }
  });
  await check("the last line has the same room under it every day, and an empty day is one line", async () => {
    const rooms = await page.locator(".daily-day").evaluateAll((all) => all.slice(0, 5).map((one) => {
      const lines = [...one.querySelectorAll(".ProseMirror > .unit:not(.day-title-said)")].filter((unit) => unit.innerText.trim());
      // The newest day of a month has the month's name above it, whichever of these five that is today.
      const month = one.querySelector(".daily-month"), above = month ? one.querySelector(".day-head").getBoundingClientRect().top - one.getBoundingClientRect().top : 0;
      return { room: lines.length ? Math.round(one.getBoundingClientRect().bottom - lines.at(-1).getBoundingClientRect().bottom) : null, height: one.getBoundingClientRect().height - above };
    }));
    const written = rooms.filter(({ room }) => room !== null).map(({ room }) => room);
    assert.ok(Math.max(...written) - Math.min(...written) <= 3 && Math.max(...written) <= 56, `the rooms are ${written}`);
    assert.ok(rooms[2].height < 100, `the empty day is ${rooms[2].height}px high`);
  });
  await check("the empty line is written into, and only it is saved", async () => {
    const path = `Daily/${ago(2)}.md`;
    await h.day(ago(2)).locator(".ProseMirror > *").last().click();
    await page.keyboard.type("A line at last");
    await saved(r, path, (text) => text.includes("A line at last"));
    assert.ok((await r.source(path)).includes(`# ${ago(2)}\n`), "the title is still in the file");
    assert.equal(await r.source(`Daily/${ago(1)}.md`), vault[`Daily/${ago(1)}.md`]);
    await page.keyboard.press("Control+z");
    await saved(r, path, (text) => !text.includes("A line at last"));
    assert.equal(await page.locator(".format-bar").count(), 1, "one toolbar");
  });
  await check("a set cover shows, and one click opens a day's details", async () => {
    await h.strip(ago(6));
    await h.chosenIs(ago(6));
    const cover = h.day(ago(6)).locator(".note-cover img").last();
    await cover.waitFor({ timeout: 4000 });
    await page.waitForFunction((date) => { const frame = document.querySelector(`.daily-day[data-date="${date}"] .note-cover`), face = frame?.querySelector(".note-cover-face"); return face?.complete && face.clientHeight >= frame.clientHeight - 1; }, ago(6), { timeout: 4000 });
    await h.day(ago(6)).hover();
    await h.day(ago(6)).getByRole("button", { name: "Show details" }).click({ timeout: 2000 });
    await h.day(ago(6)).locator('.obj-row[data-key="created"]').waitFor({ timeout: 2000 });
    await page.screenshot({ path: join(evidence, "daily-timeline-details.png") });
  });
  await check("the strip and the card follow the scrolling", async () => {
    await h.scrollBy(1500);
    await page.waitForTimeout(700);
    const seen = await page.evaluate(() => { const edge = document.querySelector(".daily-head").getBoundingClientRect().bottom; return [...document.querySelectorAll(".daily-day")].find((one) => one.getBoundingClientRect().bottom > edge + 40).dataset.date; });
    const chosen = await h.chosen();
    assert.ok(Math.abs(new Date(seen) - new Date(chosen)) <= 2 * 86_400_000 && chosen < ago(6), `the strip is on ${chosen}, the column on ${seen}`);
    assert.ok((await h.card()).includes(`Daily/${chosen}.md`), "the card is about the day in view");
  });
  await check("the months are apart", async () => {
    const months = await page.locator(".daily-day").evaluateAll((all) => all.map((one) => ({ month: one.dataset.date.slice(0, 7), named: one.querySelector(".daily-month")?.innerText ?? null })));
    months.forEach((one, index) => assert.equal(!!one.named, index > 0 && months[index - 1].month !== one.month));
    assert.ok(months.some((one) => /\d{4}/.test(one.named ?? "")));
  });
  await check("a day without a note is a line that makes it only when it is clicked", async () => {
    const before = await h.files(), grid = await h.calendar(ago(11));
    await grid.locator(`[data-day="${ago(11)}"]:not([data-out])`).click();
    await h.chosenIs(ago(11));
    await page.waitForTimeout(500);
    assert.deepEqual(await h.files(), before);
    await h.day(ago(11)).getByRole("button", { name: /Write about this day/ }).click({ timeout: 2000 });
    await h.day(ago(11)).locator(".ProseMirror-focused").waitFor({ timeout: 4000 });
    await page.keyboard.type("Written later");
    await saved(r, `Daily/${ago(11)}.md`, (text) => text.includes("Written later"));
  });
  await check("Add task works here", async () => {
    await page.locator(".daily-new-task").click({ timeout: 2000 });
    await page.locator("dialog[open]").first().waitFor({ timeout: 2000 });
    await page.keyboard.press("Escape");
  });
  await check("a change from outside is taken in", async () => {
    await page.keyboard.press("Alt+Home");
    await h.chosenIs(ago(0));
    await h.settled();
    await page.locator(".daily-new-task").click({ timeout: 2000 });
    await page.keyboard.type("Oil the hinge");
    await page.keyboard.press("Enter");
    await page.locator("dialog[open]").waitFor({ state: "detached", timeout: 4000 }).catch(() => {});
    const where = await page.evaluate(async () => { for (const path of await window.pkmSpike.store.list()) if (/\.md$/.test(path) && new TextDecoder().decode((await window.pkmSpike.store.read(path)).bytes).includes("Oil the hinge")) return path; });
    assert.ok(where, "the task was written");
    if (where === `Daily/${ago(0)}.md`) await h.day(ago(0)).getByText("Oil the hinge").waitFor({ timeout: 4000 });
  });
  await check("a click on the date opens that day in the editor", async () => {
    await h.strip(ago(4));
    await h.chosenIs(ago(4));
    await page.waitForTimeout(500);
    await h.day(ago(4)).locator(".day-date button").click({ timeout: 2000 });
    await h.editorOn(ago(4));
  });
  assert.deepEqual(r.errors, []);
  await r.close();
}

async function phoneTimeline() {
  const r = await Rig.open(browser, server.url, dailyVault({}), { phone: true }), { page } = r, h = hands(r);
  await h.open();
  await check("phone: the day is said once and the title is whole", async () => {
    await h.strip(ago(4));
    await h.editorOn(ago(4));
    assert.ok(!(await page.locator(".daily-editor").innerText()).includes(ago(4)));
    assert.equal(await page.locator(".daily-editor .phone-chip").count(), 0);
  });
  await h.view("Timeline");
  await h.settled();
  await check("phone: the header stays, small, and nothing is wider than the screen", async () => {
    await h.scrollBy(900);
    await page.waitForTimeout(600);
    const head = await page.locator(".daily-head").boundingBox({ timeout: 1500 });
    assert.ok(head.y <= 1 && head.height <= 116, `the header is at ${head.y}, ${head.height}px high`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal(await page.locator(".daily-day .phone-chip").count(), 0);
  });
  await check("phone: opening it raises no keyboard, and writing gives the text the whole screen", async () => {
    assert.equal(await page.locator(".phone-tools").count(), 0);
    const date = await h.chosen();
    await h.day(date).locator(".ProseMirror p").last().tap();
    await page.locator(".phone-tools").waitFor({ timeout: 3000 });
    assert.equal(await page.locator(".daily-head").evaluate((one) => getComputedStyle(one).position), "static");
    await page.screenshot({ path: join(evidence, "daily-phone-writing.png") });
    await page.getByRole("button", { name: "Hide keyboard" }).click();
  });
  await check("phone: the calendar is a sheet with room for a thumb", async () => {
    const grid = await h.calendar(ago(20));
    const box = await grid.locator("[data-day]").first().boundingBox();
    assert.ok(box.height >= 40, `${box.height}px`);
    await page.screenshot({ path: join(evidence, "daily-phone-calendar.png") });
    await grid.locator(`[data-day="${ago(20)}"]:not([data-out])`).tap();
    await h.chosenIs(ago(20));
  });
  assert.deepEqual(r.errors, []);
  await r.close();
}

/** A thousand days, wherever one scrolls. */
async function many() {
  const vault = dailyVault({ objects: true, days: 1000 }), r = await Rig.open(browser, server.url, vault, { settings: { dailyOutliner: true } }), { page } = r, h = hands(r);
  await h.open();
  await h.settled();
  const far = Object.keys(vault).filter((path) => path.startsWith("Daily/")).map((path) => path.slice(6, 16)).sort()[300];
  await check("1000 days: the calendar goes to one of long ago", async () => {
    const grid = await h.calendar(far);
    assert.ok(await grid.locator(`[data-day="${far}"][data-noted]`).count(), "days older than the first hundred are marked");
    await grid.locator(`[data-day="${far}"]:not([data-out])`).click();
    await h.chosenIs(far);
    await page.waitForTimeout(600);
    await h.settled();
    await page.waitForTimeout(400);
    const off = await h.under(far);
    assert.ok(Math.abs(off) < 3, `it is ${off}px from the top`);
  });
  await check("1000 days: scrolling back up, nothing jumps while texts come in above", async () => {
    const jumps = await page.evaluate(async () => {
      const area = document.querySelector(".daily-view").closest(".doc-scroll"), found = [];
      // Where a thing stands in the frame that is painted, not in a layout on its way there.
      const painted = (one) => new Promise((done) => { const watch = new IntersectionObserver(([entry]) => { watch.disconnect(); done(entry.boundingClientRect.top); }); watch.observe(one); });
      // What a jump comes from: the days whose height is another one, and where they stand.
      const tall = () => [...document.querySelectorAll(".daily-day")].map((one) => `${one.dataset.date} ${Math.round(one.getBoundingClientRect().height)}px`);
      for (let step = 0; step < 120; step += 1) {
        const edge = document.querySelector(".daily-head").getBoundingClientRect().bottom;
        // The first thing that begins in sight, a day or a block of one. What comes in above the edge must not
        // move it; a picture or a card in sight that gets its height only now, as on a slow computer, does.
        const parts = () => [...document.querySelectorAll(".daily-day .ProseMirror > *:not(.day-title-said)")];
        const piece = [...document.querySelectorAll(".daily-day, .daily-day .ProseMirror > *:not(.day-title-said)")].find((one) => one.getBoundingClientRect().top >= edge);
        for (let last = NaN, now = await painted(piece); now !== last;) { last = now; now = await painted(piece); }
        const seen = new Map(parts().map((one) => [one, one.getBoundingClientRect()]).filter(([one, { bottom }]) => bottom + 60 > edge && one !== piece && !piece.contains(one) && one.compareDocumentPosition(piece) & Node.DOCUMENT_POSITION_FOLLOWING));
        const grown = () => [...seen].reduce((sum, [one, { height }]) => sum + (one.isConnected ? one.getBoundingClientRect().height - height : 0), 0);
        const before = await painted(piece), was = tall();
        area.scrollTop -= 60;
        for (let i = 0; i < 2; i += 1) { const off = await painted(piece) - before - 60; if (Math.abs(off) > 2 && Math.abs(off - grown()) > 2) found.push(`step ${step}.${i}: ${piece.closest(".daily-day").dataset.date} ${Math.round(off)}; other heights: ${tall().filter((now, at) => now !== was[at]).join(", ") || "none"}`); }
      }
      return found;
    });
    assert.deepEqual(jumps, []);
  });
  await check("1000 days: a picture seen before has its room as soon as the day's text is there", async () => {
    const seen = await page.evaluate(async () => {
      const area = document.querySelector(".daily-view").closest(".doc-scroll"), heights = new Map();
      const watch = new ResizeObserver((entries) => { for (const { target } of entries) {
        if (!target.querySelector(".ProseMirror [data-picture-name='pond.png'], .ProseMirror .att-pending") || target.querySelector(".day-body").style.minHeight) continue;
        heights.set(target.dataset.date, [...heights.get(target.dataset.date) ?? [], Math.round(target.getBoundingClientRect().height)]);
      } });
      for (const day of document.querySelectorAll(".daily-day")) watch.observe(day);
      const from = area.scrollTop;
      for (let step = 0; step < 150; step += 1) { area.scrollTop += 60; await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); }
      watch.disconnect();
      area.scrollTop = from;
      return [...heights];
    });
    assert.ok(seen.length > 2, `${seen.length} days with the picture`);
    assert.deepEqual(seen.filter(([, all]) => Math.max(...all) - Math.min(...all) > 2).map(([day, all]) => `${day} ${all.join(" ")}`), []);
  });
  await check("1000 days: caret, text and Undo outlast a journey", async () => {
    await page.waitForTimeout(500);
    await h.settled();
    const date = await h.chosen(), one = h.day(date), path = `Daily/${date}.md`;
    // The app says itself when the note was last changed.
    const kept = async () => (await r.source(path)).replace(/^updated: .*$/m, ""), before = await kept();
    await one.locator(".ProseMirror > *").last().click();
    await page.keyboard.type("Never lost");
    // At once, before it is saved.
    for (const by of [3000, 6000, 9000, 9000, 9000, -36000 + 9000, -9000]) { await h.scrollBy(by); await page.waitForTimeout(120); }
    await page.waitForTimeout(500);
    assert.ok((await one.innerText()).includes("Never lost"), `the text is still on the page: ${await one.innerText()}`);
    await page.keyboard.type(", not even now");
    await saved(r, path, (text) => text.includes("Never lost, not even now"));
    for (let tries = 0; tries < 4 && await kept() !== before; tries += 1) { await page.keyboard.press("Control+z"); await page.waitForTimeout(400); }
    assert.equal(await kept(), before);
  });
  await check("1000 days: it scrolls smoothly and holds few editors", async () => {
    await page.evaluate(() => document.activeElement?.blur());
    const { slow, editors } = await page.evaluate(async () => {
      const area = document.querySelector(".daily-view").closest(".doc-scroll"), times = [];
      let last = performance.now();
      for (let step = 0; step < 150; step += 1) { area.scrollTop += 45; await new Promise(requestAnimationFrame); const now = performance.now(); times.push(now - last); last = now; }
      times.sort((a, b) => a - b);
      return { slow: times[Math.floor(times.length * .9)], editors: document.querySelectorAll(".daily-day .ProseMirror").length };
    });
    console.log(`     nine frames of ten within ${Math.round(slow)} ms, ${editors} editors`);
    assert.ok(slow < 70, `${slow} ms`);
    assert.ok(editors < 60, `${editors} editors`);
  });
  await check("no movement for who asked for none", async () => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.keyboard.press("Alt+Home");
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.ok(await page.evaluate(() => document.querySelector(".daily-view").closest(".doc-scroll").scrollTop) < 5);
  });
  assert.deepEqual(r.errors, []);
  await r.close();
}
