#!/usr/bin/env node
// Recording sound in the built web app, with the browser's own pretend
// microphone (a beep every second): from the / menu, the New menu, quick
// capture and the phone's menus; its time and level, pause, stop and cancel;
// that it plays in the note; that a page that dies loses at most the last
// seconds; and what is said when there is no microphone or it is refused.
// Synthetic notes on the browser's own store, desktop and phone.
//
//   node scripts/web_recording_probe.mjs [--only WORDS]
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { browserType, root, serve } from "./block_editor_rig.mjs";

const { values: options } = parseArgs({ options: { only: { type: "string", default: "" } } });
const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results", "recording");
await mkdir(evidence, { recursive: true });
const { url, close } = await serve();
const PRETEND = "--use-fake-device-for-media-stream", ANSWER = "--use-fake-ui-for-media-stream";
const pretend = await browserType("chromium").launch({ args: [PRETEND, ANSWER] });
const refusing = await browserType("chromium").launch({ args: [PRETEND, `${ANSWER}=deny`] });
// No sound server to ask, so that a computer with a microphone has none either.
const without = await browserType("chromium").launch({ args: [ANSWER], env: { ...process.env, PULSE_SERVER: "/nowhere", ALSA_CONFIG_PATH: "/nowhere" } });
const desktop = { viewport: { width: 1280, height: 800 } };
const phone = { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true };
const failures = [];
const NOTES = [{ path: "Start.md", source: "# Start\n\nBefore.\n\nAfter.\n" }, { path: "Other.md", source: "# Other\n" }];

async function check(name, settings, run, { browser = pretend } = {}) {
  if (!name.includes(options.only)) return;
  const context = await browser.newContext({ ...settings, locale: "en-US" });
  // Nobody is asked for the microphone before a recording starts.
  await context.addInitScript(() => {
    window.asked = 0;
    const own = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (wanted) => { window.asked += 1; return own(wanted); };
  });
  const r = rig(name, context, await context.newPage(), !!settings.isMobile);
  try {
    await r.start(NOTES);
    await run(r);
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`FAIL ${name}: ${String(error.stack ?? error).split("\n").slice(0, 7).join(" | ")}`);
    await r.shot("failed").catch(() => undefined);
  } finally { await context.close(); }
}

