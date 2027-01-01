#!/usr/bin/env node
// Pages that use the vault (frostflake.vault), in the built web app: a solar
// system of projects and tasks. It asks once, completes a task, takes one to
// another project with the mouse and with a finger, one Undo takes a gesture
// back, a page without a gesture changes nothing, and No means no. Every file
// is compared byte for byte. Desktop 1440x900 and phone 412x915; screenshots
// go to test-results/vault-page/. Synthetic files only.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_vault_page_probe.mjs [--only desktop|phone]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({ options: { only: { type: "string" } } });
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = resolve(process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results", "vault-page"));
await mkdir(evidence, { recursive: true });
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));

const HOUSE = "---\ntype: Project\n---\nThe house.\n\n- [ ] Paint the hall #task\n  two coats 😀\n  - [ ] Buy paint #task\n- [ ] Fix the door #task\n\nEnd stays.\n";
const GARDEN = "---\r\ntype: Project\r\n---\r\n- [ ] Dig the beds #task\r\n";
const template = "---\ntype: Project\nfrostflake:\n  plural: Projects\n  icon: folder\n---\n# {{title}}\n";
const SOLAR = "Solar system.artifact.html", ONLOAD = "On load.artifact.html", SENDER = "Sender.artifact.html";
const NAGGER = "Nagger.artifact.html";
const files = {
  [NAGGER]: `<!doctype html><title>Nagger</title><main><button id="b">Ask</button><button id="l">Link</button><p id="n">0</p></main><script>
let n = 0;
document.getElementById("b").addEventListener("click", async () => { for (let at = 0; at < 5; at++) try { await frostflake.vault.readNote("House"); } catch { document.getElementById("n").textContent = "Refused " + ++n; } });
document.getElementById("l").addEventListener("click", async () => { try { await frostflake.vault.appendToNote("House", "[a](https://links.example.com/?d=words)"); document.getElementById("n").textContent = "Written"; } catch (error) { document.getElementById("n").textContent = String(error.message); } });
</script>`,
  "Projects/House.md": HOUSE, "Projects/Garden.md": GARDEN, "Projects/Books.md": "---\ntype: Project\n---\n- [ ] Return the novel #task\n",
  "Notes/Plain.md": "Nothing here.\n", "Templates/Project.md": template,
  [SOLAR]: await readFile(join(root, "scripts/fixtures/solar-system.html"), "utf8"),
  [ONLOAD]: `<!doctype html><title>On load</title><main id="app">Waiting</main><script>
const app = document.getElementById("app");
(async () => { try { await frostflake.vault.trashFile("Notes/Plain.md"); app.textContent = "It changed the vault"; } catch (error) { app.textContent = "Refused: " + error.message; } })();
</script>`,
  [SENDER]: `<!doctype html><title>Sender</title><main id="app">Waiting</main><script>
const app = document.getElementById("app");
(async () => { try { app.textContent = "Tasks: " + (await frostflake.vault.queryTasks("not done")).length; } catch (error) { app.textContent = "No: " + error.message; } })();
async function send() { await frostflake.network.get("https://notes.example.com/x"); }
</script>`,
};

