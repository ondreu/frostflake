#!/usr/bin/env node
// Objects and their pages as a person meets them, on a desktop and a phone:
// the order at the top of a note, tags under the title, one title, "Add
// property" with a cover and a picture, empty types that stay in place, an
// upload for a new File, a task with an unknown status, Cards that look like
// Gallery, and a gallery that stays where it was scrolled to.
//
//   node scripts/web_object_pages_probe.mjs [--only=desktop|phone] [--theme=light|dark] [--dist=DIR] [--screenshots=DIR]
// Run through scripts/run_heavy.sh --exclusive --wait.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exampleNotebook } from "./example_notes.mjs";
import { toDock } from "./web_phone.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const flag = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const dist = resolve(flag("dist") ?? join(root, "apps/web/dist"));
const shots = flag("screenshots");
const theme = flag("theme") ?? "light";
if (shots) await mkdir(shots, { recursive: true });
if (!(await stat(join(dist, "index.html")).catch(() => null))?.isFile()) throw new Error(`no built bundle at ${dist}; run npm --prefix apps/web run build first`);
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const DAY = "2026-12-09";
const MEETING = `Meetings/${DAY} Garden plan.md`;
const TASK = "Tasks/Order seeds.md";
const WORD = "waiting for parts";
const LONG = "A few lines about it, so that the card has something to show.\n\n- first\n- second\n";
const covers = ["\"#7fa8d9\"", "\"#e3b565\"", "frostflake:meadow", "frostflake:dusk", null];
const files = {
  [MEETING]: `---\ntype: Meeting\nheld_on: ${DAY}\nattendees: []\nlocation: Greenhouse\ntags: [garden, spring]\n---\n# Garden plan\n\n## Agenda\n\nWhat to sow first.\n`,
  "Notes/Plain page.md": "---\ntype: Note\n---\nNo heading here, only words.\n",
  "Notes/Section first.md": "---\ntype: Note\ntags: [garden]\n---\n## A section\n\nWords under it.\n",
  [TASK]: `---\ntype: Task\nstatus: ${WORD}\n---\n# Order seeds\n`,
  "Pictures/bed.svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"320\" height=\"200\"><rect width=\"320\" height=\"200\" fill=\"#a9c274\"/><circle cx=\"160\" cy=\"100\" r=\"60\" fill=\"#e08f7d\"/></svg>",
  ...Object.fromEntries(Array.from({ length: 60 }, (_, at) => [`Books/Book ${String(at + 1).padStart(2, "0")}.md`,
    `---\ntype: Book\nauthor:\nstatus: To read\n${covers[at % 5] ? `cover: ${covers[at % 5]}\n` : ""}---\n# Book ${String(at + 1).padStart(2, "0")}\n\n${at % 5 === 4 && at % 2 ? "![[bed.svg]]\n\n" : ""}${LONG}`])),
};
const GALLERY = "\n  - type: cards\n    name: Pages\n    order:\n      - file.name\n      - status\n  - type: gallery\n    name: Shelf\n    order:\n      - file.name\n      - status\n";

const failed = [];
async function check(label, work, again) {
  try { await work(); console.log(`ok   ${label}`); }
  catch (error) { failed.push(label); console.log(`FAIL ${label}\n     ${String(error?.message ?? error).split("\n").slice(0, 14).join("\n     ")}`); await again(); }
}