function rig(name, context, first, small) {
  let page = first;
  const watch = () => { page.setDefaultTimeout(15_000); page.on("pageerror", (error) => failures.push(`${name}: ${error}`)); };
  watch();
  const r = {
    get page() { return page; },
    async load() { await page.goto(url); await page.waitForFunction(() => window.pkmSpike?.store); },
    async start(files) {
      await r.load();
      await page.evaluate(async (plan) => { for (const { path, source } of plan) await window.pkmSpike.store.put(path, new TextEncoder().encode(source)); }, files);
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike?.store);
    },
    /** The tab is gone without a word, as when the browser crashes; a new one is opened. */
    async crash() {
      const next = await context.newPage();
      const session = await context.newCDPSession(page);
      void session.send("Page.crash").catch(() => undefined);
      await page.waitForEvent("crash");
      page = next;
      watch();
      await r.load();
    },
    async open(path) {
      if (small) await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
      await page.locator(`nav[aria-label="Files"] button[title="${path}"]`).click();
      await page.locator(".ProseMirror").first().waitFor();
    },
    shot: (what) => page.screenshot({ path: join(evidence, `${name}-${what}.png`) }),
    async until(what, test) {
      for (let tries = 0; tries < 100; tries += 1) { if (await test()) return; await page.waitForTimeout(100); }
      assert.fail(what);
    },
    paths: () => page.evaluate(() => window.pkmSpike.store.list()),
    read: (path) => page.evaluate(async (at) => new TextDecoder().decode(await window.pkmSpike.store.readBytes(at) ?? new Uint8Array()), path),
    row: () => page.locator("[data-recording]"),
    phase: (phase) => page.locator(`[data-recording="${phase}"]`).waitFor(),
    seconds: async () => { const [minutes, seconds] = (await page.locator("[data-recording-time]").textContent()).split(":").map(Number); return minutes * 60 + seconds; },
    /** The loudest it showed within a second and a half: the beep is short. */
    level: () => page.evaluate(async () => {
      let most = 0;
      for (let tries = 0; tries < 30; tries += 1) {
        most = Math.max(most, Number(/scaleX\(([\d.]+)\)/.exec(document.querySelector("[data-recording-level]")?.style.transform ?? "")?.[1] ?? 0));
        await new Promise((done) => setTimeout(done, 50));
      }
      return most;
    }),
    sounds: async () => (await r.paths()).filter((path) => /^Attachments\/Recording \d{14}( \d+)?\.ogg$/.test(path)),
    /** Plays it in the app's own player; how long it is. */
    async plays() {
      const sound = page.locator("audio").first();
      await sound.waitFor({ state: "attached" });
      await page.locator(".sound-play").first().click();
      return sound.evaluate((player) => new Promise((done, fail) => {
        const late = setTimeout(() => fail(new Error(`does not play: ${player.error?.message ?? player.currentTime}`)), 8000);
        const look = () => { if (player.currentTime > 0.5) { clearTimeout(late); player.pause(); done(player.duration); } else setTimeout(look, 50); };
        look();
      }));
    },
    staged: () => page.evaluate(async () => {
      if (!(await indexedDB.databases()).some(({ name }) => name === "frostflake-recordings")) return 0;
      const db = await new Promise((done) => { const asking = indexedDB.open("frostflake-recordings"); asking.onsuccess = () => done(asking.result); });
      const count = await new Promise((done) => { const asking = db.transaction("pieces").objectStore("pieces").count(); asking.onsuccess = () => done(asking.result); });
      db.close();
      return count;
    }),
    async slash() {
      await page.locator(".ProseMirror p", { hasText: "Before." }).click();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("/record");
      await page.locator(".slash-menu, [role=listbox]").getByText("Record audio").waitFor();
    },
  };
  return r;
}

for (const colorScheme of ["light", "dark"]) await check(`note-desktop-${colorScheme}`, { ...desktop, colorScheme }, async (r) => {
  const { page } = r;
  await r.open("Start.md");
  await r.slash();
  await r.shot("menu");
  assert.equal(await page.evaluate(() => window.asked), 0, "the microphone is asked for only now");
  assert.equal(await r.staged(), 0);
  await page.keyboard.press("Enter");
  await r.phase("recording");
  assert.equal(await page.evaluate(() => window.asked), 1);
  // Writing goes on, and moves the place of the recording.
  await page.keyboard.type("Said aloud: ");
  assert.ok(await r.level() > 0.2, "the level moves");
  await r.until("two seconds", async () => await r.seconds() >= 2);
  await r.shot("recording");
  await page.locator("[data-recording-pause]").click();
  await r.phase("paused");
  const stood = await r.seconds();
  await page.waitForTimeout(1500);
  assert.equal(await r.seconds(), stood, "the time stands in a pause");
  await r.shot("paused");
  await page.locator("[data-recording-pause]").click();
  await r.until("it goes on", async () => await r.seconds() >= stood + 1);
  assert.ok(await r.staged() >= 2, "it is on the disk already");
  // It goes on while another note is read.
  await r.open("Other.md");
  await r.phase("recording");
  await r.open("Start.md");
  await page.locator("[data-recording-stop]").click();
  await r.until("the note has it", async () => (await r.read("Start.md")).includes("![[Attachments/Recording"));
  await r.until("the bar goes", async () => await page.locator("[data-recorder-bar]").count() === 0);
  const [sound] = await r.sounds();
  assert.ok((await r.read("Start.md")).includes(`![[${sound}]]`));
  assert.equal(await r.staged(), 0, "nothing stays behind");
  const length = await r.plays();
  assert.ok(length > 2.5 && length < 20, `its length is known: ${length}`);
  await r.shot("note");
  // The place for writing down what is said is not shown while nothing can do it.
  await page.locator(".sound-row").first().hover();
  await page.locator(".sound-row .embed-more").click();
  await page.locator('[data-menu-item="speed"]').waitFor();
  await r.shot("player-menu");
  assert.equal(await page.getByText("Write down what is said").count(), 0);
});

