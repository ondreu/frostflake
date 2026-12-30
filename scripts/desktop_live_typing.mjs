#!/usr/bin/env node
// Two real desktop apps with the same note open, syncing directly: what is
// typed in one must show in the other within two seconds, the caret there
// must stay, and writing at once in different places must never show a
// conflict or lose a character. A round is 30 seconds, as in the app.
//
//   npm --prefix apps/desktop run build
//   cargo build --locked --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml
//   cargo build --locked -p pkm-mesh-native
//   tauri-driver &   # listens on 127.0.0.1:4444
//   node scripts/desktop_live_typing.mjs apps/desktop/src-tauri/target/debug/pkm-desktop target/debug
//
// MEASURE_ONLY=1 prints what it finds and never fails, for a build to compare with.
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [desktopBinary, binaries] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary && binaries, "usage: desktop_live_typing.mjs PKM_DESKTOP BINARY_DIR");
const mesh = join(binaries, "pkm-mesh");
const measureOnly = process.env.MEASURE_ONLY === "1";
const NOTE = "Plan.md";
const TEXT = "# Plan\n\nAnna writes here.\n\nThe middle stays as it is.\n\nBen writes here.\n";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

const failures = [];
function check(holds, message) {
  console.log(`${holds ? "ok  " : "FAIL"} ${message}`);
  if (!holds) failures.push(message);
}

class Window {
  constructor(url, id) { this.url = url; this.id = id; }
  async call(method, path, body) {
    const response = await fetch(`${this.url}/session/${this.id}${path}`, {
      method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    });
    const { value } = await response.json();
    if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
    return value;
  }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  async css(selector) { return (await this.call("POST", "/element", { using: "css selector", value: selector }))[ELEMENT]; }
  async until(what, script, ...args) {
    const started = Date.now();
    for (;;) {
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return Date.now() - started;
      if (Date.now() - started > 45_000) throw new Error(`waited for ${what}; page: ${(await this.text()).slice(0, 600)}`);
      await wait(40);
    }
  }
  text() { return this.run("return document.querySelector('.preview .ProseMirror')?.innerText ?? document.body.innerText"); }
  /** Puts the caret at the end of the paragraph that starts with `start`. */
  async caret(start) {
    await this.run(ARRIVE);
    await this.run(`document.querySelector(".preview .ProseMirror").focus();
      const p = [...document.querySelectorAll(".preview .unit[data-unit='paragraph'] p")].find((p) => p.textContent.startsWith(arguments[0]));
      getSelection().collapse(p, p.childNodes.length); return true`, start);
    await this.until("the caret", "return document.activeElement?.closest(\"[aria-label='Note text']\") != null");
  }
  /** The paragraph the caret is in, and the text before the caret there. */
  where() {
    return this.run(`const { anchorNode, anchorOffset } = getSelection();
      const p = (anchorNode?.nodeType === 1 ? anchorNode : anchorNode?.parentElement)?.closest("p");
      if (!p) return null;
      const range = document.createRange(); range.setStart(p, 0); range.setEnd(anchorNode, anchorOffset);
      return range.toString()`);
  }
  /** Types `text` a key at a time, as a quick writer does. */
  async write(text, pause = 90) {
    const field = await this.css(".preview .ProseMirror");
    for (const key of text) {
      const started = Date.now();
      await this.call("POST", `/element/${field}/value`, { text: key });
      await wait(Math.max(0, pause - (Date.now() - started)));
    }
  }
  /** Notes from now on every banner that says something about a conflict or lost text. */
  watch() {
    return this.run(`window.seenTrouble = [];
      const look = () => { for (const banner of document.querySelectorAll(".banner, [role=alert]")) {
        const text = banner.innerText.trim().slice(0, 160);
        if (text && !window.seenTrouble.includes(text)) window.seenTrouble.push(text);
      }
      const pill = document.querySelector('.sync-state')?.textContent ?? '';
      if (/conflict|review/i.test(pill) && !window.seenTrouble.includes(pill)) window.seenTrouble.push(pill); };
      new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true }); return true`);
  }
  trouble() { return this.run("return window.seenTrouble"); }
}

