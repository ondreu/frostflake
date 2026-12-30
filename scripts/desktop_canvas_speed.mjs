#!/usr/bin/env node
// How fast a canvas moves in the real desktop window: frames per second and the
// longest frames of a pan, a zoom and a card being dragged, on a small board
// and one with 1,000 cards, without and with two web pages and two videos, one
// of them playing. For comparing two builds on one machine; it judges nothing.
//
//   tauri-driver &
//   node scripts/desktop_canvas_speed.mjs PKM_DESKTOP [--boards=small,small-live,large,large-live]
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openApp, pause } from "./desktop_driver.mjs";
import { writeLargeVideo } from "./large_media.mjs";
import { openScreen } from "./x_screen.mjs";

const [binary] = process.argv.slice(2).filter((word) => !word.startsWith("--")).map((path) => resolve(path));
assert.ok(binary, "usage: desktop_canvas_speed.mjs PKM_DESKTOP [--boards=…]");
const boards = (process.argv.find((word) => word.startsWith("--boards="))?.slice(9) ?? "small,small-live,large,large-live").split(",");
const server = createServer((request, response) => response.writeHead(200, { "content-type": "text/html" })
  .end("<!doctype html><title>Page</title><body style='background:#264;color:#fff;font:14px sans-serif'><h1>Synthetic page</h1><p>Words on it.</p>"));
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const board = (cards, live) => {
  const across = Math.ceil(Math.sqrt(cards * 1.5));
  const nodes = Array.from({ length: cards }, (_, at) => {
    const place = { id: `n${at}`, x: (at % across) * 300, y: Math.floor(at / across) * 220, width: 240, height: 160 };
    return at % 3 === 2 ? { ...place, type: "file", file: `p${at % 6}.svg` } : { ...place, type: "text", text: `# Card ${at}\n\nA few **words** on this card.\n\n- one\n- two` };
  });
  // In the middle, where the board is looked at.
  const middle = Math.floor(cards / across / 2) * across + Math.floor(across / 2);
  if (live) [["file", { file: "Film.webm" }], ["link", { url: `${origin}/a` }], ["file", { file: "Film.webm" }], ["link", { url: `${origin}/b` }]].forEach(([type, rest], at) => {
    const index = middle - 1 + (at % 2) + (at > 1 ? across : 0);
    const { id, x, y, width, height } = nodes[index];
    nodes[index] = { id, x, y, width, height, type, ...rest };
  });
  return { middle: nodes[middle], text: JSON.stringify({ nodes, edges: nodes.slice(1).filter((_, at) => at % 3 === 0).map(({ id }, at) => ({ id: `e${at}`, fromNode: `n${at * 3}`, toNode: id })) }) };
};
const all = { small: board(15, false), "small-live": board(15, true), large: board(1000, false), "large-live": board(1000, true) };

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-canvas-speed-"));
const vault = join(workspace, "vault");
let [app, screen] = [];
try {
  await mkdir(vault);
  await writeLargeVideo(join(vault, "Film.webm"), { seconds: 600, frame: 8000 });
  for (const at of [2, 5]) await writeFile(join(vault, `p${at}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="440"><rect width="640" height="440" fill="hsl(${at * 30} 50% 60%)"/></svg>`);
  for (const name of boards) await writeFile(join(vault, `${name}.canvas`), all[name].text);
  screen = await openScreen();
  app = await openApp(binary, workspace, vault, { write: true });
  await screen.fit(0, 0, 1280, 900);
  await pause(1500);
  const report = {};
  for (const name of boards) {
    await app.open(`${name}.canvas`);
    await app.until(`return document.querySelector(".note-header, .canvas-frame") && document.querySelectorAll(".canvas-node").length === arguments[0]`, JSON.parse(all[name].text).nodes.length);
    if (name.endsWith("live")) await pause(1000);
    await pause(1500);
    // To 60%, at the pages and videos.
    await app.run(`
      const board = document.querySelector(".canvas-frame"), frame = board.getBoundingClientRect();
      const card = document.querySelector('.canvas-node[data-id="' + arguments[0] + '"]');
      const wheel = (more) => board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: frame.left + frame.width / 2, clientY: frame.top + frame.height / 2, ...more }));
      const box = card.getBoundingClientRect();
      wheel({ deltaX: box.left - frame.left - frame.width / 2, deltaY: box.top - frame.top - frame.height / 2 });
      const all = -Math.log(0.6 / (box.width / 240)) * 100, steps = Math.ceil(Math.abs(all) / 19);
      for (let i = 0; i < steps; i++) wheel({ ctrlKey: true, deltaY: all / steps });
    `, all[name].middle.id);
    await pause(1500);
    if (name.endsWith("live")) { await app.run(`document.querySelector("video.att-media")?.play()`); await pause(500); }
    report[name] = {};
    for (const gesture of ["pan", "zoom", "drag"]) {
      await app.run(`
        const [gesture] = arguments;
        window.__times = null;
        const board = document.querySelector(".canvas-frame"), frame = board.getBoundingClientRect();
        const center = { clientX: frame.left + frame.width / 2, clientY: frame.top + frame.height / 2 };
        const wheel = (more) => board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ...center, ...more }));
        const card = [...document.querySelectorAll(".canvas-node.text")].find((node) => { const box = node.getBoundingClientRect(); const at = [box.left + 12, box.top + 12]; return at[0] > frame.left + 70 && at[1] > frame.top + 30 && at[0] < frame.right - 130 && at[1] < frame.bottom - 120 && node.contains(document.elementFromPoint(...at)); });
        const box = card?.getBoundingClientRect();
        const press = (type, dx) => (type === "pointerdown" ? card : board).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true,
          button: type === "pointermove" ? -1 : 0, buttons: type === "pointerup" ? 0 : 1, clientX: box.left + 12 + dx, clientY: box.top + 12 + dx / 3 }));
        if (gesture === "drag") press("pointerdown", 0);
        const times = [];
        const step = (now) => {
          times.push(now);
          const at = times.length;
          if (at > 90) { if (gesture === "drag") press("pointerup", 0); window.__times = times; return; }
          if (gesture === "pan") wheel({ deltaX: Math.cos(at / 12) * 14, deltaY: Math.sin(at / 12) * 9 });
          else if (gesture === "zoom") wheel({ ctrlKey: true, deltaY: Math.cos(at / 14) * 4 });
          else press("pointermove", Math.sin(at / 12) * 60);
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      `, gesture);
      // Asked for now and then: on a slow machine a gesture takes longer than the driver waits.
      let times = null;
      for (const end = Date.now() + 150_000; !times && Date.now() < end;) { await pause(500); times = await app.run("return window.__times"); }
      assert.ok(times, `${name}: ${gesture} came to its end`);
      const gaps = times.slice(1).map((time, at) => time - times[at]).sort((a, b) => a - b);
      report[name][gesture] = { fps: Math.round(1000 * gaps.length / (times.at(-1) - times[0])), p95: Math.round(gaps[Math.floor(gaps.length * 0.95)]), longest: Math.round(gaps.at(-1)) };
      await pause(700);
    }
    console.log(name, JSON.stringify(report[name]));
  }
} finally {
  await app?.close();
  screen?.close();
  server.closeAllConnections();
  server.close();
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