await check("place-in-the-note", desktop, async (r) => {
  const { page } = r;
  await r.open("Start.md");
  await r.slash();
  await page.keyboard.press("Enter");
  await r.phase("recording");
  await page.keyboard.type("Said aloud: ");
  await page.waitForTimeout(1500);
  await page.locator("[data-recording-stop]").click();
  await r.until("the note has it", async () => (await r.read("Start.md")).includes("![[Attachments/Recording"));
  const [sound] = await r.sounds();
  const source = await r.read("Start.md");
  assert.ok(source.startsWith("# Start\n\nBefore.\n\n") && source.endsWith("\n\nAfter.\n"), source);
  assert.ok(source.indexOf(sound) > source.indexOf("Before.") && source.indexOf(sound) < source.indexOf("After."), source);
});

await check("no-length-at-first", desktop, async (r) => {
  // WebKitGTK on a busy computer: 0 again and again, then the length. Here it is 0 six times in a row.
  await r.page.evaluate(() => {
    const { get } = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "duration"), { load } = HTMLMediaElement.prototype, loads = new WeakMap();
    HTMLMediaElement.prototype.load = function () { loads.set(this, (loads.get(this) ?? 0) + 1); load.call(this); };
    Object.defineProperty(HTMLMediaElement.prototype, "duration", { configurable: true, get() { return (loads.get(this) ?? 0) < 6 ? 0 : get.call(this); } });
  });
  await r.open("Start.md");
  await r.slash();
  await r.page.keyboard.press("Enter");
  await r.phase("recording");
  await r.until("two seconds", async () => await r.seconds() >= 2);
  await r.page.locator("[data-recording-stop]").click();
  await r.page.locator(".sound-time").waitFor();
  await r.until("the player knows the length", async () => /\/ 0:0[1-9]/.test(await r.page.locator(".sound-time").textContent()));
});

await check("loaded-when-needed", desktop, async (r) => {
  // A page that only reads must not depend on the recorder: when its files do not load, the editor goes with them.
  const loaded = () => r.page.evaluate(() => performance.getEntriesByType("resource").filter((entry) => /\/recorder-bar-/.test(entry.name)).length);
  await r.open("Start.md");
  await r.page.waitForTimeout(1500);
  assert.equal(await loaded(), 0, "nobody records yet");
  await r.slash();
  await r.page.keyboard.press("Enter");
  await r.phase("recording");
  assert.ok(await loaded() > 0);
});

await check("crash", desktop, async (r) => {
  await r.open("Start.md");
  await r.slash();
  await r.page.keyboard.press("Enter");
  await r.phase("recording");
  await r.until("five seconds", async () => await r.seconds() >= 5);
  await r.crash();
  await r.page.locator("[data-recording-left]").waitFor();
  assert.equal((await r.sounds()).length, 0, "nobody saved it yet");
  await r.shot("left");
  await r.page.locator("[data-left-keep]").click();
  await r.until("the note has it", async () => (await r.read("Start.md")).includes("![[Attachments/Recording"));
  assert.equal(await r.staged(), 0);
  await r.open("Start.md");
  const length = await r.plays();
  assert.ok(length > 2.9, `at most two seconds are lost: ${length}`);
  await r.page.reload();
  await r.page.waitForFunction(() => window.pkmSpike?.store);
  await r.page.waitForTimeout(1000);
  assert.equal(await r.page.locator("[data-recording-left]").count(), 0, "it is offered once");
});