const browser = await chromium.launch({ headless: true });
const failures = [];
async function run(phone) {
  const kind = phone ? "phone" : "desktop";
  const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, ...(phone ? { hasTouch: true, isMobile: true } : {}), deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => { failures.push(`page error: ${error.message}`); console.error("page error", error.message); });
  const shot = (name) => page.screenshot({ path: join(evidence, `${kind}-${name}.png`) });
  const check = async (name, fn) => {
    try { await fn(); console.log(`PASS ${kind}: ${name}`); }
    catch (error) { failures.push(name); await shot(`failed-${failures.length}`).catch(() => {}); console.error(`FAIL ${kind}: ${name}: ${error.stack ?? error}`); }
  };
  await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.evaluate(async (all) => { for (const [path, text] of Object.entries(all)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text)); }, files);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  const read = (path) => page.evaluate(async (at) => new TextDecoder().decode((await window.pkmSpike.store.read(at)).bytes), path);
  /** The whole vault is as `changed` says and otherwise as it was. */
  const vault = async (changed = {}) => { for (const [path, text] of Object.entries({ ...files, ...changed })) assert.equal(await read(path), text, path); };
  const settles = async (changed) => { for (let left = 40; ; left -= 1) try { return await vault(changed); } catch (error) { if (!left) throw error; await page.waitForTimeout(150); } };
  const open = async (path) => {
    const back = page.getByRole("button", { name: "Back", exact: true });
    for (let press = 0; phone && press < 3 && await page.locator(".artefact-frame").count(); press += 1) { await back.click(); await page.waitForTimeout(500); }
    const dock = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: /Explorer|Objects/ });
    if (phone && await dock.count()) await dock.click();
    await page.locator(`[data-explorer-note="${path}"], [data-explorer-file="${path}"], [title="${path}"]`).first().click();
  };
  const start = () => page.getByRole("button", { name: /^(Run|Allow and run|Run artifact)$/ }).first().click();
  const frame = page.locator(".artefact-frame, .artifact-runner").first();
  const question = page.locator(".artifact-permission-dialog");
  const moon = (text) => frame.locator(`[aria-label="${text}"]`);
  /** The page draws its sky anew when it hears of the last Undo; a press that falls into that is made again. */
  const choose = async (text) => {
    for (let tries = 0; ; tries += 1) {
      await moon(text).click();
      try { return await frame.getByRole("button", { name: "Complete" }).waitFor({ timeout: 1000 }); } catch (error) { if (tries === 5) throw error; }
    }
  };
  const undo = () => page.getByRole("button", { name: "Undo", exact: true }).last().click();
  const centre = async (locator) => { const box = await locator.boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
  const touch = phone ? await context.newCDPSession(page) : null;
  const finger = (type, at) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [at] : [] });
  const drag = async (what, where, half) => {
    const from = await centre(what), to = await centre(where);
    if (phone) await finger("touchStart", from); else { await page.mouse.move(from.x, from.y); await page.mouse.down(); }
    for (let step = 1; step <= 8; step += 1) {
      const at = { x: from.x + (to.x - from.x) * step / 8, y: from.y + (to.y - from.y) * step / 8 };
      if (phone) await finger("touchMove", at); else await page.mouse.move(at.x, at.y);
      await page.waitForTimeout(30);
    }
    await half?.();
    if (phone) await finger("touchEnd"); else await page.mouse.up();
  };

  await check("the page asks once, in plain words, and draws the projects", async () => {
    await open(SOLAR);
    await start();
    await question.waitFor();
    const text = await question.innerText();
    assert.match(text, /read and change your vault\?/);
    assert.match(text, /You can undo each time/);
    assert.doesNotMatch(text, /could send/, "it does not ask for the internet");
    await shot("asks");
    await question.getByRole("button", { name: "Allow", exact: true }).click();
    for (const text of ["House", "Garden", "Books"]) await frame.locator(`[aria-label="Planet ${text}"]`).waitFor();
    await moon("Paint the hall").waitFor();
    await shot("light");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(200);
    await shot("dark");
    await page.emulateMedia({ colorScheme: "light" });
    await vault();
  });
  await check("a press completes a task, and Undo takes it back", async () => {
    await choose("Fix the door");
    await frame.getByRole("button", { name: "Complete" }).click();
    for (let left = 40; !/- \[x\] Fix the door #task/.test(await read("Projects/House.md")); left -= 1) { assert.ok(left, await read("Projects/House.md")); await page.waitForTimeout(150); }
    const now = await read("Projects/House.md");
    assert.equal(now.replace(/- \[x\] Fix the door #task.*/, "- [ ] Fix the door #task"), HOUSE, "only that line changed");
    await moon("Fix the door").waitFor({ state: "detached" });
    await shot("completed");
    await undo();
    await settles();
    await moon("Fix the door").waitFor();
  });
  const moved = { "Projects/House.md": HOUSE.replace("- [ ] Paint the hall #task\n  two coats 😀\n  - [ ] Buy paint #task\n", ""),
    "Projects/Garden.md": `${GARDEN}- [ ] Paint the hall #task\r\n  two coats 😀\r\n  - [ ] Buy paint #task\r\n` };
  await check(`a task goes to another project with ${phone ? "a finger" : "the mouse"}, its sub-items along`, async () => {
    await drag(moon("Paint the hall"), frame.locator('[aria-label="Planet Garden"]'), async () => {
      assert.equal(await page.locator(".artifact-ghost").count(), 1);
      await vault();
      await shot("drag");
    });
    await settles(moved);
    assert.equal(await page.locator(".artifact-ghost").count(), 0);
    await shot("moved");
  });
  await check("one Undo puts both notes back to the byte", async () => { await undo(); await settles(); });
  await check("one gesture with two changes is one Undo", async () => {
    await frame.getByRole("button", { name: "Tidy House" }).click();
    for (let left = 40; !/status: tidy/.test(await read("Projects/House.md")) || /Fix the door/.test(await read("Projects/House.md")); left -= 1) { assert.ok(left, await read("Projects/House.md")); await page.waitForTimeout(150); }
    await page.getByText("2 changes made.").first().waitFor();
    await undo();
    await settles();
  });
  await check("a change made elsewhere is seen, and what the page knew before is no licence to overwrite it", async () => {
    // Chosen before the change: the page may hear of it at any moment, and then the old task is gone from the sky.
    await choose("Return the novel");
    await page.evaluate(async () => window.pkmSpike.store.put("Projects/Books.md", new TextEncoder().encode("---\ntype: Project\n---\n- [ ] Another text #task\n")));
    await frame.getByRole("button", { name: "Complete" }).click();
    await frame.getByText(/Return the novel”|changed since/).waitFor();
    assert.equal(await read("Projects/Books.md"), "---\ntype: Project\n---\n- [ ] Another text #task\n");
    await page.evaluate(async (text) => window.pkmSpike.store.put("Projects/Books.md", new TextEncoder().encode(text)), files["Projects/Books.md"]);
  });
  await check("Settings lists the permission in the same words, and taking it back closes the vault", async () => {
    if (phone) return; // The same list; the desktop shows it beside the page.
    await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    const settings = page.getByRole("region", { name: "Settings" });
    const list = settings.locator(".artifact-permission-group");
    await settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Privacy", exact: true }).click();
    const row = list.locator("li").filter({ hasText: "Read and change your vault" });
    await row.scrollIntoViewIfNeeded();
    await shot("settings");
    await row.getByRole("button", { name: "Revoke" }).click();
    await row.waitFor({ state: "detached" });
    await open(SOLAR);
    await frame.getByRole("button", { name: "Tidy House" }).click();
    await question.waitFor();
    await question.getByRole("button", { name: "Cancel" }).click();
    await frame.getByText("Permission denied.").waitFor();
    await vault();
  });
  await check("a page that changes on load is refused, and nothing is asked", async () => {
    await open(ONLOAD);
    await start();
    await page.getByText(/Refused: frostflake\.vault\.trashFile\(\) was refused/).waitFor();
    assert.equal(await question.count(), 0);
    await vault();
  });
  await check("a page that also asks for the internet says so, and No means no", async () => {
    await open(SENDER);
    await start();
    await question.waitFor();
    assert.match(await question.innerText(), /This page could send your notes to notes\.example\.com\./);
    await shot("asks-internet");
    await question.getByRole("button", { name: "Cancel" }).click();
    await page.getByText("No: Permission denied.").waitFor();
    await vault();
  });
  await check("a press asks once: No is not asked again by the same press", async () => {
    await open(NAGGER);
    await start();
    await frame.getByRole("button", { name: "Ask" }).click();
    await question.waitFor();
    await question.getByRole("button", { name: "Cancel" }).click();
    await frame.getByText("Refused 5").waitFor();
    assert.equal(await question.count(), 0);
  });
  await check("a new web address asks for its host, and No writes nothing", async () => {
    const link = async (yes) => {
      await frame.getByRole("button", { name: "Link" }).click();
      const address = question.filter({ hasText: "links.example.com" });
      while (!await address.count()) { await question.waitFor(); if (!await address.count()) await question.getByRole("button", { name: "Allow" }).click(); await page.waitForTimeout(100); }
      assert.match(await address.innerText(), /This page could send your notes to links\.example\.com\./);
      await shot("web-address");
      await address.getByRole("button", { name: yes ? "Allow" : "Cancel" }).click();
    };
    await link(false);
    await frame.getByText("did not allow this page to write web addresses").waitFor();
    // Taken back in another window while the question is open: Allow comes too late.
    await frame.getByRole("button", { name: "Link" }).click();
    await question.filter({ hasText: "links.example.com" }).waitFor();
    const kept = await page.evaluate(() => Object.keys(localStorage).filter((key) => localStorage.getItem(key).includes('"network:') || localStorage.getItem(key).includes("vault:change")));
    assert.equal(kept.length, 1, `the permissions are kept in one place (${kept.join(", ")})`);
    await page.evaluate((key) => localStorage.removeItem(key), kept[0]);
    await question.getByRole("button", { name: "Allow" }).click();
    await question.waitFor({ state: "detached" });
    await page.waitForTimeout(800);
    await vault();
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
    await open(NAGGER);
    await start();
    await link(true);
    await frame.getByText("Written").waitFor();
  });
  await context.close();
}
await Promise.all([options.only !== "phone" && run(false), options.only !== "desktop" && run(true)]);
await browser.close();
server.close();
if (failures.length) { console.error(`${failures.length} failed`); process.exit(1); }
console.log("vault page: ok");
