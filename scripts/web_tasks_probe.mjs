#!/usr/bin/env node
// Tasks as a first-time user meets them, on a desktop and a phone, in both
// themes: panels in a note, dates and statuses, a task with its own page, the
// overview, quick adding and the query block. Every change is checked against
// the exact bytes of every file; the tag that marks tasks must never show.
//
//   node scripts/web_tasks_probe.mjs [--shots DIR] [--only NAME[,NAME]]
import { openScreen } from "./web_phone.mjs";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { shots: { type: "string" }, only: { type: "string" } } });
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(new URL("../", import.meta.url).pathname);
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
if (values.shots) await mkdir(values.shots, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  if (!file.startsWith(`${dist}/`) || !(await stat(file).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;

const day = (ahead) => { const date = new Date(); date.setDate(date.getDate() + ahead); return date.toLocaleDateString("en-CA"); };
const HOME = "Home.md", WEB = "Projects/Web.md", PARTY = "Tasks/Plan the party.md";
// A byte order mark and Windows line ends: nothing outside a task may change.
const home = ["\ufeff# Home", "", "Before the holidays.", "",
  `- [ ] Pay the rent [priority:: high] [repeat:: every week] [due:: ${day(-2)}] #task`,
  `- [ ] Buy a gift 🎁 for Žofie [due:: ${day(0)}] #task #family`,
  `- [/] Tidy the cellar [start:: ${day(-3)}] [due:: ${day(5)}] #task`,
  `- [ ] Book the **boiler** check 📅 ${day(20)} #task`,
  `- [x] Collect the parcel [completion:: ${day(-1)}] #task`,
  `- [-] Second tree [cancelled:: ${day(0)}] #task`, "",
  "Shopping:", "", "- [ ] milk", "- [x] bread", "",
  "See [[Plan the party]] on Friday.", "", "[[Plan the party]]", "", "The boiler was last checked in January.", ""].join("\r\n");
const web = ["# Web", "", "## Launch", "",
  `- [ ] Write the front page [priority:: high] [due:: ${day(1)}] #task #web`,
  `- [ ] Pick the photos [due:: ${day(2)}] [id:: photos] #task #web`,
  `- [ ] Publish the site [dependsOn:: photos] [due:: ${day(8)}] #task #web`,
  "- [ ] Go through the ideas [priority:: low] #task", "",
  "```tasks", "# Left to do", "not done", "path includes Web", "sort by due", "```", "", "After the block.", ""].join("\n");
const party = `---\ntype: Task\nstatus: open\ndue: ${day(3)}\npriority: high\ntags:\n  - family\n---\n\nGuests and a cake.\n`;

const browser = await playwright.chromium.launch();
let checks = 0;

async function run({ name, width, height, dark = false }) {
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light", hasTouch: phone, isMobile: phone, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (step) => { if (values.shots) { await page.waitForTimeout(250); await page.screenshot({ path: join(values.shots, `${name}-${step}.png`) }); } };
  const expected = { [HOME]: home, [WEB]: web, [PARTY]: party };
  const read = (path) => page.evaluate(async (at) => {
    const bytes = await window.pkmSpike.store.readBytes(at).catch(() => null);
    return bytes === null ? null : new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  }, path);
  /** Waits until every known file is exactly what it should be. */
  const files = async (what) => {
    let wrong;
    for (let tries = 0; tries < 60; tries += 1) {
      wrong = null;
      for (const [path, text] of Object.entries(expected)) { const now = await read(path); if (now !== text) { wrong = [path, now, text]; break; } }
      if (!wrong) { checks += 1; return; }
      await page.waitForTimeout(100);
    }
    assert.equal(wrong[1], wrong[2], `${name}: ${what}: ${wrong[0]}`);
  };
  const change = (path, from, to) => {
    assert.ok(expected[path].includes(from), `the probe expects ${from}`);
    expected[path] = expected[path].replace(from, () => to);
  };
  const unmarked = async (where) => {
    const seen = await page.evaluate(() => {
      const said = [document.body.innerText];
      for (const element of document.querySelectorAll("input, textarea, select")) if (!element.closest(".settings")) said.push(element.value);
      for (const element of document.querySelectorAll("[aria-label], [title]")) said.push(element.getAttribute("aria-label") ?? "", element.getAttribute("title") ?? "");
      return said.join("\n").split("\n").filter((line) => /#task\b(?!\/)|\[(due|priority|repeat|id|dependsOn|start|completion|cancelled|scheduled)::/i.test(line));
    });
    assert.deepEqual(seen, [], `${name}: ${where} shows how tasks are stored`);
    checks += 1;
  };
  const toast = page.locator(".notice-bar");
  const undo = async () => { await toast.getByRole("button", { name: "Undo" }).click(); };
  const overview = async () => {
    if (phone) await openScreen(page, "Tasks"); else await page.locator(".tasks-open").first().click();
    await page.locator(".tasks-view .trow, .tasks-view .tcard").first().waitFor();
  };
  const openNote = async (path) => {
    if (phone) {
      await openScreen(page, "Explorer");
      const entry = page.locator(`[data-open-path="${path}"]`).first();
      if (path.includes("/") && !(await entry.isVisible())) await page.locator(".phone-shell").getByText(path.split("/")[0], { exact: true }).first().click();
      await entry.click();
    } else {
      await page.keyboard.press("Control+k");
      await page.keyboard.type(path.split("/").pop().replace(/\.md$/, ""));
      await page.waitForTimeout(400);
      await page.keyboard.press("Enter");
    }
    await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
  };
  const panel = (text) => page.locator(".preview .task-panel", { hasText: text }).first();
  const box = (scope, text) => scope.getByRole("checkbox", { name: new RegExp(`^${text}`) }).first();
  const steps = [];
  const step = async (what, act) => {
    try { await act(); steps.push(what); } catch (error) {
      if (values.shots) await page.screenshot({ path: join(values.shots, `${name}-failed.png`) }).catch(() => {});
      throw new Error(`${name}: ${what} (after: ${steps.at(-1) ?? "the start"}): ${error.message}`, { cause: error });
    }
  };

  try {
    await page.goto(url);
    await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
    await page.evaluate(async (all) => {
      const encoder = new TextEncoder();
      for (const [path, text] of Object.entries(all)) await window.pkmSpike.store.put(path, encoder.encode(text));
    }, expected);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });

    // ---- the overview
    const view = page.locator(".tasks-view");
    const row = (text) => view.locator(".trow", { hasText: text }).first();
    await step("the list shows open tasks from notes and objects, and no plain checkbox", async () => {
      await overview();
      assert.equal(await view.locator(".trow").count(), 9);
      assert.equal(await view.getByText("milk").count(), 0);
      assert.equal(await view.getByText("Second tree").count(), 0, "cancelled tasks are out of the way");
      await unmarked("the list");
      await shot("list");
    });
    await step("a tick finishes a repeating task and adds the next one; Undo takes both back", async () => {
      await box(view, "Pay the rent").click();
      const line = `- [ ] Pay the rent [priority:: high] [repeat:: every week] [due:: ${day(-2)}] #task`;
      change(HOME, line, `- [x] Pay the rent [priority:: high] [repeat:: every week] [due:: ${day(-2)}] #task [completion:: ${day(0)}]`
        + `\r\n- [ ] Pay the rent [priority:: high] [repeat:: every week] [due:: ${day(5)}] #task`);
      await files("done with a repeat");
      await undo();
      expected[HOME] = home;
      await files("Undo of a repeat");
    });
    await step("a tick on an object changes only its own file", async () => {
      await box(view, "Plan the party").click();
      change(PARTY, "status: open", "status: Done");
      const now = await (async () => { for (let i = 0; i < 60; i += 1) { const text = await read(PARTY); if (text !== party) return text; await page.waitForTimeout(100); } return party; })();
      assert.match(now, /^status: Done$/m);
      assert.match(now, new RegExp(`^completion: ${day(0)}$`, "m"));
      assert.ok(now.endsWith("---\n\nGuests and a cake.\n"));
      expected[PARTY] = now;
      await files("an object done");
      await undo();
      expected[PARTY] = party;
      await files("Undo on an object");
    });
    await step("Board and Matrix", async () => {
      await view.getByRole("button", { name: "Board" }).click();
      await view.locator(".tcard").first().waitFor();
      await unmarked("the board");
      await shot("board");
      if (!phone) {
        // The Undo before this puts one more card above it.
        await view.locator('.tcol[data-column="todo"] .tcard', { hasText: "Plan the party" }).waitFor();
        await page.waitForTimeout(500);
        await view.locator(".tcard", { hasText: "Buy a gift" }).dragTo(view.locator('.tcol[data-column="in_progress"]'), { targetPosition: { x: 60, y: 16 } });
        change(HOME, "- [ ] Buy a gift", "- [/] Buy a gift");
        await files("a card moved to In progress");
        await undo();
        change(HOME, "- [/] Buy a gift", "- [ ] Buy a gift");
        await files("Undo of a moved card");
      }
      await view.getByRole("button", { name: "Matrix" }).click();
      await view.getByText("Do now").first().waitFor();
      await unmarked("the matrix");
      if (!phone) {
        const names = await view.locator(".tcard .ttl").evaluateAll((all) => all.map((name) => Math.round(name.getBoundingClientRect().width)));
        assert.ok(names.length && Math.min(...names) >= 110, `a task's name has room in the matrix: ${names}`);
      }
      await shot("matrix");
      await view.getByRole("button", { name: "List" }).click();
      await row("Write the front page").waitFor();
    });
    await step("the one edit window changes several things in one write", async () => {
      await row("Write the front page").locator(".ttl").click();
      const dialog = page.locator("dialog.task-dialog[open]");
      await dialog.waitFor();
      await unmarked("the edit window");
      await shot("edit");
      await dialog.getByLabel("Task name").fill("Write the first page");
      await dialog.getByRole("radio", { name: "Highest" }).or(dialog.getByRole("button", { name: "Highest" })).first().click();
      await dialog.getByRole("button", { name: "Save" }).click();
      change(WEB, `Write the front page [priority:: high] [due:: ${day(1)}] #task #web`, `Write the first page #web #task [priority:: highest] [due:: ${day(1)}]`);
      await files("the edit window");
      await dialog.waitFor({ state: "detached" });
    });
    await step("a time is chosen in the edit window, which stays open for it", async () => {
      await row("Write the first page").locator(".ttl").click();
      const dialog = page.locator("dialog.task-dialog[open]");
      await dialog.locator('button[data-field="time"]').click();
      await page.locator('.task-pop input[type="time"]').fill("09:30");
      await page.locator('.task-pop button[type="submit"]').click();
      await dialog.locator('button[data-field="time"]').getByText("09:30").waitFor();
      await dialog.getByRole("button", { name: "Save" }).click();
      change(WEB, "#web #task [priority:: highest]", "#web #task [time:: 09:30] [priority:: highest]");
      await files("a time");
      await row("Write the first page").getByText("Tomorrow 09:30").waitFor();
    });
    await step("typed words become a task in today's note", async () => {
      if (phone) await view.getByRole("button", { name: /^(New|Add) (a )?task$/ }).first().click();
      const quick = page.getByLabel("Add a task", { exact: true }).last();
      await quick.fill("Call Ada tomorrow important #phone");
      await page.locator(".task-quick").last().getByRole("button", { name: /Due: Tomorrow/ }).waitFor();
      await shot("quick");
      await quick.press("Enter");
      const daily = await (async () => {
        for (let i = 0; i < 80; i += 1) {
          const found = await page.evaluate(async (today) => {
            for (const path of await window.pkmSpike.store.list()) if (path.includes(today)) return path;
            return null;
          }, day(0));
          if (found) return found;
          await page.waitForTimeout(100);
        }
        throw new Error("no daily note was made");
      })();
      for (let i = 0; i < 50 && !(await read(daily)).includes("Call Ada"); i += 1) await page.waitForTimeout(100);
      const line = (await read(daily)).split("\n").find((text) => text.includes("Call Ada"));
      assert.equal(line.replace(/ \[created:: [^\]]*\]/, ""), `- [ ] Call Ada #phone #task [due:: ${day(1)}] [priority:: high]`);
      await files("adding leaves the other notes alone");
      if (phone && await page.locator(".phone-sheet, dialog[open]").count()) await page.keyboard.press("Escape");
      await row("Call Ada").waitFor();
    });

    // ---- a note
    await step("tasks are panels, plain checkboxes are not, and links to a task show it", async () => {
      await openNote(HOME);
      await panel("Pay the rent").waitFor();
      assert.equal(await page.locator(".preview .task-panel").count(), 7);
      assert.equal(await page.locator(".preview .task-inline").count(), 1);
      await unmarked("the note");
      await shot("note");
    });
    await step("a date is picked on the chip", async () => {
      await panel("Buy a gift").getByRole("button", { name: /^Due/ }).or(panel("Buy a gift").locator(".tchip.today")).first().click();
      const picker = page.locator(".tdate");
      await picker.waitFor();
      await shot("date");
      await picker.getByRole("button", { name: "Tomorrow", exact: true }).click();
      change(HOME, `Žofie [due:: ${day(0)}]`, `Žofie [due:: ${day(1)}]`);
      await files("a new due date");
    });
    await step("a task written with emoji is turned to fields only when it is changed", async () => {
      await panel("Book the").getByRole("button", { name: /^Due/ }).or(panel("Book the").locator(".tchip").first()).first().click();
      await page.locator(".tdate").getByLabel("Date in words").fill("in 3 days");
      await page.keyboard.press("Enter");
      change(HOME, `**boiler** check 📅 ${day(20)} #task`, `**boiler** check [due:: ${day(3)}] #task`);
      await files("an emoji task");
    });
    await step("every status is under a long press or a right click", async () => {
      const mark = box(panel("Tidy the cellar"), "Tidy the cellar");
      if (phone) { await mark.dispatchEvent("pointerdown", { pointerType: "touch", isPrimary: true, bubbles: true }); await page.waitForTimeout(550); await mark.dispatchEvent("pointerup", { pointerType: "touch", bubbles: true }); }
      else await mark.click({ button: "right" });
      const menu = page.getByRole("menu", { name: "Status" });
      await menu.waitFor();
      await shot("status");
      await menu.getByRole("menuitemradio", { name: "Cancelled" }).or(menu.getByRole("menuitem", { name: "Cancelled" })).first().click();
      const line = `- [/] Tidy the cellar [start:: ${day(-3)}] [due:: ${day(5)}] #task`;
      change(HOME, line, `- [-] Tidy the cellar [start:: ${day(-3)}] [due:: ${day(5)}] #task [cancelled:: ${day(0)}]`);
      await files("cancelled");
    });
    await step("a plain checkbox changes one character", async () => {
      await page.locator('.preview [data-unit="list_item"]', { hasText: "milk" }).getByRole("checkbox").click();
      change(HOME, "- [ ] milk", "- [x] milk");
      await files("a plain checkbox");
    });
    await step("a link to a task is ticked in the text, and only the task's file changes", async () => {
      await page.locator(".preview .task-inline").getByRole("checkbox").click();
      for (let i = 0; i < 60 && !/^status: Done$/m.test(await read(PARTY)); i += 1) await page.waitForTimeout(100);
      expected[PARTY] = await read(PARTY);
      assert.match(expected[PARTY], /^status: Done$/m);
      await files("a link ticked");
      await page.locator(".preview .task-inline button.done").waitFor();
    });
    await step("a task gets its own page in one step, and Undo brings its line back", async () => {
      const before = expected[HOME];
      // Scrolled there first, as a person does: the click's own scroll would end after the menu opened, and close it.
      const options = panel("Buy a gift").getByRole("button", { name: /^Options for/ });
      await options.scrollIntoViewIfNeeded();
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      await options.click();
      await shot("menu");
      await page.getByRole("menuitem", { name: "Turn into an object" }).click();
      const made = "Tasks/Buy a gift 🎁 for Žofie.md";
      for (let i = 0; i < 80 && !(await read(made)); i += 1) await page.waitForTimeout(100);
      const object = await read(made);
      assert.match(object, /^type: Task$/m);
      assert.match(object, new RegExp(`^due: ${day(1)}$`, "m"));
      assert.doesNotMatch(object, /#task/);
      change(HOME, `- [ ] Buy a gift 🎁 for Žofie [due:: ${day(1)}] #task #family`, "- [[Buy a gift 🎁 for Žofie]]");
      await files("a converted task");
      await panel("Buy a gift").waitFor();
      await unmarked("the note after converting");
      await shot("object-link");
      await undo();
      expected[HOME] = before;
      await files("Undo of converting");
      for (let i = 0; i < 40 && await read(made) !== null; i += 1) await page.waitForTimeout(100);
      assert.equal(await read(made), null, "the page went to the Trash");
    });

    await step("a tab that dies halfway through leaves the task where it was", async () => {
      const made = "Tasks/Buy a gift 🎁 for Žofie.md";
      // The write of the second file never ends, as when the tab is closed.
      await page.evaluate(() => {
        const { createWritable } = FileSystemFileHandle.prototype;
        FileSystemFileHandle.prototype.createWritable = function (options) {
          if (this.name.startsWith("Buy a gift")) window.halfway = true;
          else if (window.halfway) return new Promise(() => {});
          return createWritable.call(this, options);
        };
      });
      await panel("Buy a gift").getByRole("button", { name: /^Options for/ }).click();
      await page.getByRole("menuitem", { name: "Turn into an object" }).click();
      await page.waitForFunction(() => window.halfway);
      await page.waitForTimeout(500);
      await page.reload();
      await openNote(HOME);
      await panel("Buy a gift").waitFor();
      await files("a conversion cut short");
      assert.equal(await read(made), null, "the half that was written is gone");
    });

    // ---- a query block
    await step("the query block is edited by clicking", async () => {
      await openNote(WEB);
      const block = page.locator(".preview .task-query");
      await block.scrollIntoViewIfNeeded();
      await block.locator(".trow").first().waitFor();
      assert.equal(await block.locator(".trow").count(), 4);
      await unmarked("the query block");
      await shot("query");
      await block.getByRole("button", { name: "Edit overview" }).click();
      const builder = page.getByRole("dialog", { name: "Which tasks to show" });
      await builder.waitFor();
      await shot("builder");
      await builder.getByLabel("At most").fill("2");
      await builder.getByLabel("At most").press("Tab");
      if (await builder.getByRole("button", { name: /^(Done|Save|Close)$/ }).count()) await builder.getByRole("button", { name: /^(Done|Save|Close)$/ }).first().click();
      else await page.keyboard.press("Escape");
      change(WEB, "sort by due\n```", "sort by due\nlimit 2\n```");
      await files("the builder");
      await page.waitForFunction(() => document.querySelectorAll(".preview .task-query .trow").length === 2);
    });
    await step("a task object has its details under its title", async () => {
      await openNote(PARTY);
      await page.locator(".task-object, .task-bar").first().waitFor();
      await unmarked("the object's page");
      await shot("object");
    });
    if (!phone) await step("a task asked for in the middle of a note stays there while its window is open", async () => {
      // The empty line it goes to must live through the autosave (the phone's slash menu is in web_mobile.mjs).
      await openNote(HOME);
      const line = page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "Before the holidays." }).first();
      await line.click();
      await page.keyboard.press("End");
      await page.keyboard.press("Shift+Home");
      await page.keyboard.type("/task");
      await page.keyboard.press("Enter");
      const dialog = page.locator("dialog.task-dialog[open]");
      await dialog.waitFor();
      await page.waitForTimeout(1500);
      await dialog.getByLabel("Task name").fill("Hang the lights");
      await dialog.locator('button[type="submit"]').click();
      change(HOME, "Before the holidays.", "- [ ] Hang the lights #task");
      await files("a task from the slash menu");
    });
    await step("a list of many tasks is drawn as far as it is looked at", async () => {
      const many = Array.from({ length: 600 }, (_, at) => `- [ ] Errand ${at} #task`).join("\n");
      await page.evaluate((text) => window.pkmSpike.store.put("Many.md", new TextEncoder().encode(text)), many);
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike?.store);
      await overview();
      const rows = page.locator(".tasks-view .trow");
      await rows.first().waitFor();
      await page.waitForTimeout(500);
      const first = await rows.count();
      assert.ok(first >= 100 && first < 450, `${first} rows at first`);
      assert.match(await page.locator(".tasks-view .tsub").innerText(), /^6\d\d open/, "all of them count");
      const last = page.locator(".tasks-view .trow", { hasText: "Errand 599" });
      for (let turn = 0; turn < 60 && !await last.count(); turn += 1) {
        await rows.last().scrollIntoViewIfNeeded();
        await page.waitForTimeout(60);
      }
      assert.equal(await last.count(), 1, "the last one comes when the list is followed to its end");
      assert.ok(await rows.count() > 600, "and none is left out");
    });
    assert.deepEqual(errors, [], `${name}: page errors`);
    console.log(`${name}: ${steps.length} steps passed`);
  } finally { await context.close(); }
}

const profiles = [{ name: "desktop", width: 1440, height: 900 }, { name: "phone", width: 412, height: 915 },
  { name: "desktop-dark", width: 1440, height: 900, dark: true }, { name: "phone-dark", width: 412, height: 915, dark: true }]
  .filter(({ name }) => !values.only || values.only.split(",").includes(name));
const results = await Promise.allSettled(profiles.map(run));
await browser.close();
server.close();
const failed = results.filter(({ status }) => status === "rejected");
for (const { reason } of failed) console.error(reason.message);
if (failed.length) process.exit(1);
console.log(`web_tasks_probe: ${checks} checks passed`);