await check("cancel", desktop, async (r) => {
  const { page } = r;
  await r.open("Start.md");
  await r.slash();
  await page.keyboard.press("Enter");
  await r.until("four seconds", async () => await r.row().count() > 0 && await page.locator("[data-recording-time]").count() > 0 && await r.seconds() >= 4);
  await page.locator("[data-recording-cancel]").click();
  await r.shot("ask");
  await page.locator("[data-recording-keep]").click();
  await r.phase("recording");
  await page.locator("[data-recording-cancel]").click();
  await page.locator("[data-recording-delete]").click();
  await r.until("the bar goes", async () => await r.row().count() === 0);
  await r.until("nothing is kept", async () => await r.staged() === 0);
  assert.equal((await r.sounds()).length, 0);
  assert.ok(!(await r.read("Start.md")).includes("Recording"));
});

await check("new-menu", desktop, async (r) => {
  const { page } = r;
  await page.locator('nav[aria-label="Files"]').waitFor();
  await page.getByRole("button", { name: "Choose what to create" }).click();
  await page.getByRole("menuitem", { name: "Record audio" }).waitFor();
  await r.shot("menu");
  await page.keyboard.press("Escape");
  await page.locator("[data-explorer-new]").click();
  await page.getByRole("menuitem", { name: "Record audio" }).click();
  await r.phase("recording");
  await page.waitForTimeout(1500);
  await page.locator("[data-recording-stop]").click();
  await r.until("the file is there", async () => (await r.sounds()).length === 1);
  assert.ok(await r.plays() > 0.5);
  await r.shot("file");
});

for (const [kind, settings] of [["desktop", desktop], ["phone", phone]]) await check(`capture-${kind}`, { ...settings, colorScheme: kind === "phone" ? "dark" : "light" }, async (r) => {
  const { page } = r;
  if (kind === "phone") await page.locator(".phone-add").click();
  else {
    await page.locator('nav[aria-label="Files"] button[title="Start.md"]').waitFor();
    await page.keyboard.press("Control+K");
    await page.getByRole("dialog").getByRole("combobox").or(page.getByRole("dialog").getByRole("textbox")).first().fill("Capture to Inbox");
    await page.getByRole("dialog").getByText("Capture to Inbox…").first().click();
  }
  await page.locator("[data-capture-record]").click();
  await r.phase("recording");
  await page.waitForTimeout(1500);
  await r.shot("recording");
  await page.locator("[data-recording-stop]").click();
  await r.phase("ready");
  assert.equal((await r.sounds()).length, 0, "it waits for the capture");
  await r.shot("ready");
  await page.getByRole("button", { name: kind === "phone" ? /^Save/ : "Capture", exact: kind !== "phone" }).last().click();
  await r.until("the capture has it", async () => {
    const inbox = (await r.paths()).filter((path) => path.startsWith("Inbox/"));
    return inbox.length === 1 && (await r.read(inbox[0])).includes("![[Attachments/Recording");
  });
  assert.equal(await r.staged(), 0);
});

for (const [kind, settings] of [["desktop", { ...desktop, colorScheme: "light" }], ["phone", { ...phone, colorScheme: "dark" }]]) await check(`inbox-${kind}`, settings, async (r) => {
  const { page } = r;
  if (kind === "phone") await page.getByRole("button", { name: /^Inbox/ }).first().click();
  else await page.locator(".sidebar-shortcuts").getByRole("button", { name: /^Inbox/ }).click();
  const button = page.locator("[data-inbox-record]");
  await button.waitFor();
  await r.shot("button");
  assert.equal(await page.evaluate(() => window.asked), 0);
  await button.click();
  await r.phase("recording");
  await page.waitForTimeout(1500);
  await r.shot("recording");
  await page.locator("[data-recording-stop]").click();
  await r.until("the Inbox has it", async () => {
    const inbox = (await r.paths()).filter((path) => path.startsWith("Inbox/"));
    return inbox.length === 1 && (await r.read(inbox[0])).includes("![[Attachments/Recording");
  });
  await page.locator(".inbox-list").getByText(/^Recording/).first().waitFor();
  await page.waitForTimeout(600);
  await r.shot("item");
});

