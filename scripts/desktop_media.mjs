#!/usr/bin/env node
// Sound and video of any size in the real desktop window: a video and a sound
// over 2 GB (synthetic, scripts/large_media.mjs) play in a note, on a canvas and
// in a file tab, and are sought to near their end, while the app's memory and
// what WebKit writes on the disk stay small. The address a file plays from
// answers nobody else and ends when the file is closed. What the system cannot
// decode names the reason and offers another app.
//
//   tauri-driver &
//   node scripts/desktop_media.mjs apps/desktop/src-tauri/target/debug/pkm-desktop
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openApp, pause } from "./desktop_driver.mjs";
import { writeLargeSound, writeLargeVideo } from "./large_media.mjs";

const [binary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(binary, "usage: desktop_media.mjs PKM_DESKTOP");
/** More than this, in MB, over what the app held before is a file that is read into memory. */
const ALLOWED = 500;
const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-media-"));
const vault = join(workspace, "vault");
let app;
try {
  await mkdir(vault);
  const video = await writeLargeVideo(join(vault, "Long film.webm"));
  const sound = await writeLargeSound(join(vault, "Long tape.wav"));
  assert.ok(video > 2 ** 31 && sound > 2 ** 31, `${video} and ${sound} bytes`);
  // A picture in a codec nobody has, next to a header that is well formed.
  const strange = Buffer.alloc(4096);
  strange.write("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2", 0, "latin1");
  strange.write("hvc1", 200, "latin1");
  await writeFile(join(vault, "Broken.mp4"), strange);
  await writeFile(join(vault, "Broken.ogg"), Buffer.concat([Buffer.from("OggS"), Buffer.alloc(2000, 7)]));
  await writeFile(join(vault, "Start.md"), "Synthetic note.\n");
  await writeFile(join(vault, "Film.md"), "Before\n\n![[Long film.webm]]\n\n![[Long tape.wav]]\n\nAfter\n");
  await writeFile(join(vault, "Broken.md"), "![[Broken.mp4]]\n\n![[Broken.ogg]]\n");
  await writeFile(join(vault, "Board.canvas"), JSON.stringify({ nodes: [
    { id: "v", type: "file", file: "Long film.webm", x: 0, y: 0, width: 400, height: 300 },
    { id: "s", type: "file", file: "Long tape.wav", x: 460, y: 0, width: 400, height: 120 },
  ], edges: [] }));

  app = await openApp(binary, workspace, vault);
  await app.open("Start.md");
  await pause(1500);
  const rest = await app.held();
  const report = { video, sound, rest };
  /** Plays `time` ms of what `selector` finds from `from` seconds. */
  const play = async (selector, from, time) => {
    await app.until(`const player = document.querySelector(arguments[0]); return player && player.readyState >= 1`, selector);
    const played = await app.runAsync(`
      const [selector, from, time, done] = arguments;
      const player = document.querySelector(selector);
      const fail = setTimeout(() => done({ error: "slow", ready: player.readyState, at: player.currentTime }), 15000);
      // With its sound on (there is none): WebKit holds a silent video that a script started.
      player.addEventListener("seeked", async () => {
        const began = player.currentTime;
        // Not waited for: WebKit answers late for a sound that was sought while it came in, and plays it all the same.
        player.play().catch((error) => done({ error: String(error) }));
        // As long as it takes on a busy machine; \`fail\` ends the wait.
        const look = setInterval(() => {
          if (player.currentTime - began < time / 1000 && !player.error) return;
          clearInterval(look); clearTimeout(fail); player.pause();
          done({ began, went: player.currentTime - began, duration: player.duration, width: player.videoWidth, error: player.error?.message ?? null });
        }, 50);
      }, { once: true });
      player.currentTime = from;
    `, selector, from, time);
    assert.ok(!played.error && Math.abs(played.began - from) < 2 && played.went >= time / 1000, `${selector} plays from ${from} s: ${JSON.stringify(played)}`);
    return played;
  };
  const small = async (where) => {
    const held = await app.held();
    report[where] = held;
    console.log(where, JSON.stringify(held));
    assert.ok(held.memory - rest.memory < ALLOWED, `${where}: ${held.memory} MB of memory, ${rest.memory} MB at rest`);
    assert.ok(held.hidden < ALLOWED, `${where}: WebKit wrote ${held.hidden} MB to the disk`);
  };

  // 1. In a note: the start, a place beyond 2 GB, and back.
  await app.open("Film.md");
  for (const from of [1, 225, 40]) assert.equal((await play("video.att-media", from, 1500)).width, 640);
  await small("video in a note");
  for (const from of [5, 11_000]) await play("audio.att-media", from, 1000);
  await small("sound in a note");

  // 2. Its address: only this file, only for the app's own player, and only while it is open.
  const address = await app.run(`return document.querySelector("video.att-media").src`);
  assert.match(address, /^http:\/\/127\.0\.0\.1:\d+\/media\/[0-9a-f]{64}$/);
  const ask = async (url, headers = {}) => (await fetch(url, { headers: { Range: "bytes=0-9", ...headers } })).status;
  assert.equal(await ask(address), 206);
  assert.equal(await ask(address, { Origin: "https://example.com" }), 404, "a page on the web");
  assert.equal(await ask(address, { Origin: "null" }), 404, "an artifact or a sandboxed frame");
  assert.equal(await ask(`${address}/../Start.md`), 404);
  assert.equal(await ask(new URL("/", address)), 404);
  const second = await app.run(`return document.querySelector("audio.att-media").src`);
  assert.notEqual(second, address, "each file has its own address");
  await app.open("Start.md");
  await app.until(`return !document.querySelector("video.att-media")`);
  for (let attempt = 0; attempt < 40 && await ask(address) !== 404; attempt++) await pause(50);
  assert.equal(await ask(address), 404, "a closed file has no address");
  assert.equal(await ask(second), 404);

  // 3. The same player on a canvas and in a tab of its own.
  await app.open("Board.canvas");
  await play("video.att-media", 220, 1500);
  await play("audio.att-media", 11_000, 1000);
  await small("canvas");
  await app.open("Long film.webm");
  await app.until(`return document.querySelector(".attachment-media video.att-media") !== null`);
  await play(".attachment-media video.att-media", 225, 1500);
  await small("video in its tab");
  await app.open("Long tape.wav");
  await app.until(`return document.querySelector(".attachment-media .sound-row audio") !== null`);
  await play(".attachment-media audio", 11_000, 1000);
  await small("sound in its tab");
  const open = await app.run(`return document.querySelector(".attachment-media audio").src`);
  await app.reload();
  assert.equal(await ask(open), 404, "loading the page again ends every address");

  // 4. What does not play says why and is still a file to open.
  await app.open("Broken.md");
  const said = await app.until(`
    const rows = [...document.querySelectorAll(".file-row")].filter((row) => !row.matches(".att-pending, .sound-row"));
    return rows.length === 2 && rows.map((row) => row.textContent);
  `);
  assert.match(said[0], /could not be played|Unsupported codec/);
  assert.match(said[1], /could not be played|Unsupported codec/);
  await app.open("Broken.mp4");
  await app.until(`return document.querySelector(".attachment-media [role=alert]")?.textContent && document.querySelector(".attachment-media button") !== null`);
  assert.deepEqual(await app.errors(), []);
  console.log(JSON.stringify({ ...report, said }, null, 2));
  console.log("desktop media: over 2 GB played and sought in a note, on a canvas and in a tab, passed.");
} finally {
  await app?.close();
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