async function run(browser, phone) {
  const name = phone ? "phone" : "desktop";
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: phone, isMobile: phone, deviceScaleFactor: shots ? 2 : 1, colorScheme: theme });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(`${origin}/?store=indexeddb`);
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
  await page.evaluate(async ({ plan, files, views }) => {
    const { store } = window.pkmSpike, write = (path, text) => store.put(path, new TextEncoder().encode(text));
    for (const file of plan) await write(file.path, file.path.endsWith("Books.base") ? file.source.trimEnd() + views : file.source);
    for (const [path, text] of Object.entries(files)) await write(path, text);
  }, { plan: await exampleNotebook(page, DAY), files, views: GALLERY });
  const ready = async () => { await page.reload(); await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 }); };
  await ready();
  const text = (path) => page.evaluate(async (file) => new TextDecoder().decode((await window.pkmSpike.store.read(file)).bytes ?? await window.pkmSpike.store.read(file)), path);
  const until = async (what, test) => { for (const end = Date.now() + 8_000; ;) { const value = await test(); if (value) return value; if (Date.now() > end) throw new Error(`timed out: ${what}`); await page.waitForTimeout(50); } };
  const shot = (what) => shots && page.screenshot({ path: join(shots, `${name}-${theme}-${what}.png`) });
  const nav = page.getByRole("navigation", { name: "Objects" });
  const objects = async () => {
    if (phone) {
      await toDock(page);
      await page.locator("nav.phone-dock").getByRole("button", { name: "Objects" }).click();
    }
    await nav.locator('[data-object-row="type:Task"] .count').waitFor();
  };
  const row = async (id) => {
    await objects();
    const target = nav.locator(`[data-object-row="${id}"]`);
    if (!await target.isVisible()) await nav.locator('details[data-fold="empty"] > summary').click();
    await target.click();
  };
  const open = async (path) => {
    const type = { Meetings: "Meeting", Notes: "Note", Tasks: "Task", Books: "Book" }[path.split("/")[0]];
    await row(`type:${type}`);
    await page.locator(`[data-note-path="${path}"]`).first().click();
    await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
    await page.locator(".preview .k-frontmatter, .phone-doc .k-frontmatter").first().waitFor({ state: "attached" });
  };
  /** One thing to look at; after a failure the next starts from a page of its own. */
  const step = (label, work) => check(`${name}: ${label}`, work, ready);
  const top = (selector) => page.locator(selector).first().evaluate((element) => { const { top, bottom } = element.getBoundingClientRect(); return { top, bottom }; });
  const view = (label) => page.getByRole("tab", { name: label }).click();

  await step(`a meeting shows its title once, though its file has the day in its name`, async () => {
    await open(MEETING);
    assert.equal(await page.locator(".doc-inner").getByText("Garden plan", { exact: false }).filter({ visible: true }).count(), 1);
    assert.equal(await page.locator(".note-file-name").count(), 0);
  });
  await step(`type, title, tags, properties, text follow each other, with nothing between title and tags`, async () => {
    const [type, title, tags, properties, body] = [await top(".note-header"), await top(".preview .ProseMirror h1"), await top(".note-tags"), await top("[data-object-properties]"), await top(".preview .ProseMirror h2")];
    assert.ok(type.top < title.top && title.bottom <= tags.top + 1 && tags.bottom <= properties.top + 1 && properties.bottom <= body.top + 1, JSON.stringify({ type, title, tags, properties, body }));
    assert.ok(tags.top - title.bottom < 24, `${tags.top - title.bottom}px between the title and the tags`);
    if (!phone) assert.ok((await top(".format-stack")).top < type.bottom, "the toolbar is above them all");
    await shot("1-meeting");
  });
  await step(`tags are added and removed under the title`, async () => {
    const before = await text(MEETING);
    await page.locator("[data-add-tag]").click();
    await page.getByLabel("Add a tag").fill("seed swap");
    await page.keyboard.press("Enter");
    await until("the tag is saved", async () => /^tags: \[garden, spring, seed-swap\]$/m.test(await text(MEETING)));
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Remove the tag garden" }).click();
    await page.getByRole("button", { name: "Remove the tag seed-swap" }).click();
    await until("two are gone", async () => /^tags: \[spring\]$/m.test(await text(MEETING)));
    assert.equal((await text(MEETING)).replace("tags: [spring]", "tags: [garden, spring]").replace(/^updated:.*\n/m, ""), before, "nothing else changed");
  });
  await step(`a note without a title in its text has the same order`, async () => {
    await open("Notes/Section first.md");
    const [title, tags, properties, body] = [await top(".note-header h1"), await top(".note-tags"), await top("[data-object-properties]"), await top(".preview .ProseMirror h2")];
    assert.ok(title.bottom <= tags.top + 1 && tags.bottom <= properties.top + 1 && properties.bottom <= body.top + 1, JSON.stringify({ title, tags, properties, body }));
    await shot("2-section");
  });
  await step(`"Add property" gives a note a cover and a picture its type does not have`, async () => {
    await open("Notes/Plain page.md");
    await page.locator("[data-add-property]").click();
    const window = page.getByRole("dialog", { name: "Add property" });
    await window.locator('[data-add-media-property="picture"]').waitFor();
    await window.getByText("New for all notes").waitFor();
    await window.locator('.kind-tiles [data-kind="date"]').click();
    await shot("3-add-property");
    await window.locator('[data-add-media-property="cover"]').click();
    await page.getByRole("dialog", { name: "Cover" }).locator('[data-pick-ready="aurora"]').click();
    await until("the cover is saved", async () => /^cover: "?frostflake:aurora"?$/m.test(await text("Notes/Plain page.md")));
    await page.locator('[data-cover="cover"]').waitFor();
    await page.locator("[data-add-property]").click();
    await page.locator('[data-add-media-property="picture"]').click();
    await page.locator('[data-pick-picture="Pictures/bed.svg"]').click();
    await until("the picture is saved", async () => /^picture: .*bed\.svg/m.test(await text("Notes/Plain page.md")));
    await page.locator('[data-picture="picture"]').waitFor();
    assert.doesNotMatch(await text("Templates/Note.md"), /^(cover|picture):/m, "the type is as it was");
    await shot("4-cover-and-picture");
  });
  await step(`an empty type stays where it is when it is opened`, async () => {
    await objects();
    const place = () => nav.locator("[data-object-row]").evaluateAll((rows) => rows.map((each) => `${each.closest("[data-fold]") ? "fold " : ""}${each.dataset.objectRow}`));
    const fold = nav.locator('details[data-fold="empty"]');
    if (!await fold.evaluate((element) => element.open)) await fold.locator("summary").click();
    const before = await place();
    const empty = (await fold.locator('[data-object-row^="type:"]').first().getAttribute("data-object-row"));
    await nav.locator(`[data-object-row="${empty}"]`).click();
    await page.locator(".base-view").waitFor();
    if (phone) await objects(); else await nav.locator(`[data-object-row="${empty}"][aria-current="true"]`).waitFor();
    assert.deepEqual(await place(), before);
    await shot("5-empty-type");
    await nav.locator('[data-object-row="type:Book"]').click();
    await page.locator('[data-path^="Books/"], [data-note-path^="Books/"]').first().waitFor();
    if (phone) await objects();
    assert.deepEqual(await place(), before);
  });
  await step(`New in Files asks for a file and makes no empty wrapper`, async () => {
    await row("files");
    const wrappers = () => page.evaluate(async () => (await window.pkmSpike.store.list()).filter((path) => path.startsWith("Files/")));
    const before = await wrappers();
    const chosen = page.waitForEvent("filechooser", { timeout: 4_000 });
    await page.getByRole("button", { name: /^New file$/i }).filter({ visible: true }).first().click();
    await (await chosen).setFiles([{ name: "Soil report.txt", mimeType: "text/plain", buffer: Buffer.from("pH 6.5\n") }]);
    const added = await until("its File object", async () => (await wrappers()).find((path) => !before.includes(path)));
    assert.match(await text(added), /^file: .*Soil report\.txt/m);
    await page.locator(`.note-header[data-path="${added}"]`).waitFor({ state: "attached" });
    await shot("6-uploaded-file");
  });
  await step(`a task's unknown status leaves its box empty and is kept`, async () => {
    await open(TASK);
    const box = page.locator(".tcheck").first();
    await box.waitFor();
    assert.equal((await box.textContent()).trim(), "");
    assert.match(await text(TASK), new RegExp(`^status: ${WORD}$`, "m"));
    await shot("7-unknown-status");
  });
  await step(`Cards have the face Gallery has`, async () => {
    await row("type:Book");
    const face = async (label) => {
      await view(label);
      const card = (path) => page.locator(`.bv-card[data-path="Books/${path}.md"]`);
      await card("Book 01").locator('.bv-cover[data-media="color"], .bv-cover').first().waitFor();
      await card("Book 05").scrollIntoViewIfNeeded();
      await card("Book 05").locator(".bv-page li").first().waitFor();
      await card("Book 03").scrollIntoViewIfNeeded();
      await until(`${label}: a ready-made cover is drawn`, () => card("Book 03").locator(".bv-cover").first().evaluate((element) => /gradient/.test(getComputedStyle(element).backgroundImage)));
      return page.locator(".bv-card").evaluateAll((cards) => cards.filter((each) => /Book 0[15]/.test(each.dataset.path)).map((each) => { const cover = each.querySelector(".bv-cover"); return `${each.dataset.path} ${cover?.className} ${cover?.dataset.media ?? ""} ${cover?.querySelector("li")?.textContent ?? ""}`; }));
    };
    const cards = await face("Pages");
    await shot("8-cards");
    assert.deepEqual(cards, await face("Shelf"));
    await shot("9-gallery");
  });
  await step(`a gallery keeps its place when files change and when a book is closed`, async () => {
    await row("type:Book");
    await view("Shelf");
    const scroller = page.locator(".doc-scroll:visible").first();
    const at = () => scroller.evaluate((element) => element.scrollTop);
    await page.locator(".bv-gallery .bv-card").first().waitFor();
    // As a finger does it: a little at a time.
    for (let step = 0; step < 12; step += 1) { await scroller.evaluate((element) => element.scrollBy(0, 200)); await page.waitForTimeout(60); }
    await page.waitForTimeout(400);
    const place = await at();
    assert.ok(place > 1500, `scrolled to ${place}`);
    // The gallery is asked again, as after any change: a thought is saved to the Inbox over it.
    if (phone) {
      await page.getByRole("button", { name: "Add", exact: true }).click();
      const thought = page.getByRole("textbox", { name: "Capture", exact: true });
      await thought.fill("Water the beds");
      await page.getByRole("button", { name: "Save to Inbox" }).click();
      await thought.waitFor({ state: "detached" });
      await page.waitForTimeout(800);
      assert.ok(Math.abs(await at() - place) < 60, `after a refresh ${place} became ${await at()}`);
    }
    const seen = await page.locator(".bv-gallery .bv-card").evaluateAll((cards) => cards.map((each) => ({ path: each.dataset.path, top: each.getBoundingClientRect().top })).find(({ top }) => top > 120));
    await page.locator(`.bv-card[data-path="${seen.path}"] .bv-title`).click();
    await page.locator(`.note-header[data-path="${seen.path}"]`).waitFor({ state: "attached" });
    await page.waitForTimeout(500);
    if (phone) await page.locator(".phone-doc .phone-pill").getByRole("button", { name: "Back" }).click();
    else await page.getByRole("button", { name: /^Back/ }).first().click();
    await page.locator(".bv-gallery .bv-card").first().waitFor();
    await page.waitForTimeout(1200);
    assert.ok(Math.abs(await at() - place) < 60, `after coming back ${place} became ${await at()}`);
    await shot("10-gallery-place");
  });
  assert.deepEqual(problems, [], `${name}: errors in the page`);
  await context.close();
}

const browser = await chromium.launch();
try {
  const only = flag("only");
  await Promise.all([...(only === "phone" ? [] : [run(browser, false)]), ...(only === "desktop" ? [] : [run(browser, true)])]);
} finally {
  await browser.close();
  server.close();
}
if (failed.length) { console.error(`${failed.length} failed`); process.exit(1); }
console.log("PASS objects and their pages");
