#!/usr/bin/env node
// Sound and video in the built web app: a synthetic video over 2 GB in the
// browser's own folder, which is read as a picked folder is, plays in a note,
// on a canvas and in its tab and is sought to near its end, and nothing ever
// reads the whole of it. Closing it lets go of its address.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_media_probe.mjs
import assert from "node:assert/strict";
import { root, serve } from "./block_editor_rig.mjs";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { largeVideo } from "./large_media.mjs";

const dist = process.env.FROSTFLAKE_TEST_DIST;
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const server = await serve(dist || undefined);
// A profile on the disk: one in memory has no room for the file.
const profile = await mkdtemp(join(tmpdir(), "pkm-web-media-"));
const context = await chromium.launchPersistentContext(profile, { headless: true, viewport: { width: 1280, height: 900 } });
const failures = [];
try {
  // What reads a file into memory, and how much of it.
  await context.addInitScript(() => {
    window.__read = 0;
    for (const how of ["arrayBuffer", "text", "bytes"]) {
      const real = Blob.prototype[how];
      if (real) Blob.prototype[how] = function read() { window.__read = Math.max(window.__read, this.size); return real.call(this); };
    }
    window.__open = new Set();
    const [create, revoke] = [URL.createObjectURL, URL.revokeObjectURL];
    URL.createObjectURL = (blob) => { const url = create.call(URL, blob); window.__open.add(url); return url; };
    URL.revokeObjectURL = (url) => { window.__open.delete(url); revoke.call(URL, url); };
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => failures.push(error.message));
  await page.goto(server.url);
  await page.waitForFunction(() => window.pkmSpike);
  const film = largeVideo();
  assert.ok(film.size > 2 ** 31);
  await page.evaluate(async ({ size, parts, board }) => {
    const put = (path, text) => window.pkmSpike.store.put(path, new TextEncoder().encode(text));
    await put("Film.md", "![[Film.webm]]\n");
    await put("Start.md", "Synthetic note.\n");
    await put("Board.canvas", board);
    await put("Film.webm", "x");
    // The file the app just made, filled in place: 2.4 GB would not go through the page as one piece.
    const find = async (folder) => {
      for await (const [name, handle] of folder.entries()) {
        if (name === "Film.webm" && handle.kind === "file") return handle;
        const inside = handle.kind === "directory" && await find(handle);
        if (inside) return inside;
      }
      return null;
    };
    const writer = await (await find(await navigator.storage.getDirectory())).createWritable();
    await writer.truncate(size);
    for (const { position, data } of parts) await writer.write({ type: "write", position, data: Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0)) });
    await writer.close();
  }, { size: film.size, parts: film.parts.map(({ position, data }) => ({ position, data: data.toString("base64") })),
    board: JSON.stringify({ nodes: [{ id: "v", type: "file", file: "Film.webm", x: 0, y: 0, width: 400, height: 300 }], edges: [] }) });
  await page.reload();
  const open = (path) => page.locator(`nav[aria-label="Files"] button[title="${path}"]`).click();
  await page.locator('nav[aria-label="Files"] button[title="Film.md"]').waitFor();
  for (const [path, where] of [["Film.md", "a note"], ["Board.canvas", "a canvas"], ["Film.webm", "its tab"]]) {
    // The player of the one before has gone, so that the new one is found.
    await open("Start.md");
    await page.waitForFunction(() => !document.querySelector("video"));
    await open(path);
    const video = page.locator(path === "Film.webm" ? ".attachment-media video.att-media" : "video.att-media");
    await video.waitFor();
    for (const from of [225, 20]) {
      const played = await video.evaluate((player, from) => new Promise((done) => {
        const fail = setTimeout(() => done({ error: player.error?.message ?? "slow", at: player.currentTime, ready: player.readyState }), 20000);
        const go = () => {
          player.addEventListener("seeked", () => {
            player.muted = true;
            player.addEventListener("timeupdate", function look() {
              if (player.currentTime < from + 0.8) return;
              player.removeEventListener("timeupdate", look);
              player.pause(); clearTimeout(fail);
              done({ at: player.currentTime, width: player.videoWidth });
            });
            player.play().catch((error) => done({ error: String(error) }));
          }, { once: true });
          player.currentTime = from;
        };
        if (player.readyState) go(); else player.addEventListener("loadedmetadata", go, { once: true });
      }), from);
      assert.ok(!played.error && played.width === 640, `plays in ${where} from ${from} s: ${JSON.stringify(played)}`);
    }
    const read = await page.evaluate(() => window.__read);
    assert.ok(read < 2 ** 20, `${where}: ${read} bytes were read at once`);
    console.log(`PASS ${where}: played from 225 s and from 20 s; the largest piece the app read is ${read} bytes`);
  }
  await open("Start.md");
  await page.waitForFunction(() => !document.querySelector("video") && window.__open.size === 0);
  console.log("PASS closed, no file is held");
  assert.deepEqual(failures, []);
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  await server.close();
}