for (const [kind, settings] of [["desktop", { ...desktop, colorScheme: "dark" }], ["phone", { ...phone, colorScheme: "light" }]]) await check(`everywhere-${kind}`, settings, async (r) => {
  const { page } = r;
  const small = kind === "phone", button = (name) => page.getByRole("button", { name }).first();
  const main = (name) => page.getByRole("navigation", { name: "Main" }).getByRole("button", { name }).click();
  /** The bar is whole, on top, and goes on counting. */
  const there = async (where) => {
    await page.waitForTimeout(700);
    await r.shot(where);
    const covered = await page.evaluate(() => ["[data-recording-time]", "[data-recording-pause]", "[data-recording-stop]"].filter((one) => {
      const node = document.querySelector(one), box = node?.getBoundingClientRect();
      return !box || !node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }));
    assert.deepEqual(covered, [], `${where}: not seen or covered`);
  };
  if (small) await button(/^Inbox/).click(); else await page.locator(".sidebar-shortcuts").getByRole("button", { name: /^Inbox/ }).click();
  await page.locator("[data-inbox-record]").click();
  await r.phase("recording");
  await there("inbox");
  for (const where of small ? ["Tasks", "Daily", "Explorer"] : ["Tasks", "Daily", "Trash"]) {
    if (small) await main(where); else await page.locator(".sidebar-shortcuts").getByRole("button", { name: new RegExp(`^${where}`) }).click();
    await there(where.toLowerCase());
  }
  for (const note of ["Start.md", "Other.md"]) {
    // An open note has the phone's whole height; Back leads to the files.
    if (small && note === "Other.md") await page.goBack();
    await r.open(note); 
    await there(note.replace(".md", "").toLowerCase());
  }
  const at = await r.seconds();
  await page.locator("[data-recording-pause]").click();
  await r.phase("paused");
  await page.locator("[data-recording-stop]").click();
  await r.until("the Inbox has it", async () => (await r.paths()).some((path) => path.startsWith("Inbox/")));
  assert.ok(at >= 3, `${at} s: it went on all the way`);
});

for (const colorScheme of ["light", "dark"]) await check(`note-phone-${colorScheme}`, { ...phone, colorScheme }, async (r) => {
  const { page } = r;
  await r.open("Start.md");
  await page.locator(".ProseMirror p", { hasText: "Before." }).tap();
  await page.locator(".phone-tools").getByRole("button", { name: "Insert", exact: true }).tap();
  await r.shot("menu");
  await page.getByText("Record audio", { exact: true }).tap();
  await r.phase("recording");
  await page.waitForTimeout(2000);
  await r.shot("recording");
  const box = await page.locator("[data-recorder-bar]").boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 412, JSON.stringify(box));
  await page.locator("[data-recording-stop]").tap();
  await r.until("the note has it", async () => (await r.read("Start.md")).includes("![[Attachments/Recording"));
  assert.ok(await r.plays() > 1);
  await r.shot("note");
});

await check("no-microphone", desktop, async (r) => {
  await r.open("Start.md");
  await r.slash();
  await r.page.keyboard.press("Enter");
  await r.page.getByRole("alert").getByText("No microphone was found").waitFor();
  await r.shot("said");
  assert.equal(await r.staged(), 0);
  await r.page.locator("[data-recording-cancel]").click();
  await r.until("the bar goes", async () => await r.row().count() === 0);
}, { browser: without });

await check("refused", { ...phone, colorScheme: "dark" }, async (r) => {
  await r.open("Start.md");
  await r.page.locator(".ProseMirror p", { hasText: "Before." }).tap();
  await r.page.locator(".phone-tools").getByRole("button", { name: "Insert", exact: true }).tap();
  await r.page.getByText("Record audio", { exact: true }).tap();
  await r.page.getByRole("alert").getByText("may not use the microphone").waitFor();
  await r.shot("said");
}, { browser: refusing });

await pretend.close();
await refusing.close();
await without.close();
await close();
if (failures.length) { console.error(`${failures.length} failed:\n${failures.join("\n")}`); process.exit(1); }
console.log("Recording: all passed.");
