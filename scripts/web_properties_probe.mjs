// Properties, as a person uses them: the day and dates of a daily note, links
// without Markdown, several links in one property, one window to add and to
// change a property, properties of a canvas, table and drawing that go where
// the file goes, and the picture at the top of a note.
// NODE_PATH=<playwright> node scripts/web_properties_probe.mjs   (needs apps/web/dist)
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Rig, browserType, root, serve } from "./block_editor_rig.mjs";

const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results/properties");
await mkdir(evidence, { recursive: true });
const DATES = "  auto:\n    created: true\n    updated: true\n";
const MEETING = "---\ntype: Meeting\nheld_on: 2026-12-10\nattendees:\n  - \"[[People/Ada|Ada]]\"\n  - \"[[Grace]]\"\npicture: \"[[face.svg]]\"\ncover: \"[[face.svg]]\"\n---\n# Kickoff\n\n" + "We met.\n\n".repeat(12);
const DAY = "---\ntype: Daily\nabout: \"[[Kickoff]]\"\n---\nMet Ada.\n";
const NOTES = {
  ".frostflake/notebook.json": '{"version":1,"kind":"objects"}',
  "Templates/Person.md": "---\ntype: Person\nfrostflake:\n  plural: People\n  icon: user\n---\n# {{title}}\n",
  "Templates/Daily.md": `---\ntype: Daily\nfrostflake:\n  plural: Daily\n  icon: calendar\n${DATES}date:\ncreated:\nupdated:\n---\n# {{date}}\n`,
  "Templates/Meeting.md": "---\ntype: Meeting\nfrostflake:\n  plural: Meetings\n  icon: calendar\n  links:\n    attendees: Person\n  many:\n    attendees: true\nheld_on: {{date}}\nattendees: []\n---\n# {{title}}\n",
  "People/Ada.md": "---\ntype: Person\n---\n# Ada\n", "People/Grace.md": "---\ntype: Person\n---\n# Grace\n", "People/Alan.md": "---\ntype: Person\n---\n# Alan\n",
  "Meetings/Kickoff.md": MEETING, "Daily/2026-12-08.md": DAY, "Daily/2026-12-09.md": DAY,
  "Plans/Map.canvas": '{"nodes":[{"id":"a","type":"text","text":"Hello","x":0,"y":0,"width":200,"height":80}],"edges":[]}',
  "Plans/Data.csv": "Item,Qty\nPear,2\n",
  "face.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400" fill="#48a"/></svg>',
  "Overview.base": "views:\n  - type: table\n    name: Table\n    filters:\n      and:\n        - file.folder == \"Plans\"\n    order:\n      - file.name\n      - status\n",
};
// Every kind of value, in a vault with objects and in one without.
const ALL = "with: \"[[Ada|My Ada]]\"\npeople:\n  - \"[[Ada]]\"\n  - \"[[Grace]]\"\nsite: \"[Home](https://example.com)\"\nmixed: \"see [[Ada]] soon\"\nplace: Prague\ncount: 4\ndone: true\nlabels: [red, blue]\nupdated: 2026-12-01T10:00:00+01:00\n---\n# Trip\n\nText.\n";
const server = await serve(), browser = await browserType().launch();
const MARKDOWN = /\[\[|\]\]|\]\(/;
try {
  await Promise.all([[false, "light"], [false, "dark"], [true, "light"], [true, "dark"]].map(async ([phone, theme]) => {
    const shell = `${phone ? "phone" : "desktop"}-${theme}`, r = await Rig.open(browser, server.url, NOTES, { phone, theme }), { page } = r;
    const shot = (name) => page.screenshot({ path: join(evidence, `properties-${name}-${shell}.png`) });
    const paths = () => page.evaluate(async () => (await window.pkmSpike.store.list()).filter((path) => /Map|Atlas/.test(path) && !path.endsWith(".json")).sort());
    const until = async (test, what) => { for (let tries = 0; tries < 80; tries += 1) { if (await test()) return; await page.waitForTimeout(100); } assert.fail(what); };
    const row = (key) => page.locator(`.obj-row[data-key="${key}"]`);

    // A daily note: its day and both dates are there, and nothing is written.
    await open("2026-12-08");
    await row("date").waitFor();
    for (const key of ["date", "created", "updated"]) assert.match(await row(key).locator(".obj-value").innerText(), /\d/, `${key} is filled in`);
    assert.equal(await page.locator(".obj-extra ~ .obj-row[data-key='date']").count(), 0, "the day is no property of this note alone");
    assert.doesNotMatch(await page.locator(".obj-props-page").innerText(), MARKDOWN);
    assert.equal(await r.source("Daily/2026-12-08.md"), DAY, "looking writes nothing");
    await shot("daily");
    if (!phone) {
      await page.locator(".preview .ProseMirror").getByText("Met Ada.").click();
      await page.keyboard.press("End");
      await page.keyboard.type(" Twice");
      await until(async () => /^date: 2026-12-08$/m.test(await r.source("Daily/2026-12-08.md")), "an edit writes the day");
      assert.match(await r.source("Daily/2026-12-08.md"), /^created: 2026-12-08$/m);
      assert.equal(await r.source("Daily/2026-12-09.md"), DAY, "no other day is written to");
    }

    // The picture is big, and in sight when the note opens.
    await open("Kickoff");
    await page.locator(".note-picture").waitFor();
    if (!phone) await page.waitForFunction(() => document.activeElement?.closest(".ProseMirror"));
    await page.waitForTimeout(500);
    const picture = await page.locator(".note-picture").boundingBox();
    assert.ok(picture.height >= (phone ? 170 : 220), `the picture is ${picture.height}px high`);
    assert.equal(await page.locator(".doc-scroll").first().evaluate((pane) => pane.scrollTop), 0, "the note opens at its top");
    assert.doesNotMatch(await page.locator(".obj-props-page").innerText(), MARKDOWN);
    await shot("picture");

    // Several people: one that is there and one that is new.
    const value = await row("attendees").locator(".obj-value").boundingBox();
    await page.mouse.click(value.x + value.width - 6, value.y + value.height / 2);
    await page.keyboard.type("Alan");
    await page.getByRole("option", { name: "Alan" }).or(page.getByText("Alan", { exact: true })).first().waitFor();
    // Nobody waits between two names: no letter and no person may be lost.
    await page.keyboard.press("Enter");
    await page.keyboard.type("Marie");
    await page.getByText("New person “Marie”").waitFor();
    await shot("people");
    // Done is pressed while the person is still being made: they are kept all the same.
    await page.evaluate(() => {
      const { host } = window.pkmSpike, make = host.createObject;
      host.createObject = async function (...asked) { await new Promise((done) => setTimeout(done, 1200)); return make.apply(this, asked); };
    });
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Done" }).last().click();
    await until(async () => /Ada.*Grace.*Alan.*Marie/s.test((await r.source("Meetings/Kickoff.md")).split("\n---")[0]), "all four are kept");
    assert.match(await r.source("People/Marie.md"), /type: Person/);

    // To change a property and to add one is the same window.
    const kinds = () => page.locator(".kind-tiles > button").evaluateAll((all) => all.map((each) => each.dataset.kind));
    await row("attendees").locator(".obj-label").click();
    await page.getByText("Edit the property").click();
    await page.locator("[data-allow-several]").waitFor();
    assert.equal(await page.locator("[data-allow-several]").isChecked(), true);
    const change = await kinds();
    await shot("change");
    await page.keyboard.press("Escape");
    await page.locator("[data-add-property]").first().click();
    await page.locator(".kind-tiles").waitFor();
    assert.deepEqual(await kinds(), change);
    await shot("add");
    await page.keyboard.press("Escape");

    // A canvas and a table have properties; the note that holds them is never seen.
    for (const [name, file] of [["Map", "Map.canvas"], ["Data", "Data.csv"]]) {
      await open(name);
      if (phone) await page.getByRole("button", { name: "Links" }).last().click();
      // As with any object: the property is for all of the kind, the value is this one's.
      await page.locator(".file-properties [data-add-property]").click();
      await page.locator("[data-property-name]").fill("Status");
      await page.locator("[data-property-save]").click();
      const own = page.locator('.file-properties .obj-row[data-key="status"]');
      await own.waitFor();
      assert.equal((await page.evaluate(() => window.pkmSpike.store.list())).includes(`Plans/.${file}.properties.md`), false, "nothing is made before something is filled in");
      await own.locator(".obj-value").click();
      await page.locator("dialog[open] input").last().fill("open");
      await page.keyboard.press("Enter");
      await until(async () => /status: open/.test(await r.source(`Plans/.${file}.properties.md`).catch(() => "") ?? ""), "the value is kept beside the file");
      assert.equal(await r.source(`Plans/.${file}.properties.md`), "---\nstatus: open\n---\n");
      assert.equal(await r.source(`Plans/${file}`), NOTES[`Plans/${file}`], "the file itself is not written to");
      await shot(name.toLowerCase());
      if (phone) { await page.keyboard.press("Escape"); await page.waitForTimeout(300); }
    }
    await page.keyboard.press("Control+k");
    await page.getByPlaceholder("Search names, text, #tags, key:value").fill("properties");
    await page.waitForTimeout(700);
    assert.equal(await page.getByRole("option").filter({ hasText: ".properties" }).count(), 0, "the search does not name it");
    await page.keyboard.press("Escape");

    // The base shows the canvas itself, and a click opens its editor.
    await open("Overview");
    await until(async () => await page.getByText("open", { exact: true }).count() >= 2, "both files show their value");
    await shot("base");
    await page.locator('.base-open[data-note-path="Plans/Map.canvas"]').click();
    await page.getByText("Hello").first().waitFor();

    // Both files go together, in the browser's own storage: a move, its Undo, the Trash and back.
    const act = (action) => page.evaluate(async (action) => {
      const { host } = window.pkmSpike, plan = await host.planFolder(action);
      return action.kind === "move" ? host.moveFolder(plan) : host.deleteFolder(plan);
    }, action);
    const moved = await act({ kind: "move", path: "Plans/Map.canvas", new_path: "People/Atlas.canvas" });
    assert.deepEqual(await paths(), ["People/.Atlas.canvas.properties.md", "People/Atlas.canvas"]);
    await page.evaluate((id) => window.pkmSpike.host.undoFolder(id), moved.id);
    assert.deepEqual(await paths(), ["Plans/.Map.canvas.properties.md", "Plans/Map.canvas"]);
    const gone = await act({ kind: "delete", path: "Plans/Map.canvas" });
    assert.deepEqual((await paths()).filter((path) => !path.startsWith(".trash")), []);
    assert.equal(await page.evaluate(async () => (await window.pkmSpike.host.listTrash()).length), 1, "the Trash shows one file");
    await page.evaluate((path) => window.pkmSpike.host.restoreFromTrash(path), gone.to);
    assert.deepEqual(await paths(), ["Plans/.Map.canvas.properties.md", "Plans/Map.canvas"]);
    assert.equal(await r.source("Plans/.Map.canvas.properties.md"), "---\nstatus: open\n---\n");
    assert.deepEqual(r.errors, []);

    // A canvas takes no properties that another one left behind here.
    const left = await page.evaluate(async () => {
      const { host, store } = window.pkmSpike, put = (path, text) => store.put(path, new TextEncoder().encode(text));
      // The notebook decides the folder, so ask it with a first drawing.
      const folder = (await host.createDrawing("First.excalidraw")).path.replace(/[^/]*$/, "");
      await put(`${folder}.Old.excalidraw.properties.md`, "---\nstatus: left\n---\n");
      await host.createDrawing(`${folder}Old.excalidraw`);
      await put("Plans/.Data.csv.properties.md", "---\nwho: [[Grace]]\n---\n");
      return (await store.list()).filter((path) => path.endsWith("Old.excalidraw.properties.md"));
    });
    assert.ok(left.length === 1 && left[0].startsWith(".trash/") && !left[0].includes("/.Old"), `set aside in the Trash: ${left}`);

    // A name that YAML would misread: the link stays, and the rename says where.
    await open("Grace");
    if (phone) await page.evaluate(() => document.activeElement?.blur());
    await page.getByLabel(phone ? "More" : "View options", { exact: true }).filter({ visible: true }).last().click();
    await page.getByRole("button", { name: "Rename or move…" }).or(page.getByRole("menuitem", { name: "Rename or move…" })).filter({ visible: true }).first().click();
    const dialog = page.getByRole("dialog", { name: "Rename or move" });
    await dialog.getByLabel("Title").fill("O'Neil, Grace");
    await dialog.getByRole("button", { name: "Move note" }).click();
    const told = page.getByRole("alert").filter({ hasText: "A link to it in Plans/Data.csv could not be updated." });
    await told.waitFor();
    assert.ok(await told.locator("span").first().evaluate((node) => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth), "all of it can be read");
    assert.equal(await r.source("Plans/.Data.csv.properties.md"), "---\nwho: [[Grace]]\n---\n");
    await page.waitForTimeout(300);
    await shot("unlinked");
    await told.getByRole("button", { name: "Dismiss" }).click();

    // A task added while its daily note is open is in the note at once.
    const today = await page.evaluate(async () => {
      const now = new Date(), day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      return (await window.pkmSpike.host.dailyNote(day)).path;
    });
    await page.waitForTimeout(500);
    await open(today.split("/").pop().replace(/\.md$/, ""));
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("frostflake:new-task", { detail: {} })));
    const field = phone ? page.getByLabel("Add a task", { exact: true }).last() : page.locator("dialog[open]").getByLabel("Task name");
    await field.fill("Water the plants");
    await field.press("Enter");
    await page.locator(".preview .ProseMirror").getByText("Water the plants").waitFor();
    await shot("task");

    // One height for every property, whatever it holds.
    for (const [kind, files] of [["objects", { ...NOTES, "Trip.md": `---\ntype: Meeting\n${ALL}` }], ["plain", { "Trip.md": `---\n${ALL}`, "Ada.md": "# Ada\n", "Grace.md": "# Grace\n" }]]) {
      const other = await Rig.open(browser, server.url, files, { phone, theme });
      await open("Trip", other.page);
      if (kind === "plain") await other.page.locator("summary, button").filter({ hasText: /^Properties · / }).filter({ visible: true }).first().click();
      await other.page.locator(".prop-row > dt .prop-key:visible, .obj-row > .obj-label:visible").nth(8).waitFor();
      const middles = await other.page.locator(".prop-row > dt .prop-key:visible, .obj-row:not([data-key=type]) > .obj-label:visible").evaluateAll((all) => all.map((each) => { const box = each.getBoundingClientRect(); return box.top + box.height / 2; }));
      const gaps = middles.slice(-8).slice(1).map((at, index) => Math.round(at - middles.slice(-8)[index]));
      assert.ok(gaps.length === 7 && gaps.every((gap) => gap === (phone ? 44 : 28)), `${kind}: the lines stand evenly: ${gaps}`);
      await other.page.screenshot({ path: join(evidence, `properties-lines-${kind}-${shell}.png`) });
      await other.close();
    }
    console.log(`PASS ${shell}`);
    await r.close();

    async function open(name, on = page) {
      const page = on;
      const field = page.getByPlaceholder("Search names, text, #tags, key:value");
      for (let tries = 0; tries < 10 && !await field.isVisible(); tries += 1) { await page.keyboard.press("Control+k"); await page.waitForTimeout(300); }
      await field.fill(name);
      await page.getByRole("option", { name }).first().click();
      await page.waitForTimeout(500);
    }
  }));
} finally {
  await browser.close();
  server.close?.();
}