function runMesh(...args) {
  const options = typeof args[0] === "object" ? args.shift() : {};
  const result = spawnSync(mesh, args, { encoding: "utf8", ...options });
  assert.equal(result.status, 0, `pkm-mesh ${args[0]}: ${result.stderr}`);
}

async function pair(member, joiner, name) {
  const child = spawn(mesh, ["pair", "--state", member.state, "--vault", member.vault,
    "--listen", "127.0.0.1:0", "--allow-write", "--yes"], { stdio: ["ignore", "pipe", "ignore"] });
  const lines = [];
  await new Promise((done, fail) => {
    createInterface({ input: child.stdout }).on("line", (line) => { lines.push(line); if (/^listening on /.test(line)) done(); });
    child.once("exit", () => fail(new Error("pairing ended early")));
  });
  const value = (start) => lines.find((line) => line.startsWith(start)).slice(start.length);
  const ended = new Promise((done) => child.once("exit", done));
  runMesh({ input: `${value("pairing code: ")}\n` }, "join", "--state", joiner.state, "--vault", joiner.vault,
    "--peer", value("listening on "), "--name", name, "--allow-write", "--yes");
  await ended;
}

const freePort = () => new Promise((done) => {
  const server = createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => done(port)); });
});

const workspace = await mkdtemp(join(tmpdir(), "pkm-live-typing-"));
const sessions = [];
let secondDriver;
const drivers = [process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444", "http://127.0.0.1:4555"];

async function launch(device, url) {
  const wrapper = join(workspace, `${device.name}.sh`);
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_CONFIG_DIR='${join(workspace, device.name + "-config")}'\n`
    + `exec '${desktopBinary}' '${device.vault}' --allow-write --mesh '${device.settings}' 2>>'${join(workspace, device.name + ".log")}'\n`);
  await chmod(wrapper, 0o755);
  const response = await fetch(`${url}/session`, {
    method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({ capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } } }),
  });
  const { value } = await response.json();
  assert.ok(response.ok, JSON.stringify(value));
  const window = new Window(url, value.sessionId);
  sessions.push(window);
  await window.until("the explorer", `return [...document.querySelectorAll("nav[aria-label='Files'] button")].some((button) => button.title === '${NOTE}')`);
  await window.run(`[...document.querySelectorAll("nav[aria-label='Files'] button")].find((button) => button.title === '${NOTE}').click()`);
  await window.until("the note", "return document.querySelector('.preview .ProseMirror')?.textContent.includes('Ben writes here.')");
  return window;
}

const onDisk = (device) => readFile(join(device.vault, NOTE), "utf8");

try {
  const device = async (name) => {
    const made = { name, state: join(workspace, `${name}.mesh`), vault: join(workspace, name), settings: join(workspace, `${name}.json`), port: await freePort() };
    await mkdir(made.state, { mode: 0o700 });
    await mkdir(made.vault);
    return made;
  };
  const [one, two] = [await device("one"), await device("two")];
  await writeFile(join(one.vault, NOTE), TEXT);
  await writeFile(join(two.vault, NOTE), TEXT);
  runMesh("create", "--state", one.state, "--name", "One", "--kit-file", join(workspace, "kit"));
  await pair(one, two, "Two");
  for (const [mine, other] of [[one, two], [two, one]]) {
    await writeFile(mine.settings, JSON.stringify({ state: mine.state, listen: `127.0.0.1:${mine.port}`, peers: [`127.0.0.1:${other.port}`], interval: 30 }), { mode: 0o600 });
  }
  secondDriver = spawn("tauri-driver", ["--port", "4555", "--native-port", "4556"], { detached: true, stdio: "ignore" });
  await wait(1500);
  const anna = await launch(one, drivers[0]);
  const ben = await launch(two, drivers[1]);
  await wait(3000);
  await anna.watch();
  await ben.watch();

  // 1. Anna writes sentences; Ben only has the note open, with his caret in it.
  await ben.caret("Ben writes");
  await anna.caret("Anna writes");
  const delays = [];
  for (const sentence of [" The pump is checked.", " The seals are next.", " Then we call the shop."]) {
    await anna.write(sentence);
    delays.push(await ben.until(`"${sentence}"`, "return document.querySelector('.preview .ProseMirror').textContent.includes(arguments[0])", sentence));
  }
  console.log(`     from the last key to the other screen: ${delays.join(", ")} ms`);
  check(Math.max(...delays) <= 2000, `a sentence shows on the other device within 2 s (slowest ${Math.max(...delays)} ms)`);

  // 2. The same while she does not pause: the text must come as it is written.
  const long = " And this goes on without any pause for quite a while, word after word after word.";
  let lag = null;
  const writing = anna.write(long).then(() => Date.now());
  const half = long.slice(0, 40);
  const seen = ben.until("half of it", "return document.querySelector('.preview .ProseMirror').textContent.includes(arguments[0])", half).then(() => Date.now());
  const [ended, shown] = await Promise.all([writing, seen]);
  lag = shown - ended;
  check(lag < 0, `text shows while the writer goes on (half of it ${lag < 0 ? `${-lag} ms before` : `${lag} ms after`} the last key)`);
  await ben.until("all of it", "return document.querySelector('.preview .ProseMirror').textContent.includes(arguments[0])", long);
  check(await ben.where() === "Ben writes here.", `the other device's caret stays (${JSON.stringify(await ben.where())})`);
  check(await onDisk(two) === await onDisk(one), "both files hold the same");
  for (const [window, name] of [[anna, "the writer"], [ben, "the reader"]]) {
    const trouble = await window.trouble();
    check(trouble.length === 0, `no conflict for ${name} when one person writes${trouble.length ? `: ${JSON.stringify(trouble)}` : ""}`);
    await window.run("window.seenTrouble = []");
  }

  // 3. One person goes on at the other device, in the very sentence just written.
  await wait(1500);
  await ben.caret("Anna writes");
  await ben.write(" Then the same person sits down here.");
  await wait(2500);
  await anna.caret("Anna writes");
  await anna.write(" And goes back.");
  await wait(2500);
  const [walked, there] = [await onDisk(one), await onDisk(two)];
  check(walked === there && walked.includes(`${long} Then the same person sits down here. And goes back.`),
    `one person changing devices goes on where they were (${JSON.stringify(there.split("\n")[2].slice(-90))})`);
  for (const [window, name] of [[anna, "the first device"], [ben, "the second device"]]) {
    const trouble = await window.trouble();
    check(trouble.length === 0, `no conflict on ${name} when one person changes devices${trouble.length ? `: ${JSON.stringify(trouble)}` : ""}`);
    await window.run("window.seenTrouble = []");
  }

  // 4. Both write at once, each in a paragraph of their own.
  await ben.caret("Ben writes");
  const [hers, his] = [" Anna goes on writing while Ben does the same down there.", " Ben is just as busy and never stops to look at the top."];
  await Promise.all([anna.write(hers), ben.write(his, 110)]);
  for (const window of [anna, ben]) {
    await window.until("both texts", "const text = document.querySelector('.preview .ProseMirror').textContent; return text.includes(arguments[0]) && text.includes(arguments[1])", hers, his)
      .catch((error) => check(false, String(error)));
  }
  await wait(3000);
  for (const [window, name] of [[anna, "Anna"], [ben, "Ben"]]) {
    const trouble = await window.trouble();
    check(trouble.length === 0, `no conflict for ${name} when both write${trouble.length ? `: ${JSON.stringify(trouble)}` : ""}`);
    await window.run("window.seenTrouble = []");
  }
  const at = await ben.where();
  check(at === `Ben writes here.${his}`, `Ben's caret stays behind his last word (${JSON.stringify(at)})`);

  // 5. Ben undoes his own writing, not hers.
  await ben.run("document.querySelector('.preview .ProseMirror').focus(); return true");
  await ben.call("POST", `/element/${await ben.css(".preview .ProseMirror")}/value`, { text: "\uE009z\uE000" });
  await wait(3000);
  const undone = await onDisk(two);
  check(undone.includes(hers) && !undone.includes(his), "Undo takes back Ben's own writing and leaves Anna's");

  // 6. Both write in one paragraph, in different sentences.
  const before = await onDisk(two);
  await anna.caret("The middle");
  await ben.run(`const p = [...document.querySelectorAll(".preview .unit[data-unit='paragraph'] p")].find((p) => p.textContent.startsWith("The middle"));
    document.querySelector(".preview .ProseMirror").focus(); getSelection().collapse(p.firstChild ?? p, 0); return true`);
  await Promise.all([anna.write(" Her end of the line."), ben.write("His start of the line. ", 110)]);
  await wait(4000);
  const [left, right] = [await onDisk(one), await onDisk(two)];
  check(left === right, "both files hold the same after writing in one paragraph");
  check(left.includes("His start of the line. The middle stays as it is. Her end of the line."), `one paragraph holds both (${JSON.stringify(left.split("\n")[4])}, before ${JSON.stringify(before.split("\n")[4])})`);
  for (const [window, name] of [[anna, "Anna"], [ben, "Ben"]]) {
    const trouble = await window.trouble();
    check(trouble.length === 0, `no conflict for ${name} in one paragraph${trouble.length ? `: ${JSON.stringify(trouble)}` : ""}`);
  }

  // 7. Words Ben has selected stay selected while Anna writes in that paragraph and above it.
  await ben.run(`document.querySelector(".preview .ProseMirror").focus();
    const p = [...document.querySelectorAll(".preview .unit[data-unit='paragraph'] p")].find((p) => p.textContent.includes("The middle stays"));
    const text = p.firstChild, at = text.data.indexOf("middle stays");
    getSelection().setBaseAndExtent(text, at, text, at + 12); return true`);
  await anna.caret("His start");
  await anna.write(" Written behind it.");
  await anna.caret("Anna writes");
  await anna.write(" Written above it.");
  await ben.until("both", "const text = document.querySelector('.preview .ProseMirror').textContent; return text.includes('Written behind it.') && text.includes('Written above it.')");
  const chosen = await ben.run("return getSelection().toString()");
  check(chosen === "middle stays", `the selection stays on its words (${JSON.stringify(chosen)})`);

  // 8. Both write at the very same place at once: wherever it ends up, no word is gone.
  await anna.caret("Ben writes");
  await ben.caret("Ben writes");
  const [mine, yours] = ["alpha bravo charlie delta echo", "one two three four five six"];
  await Promise.all([anna.write(` ${mine}`), ben.write(` ${yours}`, 110)]);
  await wait(4000);
  const everywhere = [await onDisk(one), await onDisk(two)];
  for (const window of [anna, ben]) everywhere.push(await window.run("return document.body.innerText"));
  for (const window of [anna, ben]) everywhere.push(await window.run("return JSON.stringify((await window.__TAURI_INTERNALS__.invoke('pending_conflicts').catch(() => [])) ?? [])").catch(() => ""));
  const gone = `${mine} ${yours}`.split(" ").filter((word) => !everywhere.some((text) => text.includes(word)));
  check(gone.length === 0, `no word is lost when both write at one place${gone.length ? `: ${gone.join(" ")} is gone from ${JSON.stringify(everywhere)}` : ` (${JSON.stringify(everywhere[1].split("\n").find((line) => line.includes("Ben writes")))})`}`);
} catch (error) {
  failures.push(String(error));
  console.log(`FAIL ${error.stack}`);
} finally {
  for (const window of sessions) await window.call("DELETE", "").catch(() => {});
  if (secondDriver) { try { process.kill(-secondDriver.pid, "SIGKILL"); } catch { /* already gone */ } }
  if (process.env.KEEP_LOGS) for (const name of ["one", "two"]) console.log((await readFile(join(workspace, `${name}.log`), "utf8").catch(() => "")).split("\n").slice(-Number(process.env.KEEP_LOGS)).join("\n"));
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
console.log(failures.length ? `${failures.length} checks failed` : "Live typing checks passed.");
process.exit(failures.length && !measureOnly ? 1 : 0);
