#!/usr/bin/env node
// New tasks as objects (Settings, Tasks): a line written in a note becomes one
// as soon as it is left, and typing goes on meanwhile; old lines stay lines.
// With the default nothing changes. Synthetic notes on the OPFS store.
//
//   node scripts/web_new_tasks_probe.mjs [--browser chromium]
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { browserType, root, serve } from "./block_editor_rig.mjs";

const { values: options } = parseArgs({ options: { browser: { type: "string", default: "chromium" } } });
const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results", "new-tasks");
await mkdir(evidence, { recursive: true });
const SEED = { "Start.md": "# Start\n\n- [ ] An old one #task\n\nWrite here.\n" };
const { url, close } = await serve();
const browser = await browserType(options.browser).launch();

async function run(name, asObject) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(async (files) => {
    await Promise.all(Object.entries(files).map(([path, text]) => window.pkmSpike.store.put(path, new TextEncoder().encode(text))));
  }, SEED);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  const stored = (path) => page.evaluate(async (at) => {
    const bytes = await window.pkmSpike.store.readBytes(at).catch(() => null);
    return bytes && new TextDecoder().decode(bytes);
  }, path);
  const until = async (what, test) => {
    for (let tries = 0; tries < 70; tries += 1) { if (await test()) return; await page.waitForTimeout(100); }
    await page.screenshot({ path: join(evidence, `${name}-failed.png`) });
    assert.fail(`${name}: ${what}\n${await stored("Start.md")}`);
  };
  if (asObject) {
    await page.getByRole("button", { name: "Settings" }).first().click();
    await page.getByRole("tab", { name: "Tasks" }).or(page.getByRole("button", { name: "Tasks", exact: true })).last().click();
    await page.getByLabel("A new task is").selectOption("object");
    await page.screenshot({ path: join(evidence, `${name}-settings.png`) });
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
  }
  await page.locator('nav[aria-label="Files"] button[title="Start.md"]').click();
  await page.getByText("Write here.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- [ ] Call Ada #task");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Buy the snow shovel and salt for the path #task", { delay: 25 });
  await page.keyboard.press("Enter");
  // A checkbox that is no task in this vault stays a line of a list.
  await page.keyboard.type("salt");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("After the tasks", { delay: 25 });
  await page.locator(".ProseMirror").first().evaluate((node) => node.blur());
  const lines = async () => (await stored("Start.md")).split("\n").filter(Boolean);
  if (asObject) {
    await until("both lines are objects", async () => (await stored("Start.md")).includes("[[Call Ada]]") && (await stored("Start.md")).includes("[[Buy the snow shovel and salt for the path]]"));
    assert.match(await stored("Tasks/Call Ada.md"), /type: Task/);
    // The words typed meanwhile are saved a moment later.
    await until("the last words are saved", async () => (await stored("Start.md")).includes("After the tasks"));
    assert.deepEqual(await lines(), ["# Start", "- [ ] An old one #task", "Write here.", "- [[Call Ada]]", "- [[Buy the snow shovel and salt for the path]]", "- [ ] salt", "After the tasks"]);
  } else {
    await until("the lines are saved", async () => (await stored("Start.md")).includes("After the tasks"));
    await page.waitForTimeout(800);
    assert.deepEqual(await lines(), ["# Start", "- [ ] An old one #task", "Write here.", "- [ ] Call Ada #task", "- [ ] Buy the snow shovel and salt for the path #task", "- [ ] salt", "After the tasks"]);
  }
  await page.screenshot({ path: join(evidence, `${name}-note.png`) });

  if (asObject) {
    // The slash menu's window.
    await page.getByText("After the tasks").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/task");
    await page.locator(".slash-menu").getByText("Task", { exact: true }).first().click();
    await page.locator("dialog[open] input, dialog[open] textarea").first().fill("From the menu");
    await page.keyboard.press("Enter");
    await until("a task of the slash menu is an object", async () => (await stored("Start.md")).includes("[[From the menu]]"));
    assert.match(await stored("Tasks/From the menu.md"), /type: Task/);
  }
  // The quick box of the overview.
  await page.locator(".tasks-open").first().click();
  await page.getByLabel("Add a task", { exact: true }).first().fill("Quick one");
  await page.keyboard.press("Enter");
  if (asObject) await until("a quick task is an object", async () => /type: Task/.test(await stored("Tasks/Quick one.md") ?? ""));
  else { await page.getByText("Added to today’s note.").waitFor(); assert.equal(await stored("Tasks/Quick one.md"), null); }
  await page.screenshot({ path: join(evidence, `${name}-overview.png`) });
  assert.deepEqual(errors, []);
  await context.close();
}
const runs = await Promise.allSettled([run("object", true), run("line", false)]);
await browser.close();
close();
const failed = runs.flatMap((each) => each.status === "rejected" ? [String(each.reason?.stack ?? each.reason)] : []);
if (failed.length) { console.error(failed.join("\n\n")); process.exit(1); }
console.log("new tasks: ok");
process.exit(0);
