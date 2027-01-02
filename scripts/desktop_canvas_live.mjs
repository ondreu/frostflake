#!/usr/bin/env node
// A canvas with web pages and videos in the real desktop window. In WebKit
// anything with a layer of its own inside the board has all of it painted at
// 100% and enlarged. This compares what is really on the screen, not a picture
// WebDriver paints anew, with the same cards on a board without pages and
// videos, at 50, 100, 200 and 400%, at rest and while a video plays. Then the
// pages' and videos' place, corners and order, that they stay with the board
// as it moves, and that choosing, moving, resizing, connecting, Undo and the
// keys work and load no page again.
//
//   tauri-driver &
//   node scripts/desktop_canvas_live.mjs PKM_DESKTOP [--evidence=DIR] [--measure]
//
// --measure reports the differences without judging them, for comparing builds.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openApp, pause } from "./desktop_driver.mjs";
import { writeLargeVideo } from "./large_media.mjs";
import { openScreen, png } from "./x_screen.mjs";

const [binary] = process.argv.slice(2).filter((word) => !word.startsWith("--")).map((path) => resolve(path));
assert.ok(binary, "usage: desktop_canvas_live.mjs PKM_DESKTOP [--evidence=DIR] [--measure]");
const evidence = process.argv.find((word) => word.startsWith("--evidence="))?.slice(11);
const measuring = process.argv.includes("--measure");
const [RED, GREEN] = [[204, 0, 51], [0, 153, 68]];

const asked = {};
// A page with what gives a page layers of its own: it scrolls, and something in it moves.
const page = (color) => `<!doctype html><meta charset="utf-8"><title>Synthetic page</title><style>html{background:rgb(${color})}body{margin:0;height:3000px;color:#fff;font:14px sans-serif}
  ::-webkit-scrollbar{display:none} p{margin:30px} i{position:fixed;right:40px;top:80px;width:10px;height:10px;background:#fff;animation:a 1s infinite alternate}@keyframes a{to{transform:translateX(-20px)}}</style><p>Synthetic page with text</p><i></i>`;
const server = createServer((request, response) => {
  asked[request.url] = (asked[request.url] ?? 0) + 1;
  const color = { "/red.html": RED, "/green.html": GREEN }[request.url];
  if (color) response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(page(color));
  else response.writeHead(404).end();
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const words = "Small letters show at once whether a card is sharp.";
const plain = [
  { id: "g", type: "group", label: "Group", x: -20, y: -30, width: 150, height: 230 },
  { id: "a", type: "text", text: words, x: 0, y: 0, width: 110, height: 70 },
  { id: "b", type: "text", text: words, x: 0, y: 120, width: 110, height: 70, color: "4" },
];
const edges = [{ id: "e", fromNode: "a", fromSide: "bottom", toNode: "b", toSide: "top", label: "a line" }];
const live = [...plain,
  { id: "v", type: "file", file: "Film.webm", x: 150, y: -30, width: 180, height: 170 },
  { id: "p", type: "link", url: `${origin}/red.html`, x: 150, y: 160, width: 260, height: 200 },
  { id: "q", type: "link", url: `${origin}/green.html`, x: 360, y: -30, width: 240, height: 170 },
  { id: "w", type: "file", file: "Film.webm", x: 430, y: 160, width: 180, height: 170 },
  // Over a corner of the red page.
  { id: "c", type: "text", text: "Over it", x: 340, y: 300, width: 120, height: 90 },
];

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-canvas-live-"));
const vault = join(workspace, "vault");
if (evidence) await mkdir(evidence, { recursive: true });
let [app, screen] = [];
const failures = [];
const expect = (holds, message) => { if (!holds) { failures.push(message); console.log(`  NOT: ${message}`); } };
try {
  await mkdir(vault);
  await writeLargeVideo(join(vault, "Film.webm"), { seconds: 600, frame: 8000 });
  await writeFile(join(vault, "Plain.canvas"), JSON.stringify({ nodes: plain, edges }));
  await writeFile(join(vault, "Live.canvas"), JSON.stringify({ nodes: live, edges }));
  screen = await openScreen();
  app = await openApp(binary, workspace, vault, { settings: { mode: "light" }, write: true });
  await screen.fit(0, 0, 1280, 900);
  await app.until("return innerWidth === 1280 && innerHeight === 900");
  // Room for the board: the right panel closed.
  await app.run(`document.querySelector('aside.ctx.panel:not([hidden]) button[aria-label="Close context"]')?.click()`);
  await pause(600);
  const window = await app.run(`return { x: screenX, y: screenY, width: innerWidth, height: innerHeight, outer: outerWidth, ratio: devicePixelRatio }`);
  assert.equal(window.ratio, 1, "one screen pixel is one pixel of the page here");

  const scaleNow = `const board = document.querySelector(".canvas-frame"); const card = board?.querySelector('.canvas-node[data-id="a"]');
    const scale = card ? card.getBoundingClientRect().width / 110 : 0;`;
  /** The board stands at `scale` with card a at `at` in the frame, moved there as the wheel does it. */
  const stand = async (scale, at = [90, 110]) => {
    const look = `${scaleNow} const box = card.getBoundingClientRect(), frame = board.getBoundingClientRect(); return { scale, x: box.left - frame.left, y: box.top - frame.top }`;
    let now;
    // One change at a time, and the next one once the board has come to rest: what is added to a glide on its way counts twice.
    for (let turn = 0; turn < 10; turn++) {
      for (let before = ""; before !== JSON.stringify(now = await app.run(look)); before = JSON.stringify(now)) await pause(200);
      if (Math.abs(now.scale - scale) > 0.001 * scale) await app.run(`${scaleNow}
        const [to, at] = arguments;
        const frame = board.getBoundingClientRect();
        const all = -Math.log(to / scale) * 100;
        const steps = Math.ceil(Math.abs(all) / 19);
        for (let i = 0; i < steps; i++) board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: all / steps, clientX: frame.left + at[0], clientY: frame.top + at[1] }));
      `, scale, at);
      else if (Math.abs(now.x - at[0]) > 0.5 || Math.abs(now.y - at[1]) > 0.5) await app.run(`
        const board = document.querySelector(".canvas-frame"), frame = board.getBoundingClientRect();
        board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: frame.left + 5, clientY: frame.top + 5, deltaX: arguments[0], deltaY: arguments[1] }));
      `, now.x - at[0], now.y - at[1]);
      else break;
    }
    // At rest it is painted at its new size, some time after the last step.
    await app.until(`return !document.querySelector(".canvas-frame").hasAttribute("data-moving")`);
    await pause(300);
    assert.ok(Math.abs(now.scale - scale) < 0.01 * scale && Math.abs(now.x - at[0]) < 1.5 && Math.abs(now.y - at[1]) < 1.5, `the board stands at ${scale}: ${JSON.stringify(now)}`);
  };
  const boxOf = (id) => app.run(`const { x, y, width, height } = document.querySelector('.canvas-node[data-id="' + arguments[0] + '"]').getBoundingClientRect(); return { x, y, width, height }`, id);
  await app.open("Plain.canvas");
  await app.until(`return document.querySelector('.canvas-node[data-id="a"]') !== null`);
  // The window grows and the panel closes in a moment, and the board is fitted to what is left.
  let frame;
  for (let same = 0; same < 6;) {
    await pause(200);
    const now = await app.run(`const { x, y, width, height } = document.querySelector(".canvas-frame").getBoundingClientRect(); return { x, y, width, height }`);
    same = JSON.stringify(now) === JSON.stringify(frame) ? same + 1 : 0;
    frame = now;
  }
  const grab = async () => {
    const { width, height, data } = await screen.grab(window.x, window.y, Math.min(window.width, screen.width - window.x), Math.min(window.height, screen.height - window.y));
    return { width, height, data, at: (x, y) => { const i = (Math.round(y) * width + Math.round(x)) * 4; return [data[i], data[i + 1], data[i + 2]]; } };
  };
  const like = (a, b, room = 24) => a.every((value, i) => Math.abs(value - b[i]) <= room);
  /** What the cards without a page take on the screen, as far as no bar of the board is over it. */
  const area = (scale) => ({ x: Math.round(frame.x + 90 - 18 * scale), y: Math.round(frame.y + 110 - 24 * scale),
    width: Math.round(Math.min(146 * scale, frame.width - 150)), height: Math.round(Math.min(222 * scale, frame.height - 190 + 24 * scale)) });
  /** The share of pixels that differ, and the sharpness of the second as a share of the first's. */
  const compare = (one, two, { x, y, width, height }) => {
    let [other, all, first, second] = [0, 0, 0, 0];
    for (let row = Math.max(0, y); row < Math.min(one.height, y + height); row++) for (let column = Math.max(0, x); column < Math.min(one.width - 1, x + width); column++) {
      const i = (row * one.width + column) * 4;
      all++;
      if (Math.abs(one.data[i] - two.data[i]) + Math.abs(one.data[i + 1] - two.data[i + 1]) + Math.abs(one.data[i + 2] - two.data[i + 2]) > 30) other++;
      first += (one.data[i] - one.data[i + 4]) ** 2;
      second += (two.data[i] - two.data[i + 4]) ** 2;
    }
    return { other: other / all, sharp: second / first };
  };
  const save = async (name, picture) => { if (evidence) await writeFile(join(evidence, `${name}.png`), png(picture)); };
  const mouseAway = () => app.drag([[frame.x + frame.width / 2, 8]], { hold: false });

  const ZOOMS = [0.5, 1, 2, 4];
  const report = {};
  const still = {};
  await mouseAway();
  for (const scale of ZOOMS) { await stand(scale); await pause(700); still[scale] = await grab(); }
  await app.open("Live.canvas");
  await app.until(`return document.querySelectorAll("iframe.web-embed-frame").length === 2 && [...document.querySelectorAll("video.att-media")].filter((video) => video.readyState >= 1).length === 2`);
  await mouseAway();
  // Opened, a board is fitted to the window once.
  await pause(1000);
  const playAll = (on) => app.run(`for (const video of document.querySelectorAll("video.att-media")) { arguments[0] ? video.play() : video.pause(); }`, on);
  for (const playing of [false, true]) {
    // With their sound on (they have none): WebKit holds a silent video that a script started while it is out of sight.
    await stand(0.5);
    await playAll(playing);
    for (const scale of ZOOMS) {
      await stand(scale);
      // On a busy machine the board is painted anew a little later than it comes to rest; blurred for good is what fails.
      let now, other, sharp;
      const since = Date.now();
      do {
        now = await grab();
        ({ other, sharp } = compare(still[scale], now, area(scale)));
      } while (!measuring && Date.now() - since < 1500 && Math.abs(sharp - 1) > 0.02 && await pause(100) === undefined);
      const name = `${scale * 100}%${playing ? " while the videos play" : ""}`;
      report[name] = { "pixels that differ": Number(other.toFixed(4)), sharpness: Number(sharp.toFixed(3)), after: Date.now() - since };
      console.log(name, JSON.stringify(report[name]));
      await save(`light-${scale * 100}${playing ? "-playing" : ""}`, now);
      expect(other < 0.002 && sharp > 0.98 && sharp < 1.02, `${name}: text, cards and lines as sharp as without a page and a video`);
    }
  }
  if (measuring) { console.log(JSON.stringify(report, null, 2)); }
  else {
    // Place, corners and order, at 100%.
    await stand(1);
    /** The box of one color on the screen, inside the card. */
    const colored = (picture, color, room = { x: 0, y: 0, width: picture.width, height: picture.height }) => {
      const [box, end] = [{ x: Infinity, y: Infinity }, { x: -1, y: -1 }];
      for (let y = Math.max(0, Math.floor(room.y)); y < Math.min(picture.height, room.y + room.height); y++) for (let x = Math.max(0, Math.floor(room.x)); x < Math.min(picture.width, room.x + room.width); x++) {
        if (!like(picture.at(x, y), color, 8)) continue;
        [box.x, box.y, end.x, end.y] = [Math.min(box.x, x), Math.min(box.y, y), Math.max(end.x, x), Math.max(end.y, y)];
      }
      return end.x < 0 ? null : { ...box, width: end.x - box.x + 1, height: end.y - box.y + 1 };
    };
    const inPlace = async (id, color, what) => {
      const near = (a, b) => Math.abs(a - b) <= 3;
      let [picture, card, found, holds] = [];
      for (let attempt = 0; attempt < 15 && !holds; attempt++) {
        if (attempt) await pause(200);
        [picture, card] = [await grab(), await boxOf(id)];
        found = colored(picture, color);
        holds = found && near(found.x, card.x) && near(found.x + found.width, card.x + card.width) && near(found.y + found.height, card.y + card.height) && found.y > card.y;
      }
      expect(holds,
        `${what}: the page fills its card: ${JSON.stringify({ found, card })}`);
      return { picture, card };
    };
    const { picture, card: red } = await inPlace("p", RED, "at rest");
    await inPlace("q", GREEN, "at rest");
    expect(!like(picture.at(red.x + 2, red.y + red.height - 2), RED), "the page has the card's round corners");
    expect(like(picture.at(red.x + 14, red.y + red.height - 5), RED), "and nothing more is cut off");
    const over = await boxOf("c");
    expect(!like(picture.at(over.x + 20, over.y + 15), RED) && like(picture.at(over.x - 6, over.y + 20), RED), "a card over the page is over it");
    const film = await boxOf("v");
    const seen = new Set();
    for (let x = film.x + 20; x < film.x + film.width - 20; x += 4) seen.add(picture.at(x, film.y + film.height / 2).join());
    expect(seen.size > 3, "the video's picture is there");

    // The board moves: no picture of the screen has a page away from its card, or a card without its page.
    const count = { ...asked };
    await app.run(`window.__players = [...document.querySelectorAll("video.att-media")]; window.__frames = [...document.querySelectorAll("iframe.web-embed-frame")];
      window.__from = __players.map((video) => video.currentTime);`);
    const watch = async (what, moving) => {
      let [looks, worst, places] = [0, 0, new Set()];
      while (await moving()) {
        const now = await grab();
        const page = colored(now, GREEN);
        if (!page || page.x < frame.x + 4 || page.x + page.width > frame.x + frame.width - 4 || page.y < frame.y + 60 || page.y + page.height > frame.y + frame.height - 70) continue;
        looks++;
        places.add(page.x);
        // Right beside the page: at most its card's own line, then the board. Over it: the card's bar.
        const board = still[1].at(frame.x + frame.width - 60, frame.y + 200);
        const [y, middle] = [page.y + Math.round(page.height * 0.7), page.x + page.width / 2];
        // A strip and not a point: a guide or a dot may stand right there.
        const strip = (x) => [0, 1, 2, 3, 4, 5].filter((more) => !like(now.at(x + more, y), board, 30)).length > 3;
        const apart = strip(page.x - 10) || strip(page.x + page.width + 5) || [6, 9, 12].every((up) => like(now.at(middle, page.y - up), board, 3));
        if (apart && !worst++) await save(`apart-${what}`, now);
      }
      report[what] = { looks, places: places.size, apart: worst };
      console.log(what, JSON.stringify(report[what]));
      expect(looks >= 5 && places.size >= 3 && worst === 0, `${what}: the page stays in its card on the screen`);
    };
    const probe = async (what, script) => {
      await app.run(`window.__moving = true; const started = performance.now(); const board = document.querySelector(".canvas-frame"), frame = board.getBoundingClientRect();
        const wheel = (more) => board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: frame.left + 500, clientY: frame.top + 300, ...more }));
        const step = (now) => { const at = (now - started) / 1000; if (at > 2.5) { window.__moving = false; return; } ${script}; requestAnimationFrame(step); };
        requestAnimationFrame(step);`);
      await watch(what, () => app.run("return window.__moving"));
    };
    await probe("panned", `wheel({ deltaX: Math.cos(at * 5) * 9, deltaY: Math.sin(at * 5) * 5 })`);
    await stand(1);
    await probe("zoomed", `wheel({ ctrlKey: true, deltaY: Math.cos(at * 5) * 2.5 })`);
    await stand(1);
    const kept = `return { same: __players.every((video) => video.isConnected) && __frames.every((frame) => frame.isConnected),
      playing: __players.map((video, i) => !video.paused && video.currentTime > __from[i] + 1), at: __players.map((video, i) => [video.paused, video.readyState, video.currentTime, __from[i]]), more: [__players.length, document.querySelectorAll("video.att-media").length] }`;
    let now = await app.run(kept);
    expect(now.same && now.playing.every(Boolean), `the videos play on while the board moves: ${JSON.stringify(now)}`);

    // Choosing, moving, Undo: no page is loaded again, and each is where its card is.
    const mid = async (id, dx = 0.5, dy = 0.5) => { const card = await boxOf(id); return [card.x + card.width * dx, card.y + card.height * dy]; };
    const chosen = `return [...document.querySelectorAll(".canvas-node.selected")].map((card) => card.dataset.id).join()`;
    const file = async (id) => JSON.parse(await readFile(join(vault, "Live.canvas"), "utf8")).nodes.find((node) => node.id === id);
    const saved = async (id, holds, what) => {
      for (let attempt = 0; attempt < 60; attempt++) { if (holds(await file(id).catch(() => ({})))) return; await pause(100); }
      expect(false, `${what}: the file has it: ${JSON.stringify(await file(id))}`);
    };
    const top = async (id) => { const card = await boxOf(id); return [card.x + 8, card.y + 22]; };
    const grabAt = await top("q");
    await app.drag([grabAt]);
    expect(await app.run(chosen) === "q", "a press on a page's card chooses it");
    await pause(400);
    await inPlace("q", GREEN, "chosen");
    await app.drag([grabAt, [grabAt[0] + 20, grabAt[1] + 15], [grabAt[0] + 60, grabAt[1] + 40], [grabAt[0] + 60, grabAt[1] + 40]]);
    await saved("q", (node) => node.x > 380 && node.y > -30, "moved");
    await pause(500);
    await inPlace("q", GREEN, "moved");
    await save("light-moved", await grab());
    await app.keys("\uE009", "z");
    await saved("q", (node) => node.x === 360 && node.y === -30, "Undo");
    await pause(500);
    await inPlace("q", GREEN, "after Undo");
    // While its card is dragged, chosen and so with its outline and dots, the page is never beside it.
    // Where the board is now: the panel beside it may have changed since it was first measured.
    frame = await app.run(`const { x, y, width, height } = document.querySelector(".canvas-frame").getBoundingClientRect(); return { x, y, width, height }`);
    const free = [frame.x + 30, frame.y + frame.height - 90];
    /** Nothing is chosen. Undo chooses what it brought back a moment after the file has it, so once may not do. */
    const clear = async () => {
      for (let attempt = 0; attempt < 10; attempt++) {
        await app.drag([free]);
        await pause(400);
        if (!await app.run(chosen)) return;
      }
      const there = await app.run(`const at = document.elementFromPoint(...arguments), focus = document.activeElement; return { chosen: [...document.querySelectorAll(".canvas-node.selected")].map((card) => card.dataset.id).join(),
        at: at?.outerHTML.slice(0, 160), focus: focus?.tagName, pressed: document.querySelector(".canvas-frame").hasAttribute("data-pressed"), frame: document.querySelector(".canvas-frame").getBoundingClientRect() }`, ...free);
      expect(false, `a press on the empty board lets go of ${there.chosen}: ${JSON.stringify({ free, there })}`);
      await save("not-let-go", await grab());
    };
    await clear();
    let dragging = true;
    const [fromX, fromY] = await top("q");
    const dragged = app.drag([[fromX, fromY], ...Array.from({ length: 40 }, (_, i) => [fromX + 50 - 50 * Math.cos(i / 4), fromY + 30 * Math.sin(i / 3)])], { step: 60 }).finally(() => { dragging = false; });
    await watch("card dragged", async () => dragging);
    await dragged;
    await pause(300);
    await app.keys("\uE009", "z");
    await saved("q", (node) => node.x === 360 && node.y === -30, "Undo of the drag");
    // A page that is not chosen takes no press: its card moves with it.
    await clear();
    const inside = await mid("q");
    await app.drag([inside]);
    expect(await app.run(chosen) === "q", "a press on the page itself chooses its card");
    // Its corner: the page grows with the card.
    const box = await boxOf("q");
    const corner = [box.x + box.width, box.y + box.height];
    await app.drag([corner, [corner[0] + 10, corner[1] + 8], [corner[0] + 30, corner[1] - 20], [corner[0] + 30, corner[1] - 20]]);
    await saved("q", (node) => node.width > 250 && node.height < 165, "resized");
    await pause(500);
    await inPlace("q", GREEN, "resized");
    const holder = await app.run(`return document.activeElement?.tagName`);
    expect(holder === "DIV", `the keys stay with the board, not with the page: ${holder}`);
    await app.keys("\uE009", "z");
    await saved("q", (node) => node.width === 240 && node.height === 170, "Undo of the size");
    // From a dot of a video's card to another card, over the pages.
    await app.drag([await top("v")]);
    await app.until(`return document.querySelector('.canvas-node[data-id="v"].selected') !== null`);
    const dot = await mid("v", 0.5, 1);
    await app.drag([dot, [dot[0] + 10, dot[1] + 10], await mid("p"), await mid("c"), await mid("c")]);
    for (let attempt = 0; attempt < 60; attempt++) {
      const { edges: lines } = JSON.parse(await readFile(join(vault, "Live.canvas"), "utf8"));
      if (lines.some((line) => line.fromNode === "v" && line.toNode === "c")) break;
      if (attempt === 59) expect(false, `connected: ${JSON.stringify(lines)}`);
      await pause(100);
    }
    await app.keys("\uE009", "z");
    // The keys: from a chosen card into its video and back.
    await clear();
    await app.drag([await top("v")]);
    await pause(300);
    await app.run(`document.querySelector('.canvas-node[data-id="v"]').focus()`);
    const focused = `const at = document.activeElement; return at?.tagName + "." + (at?.closest(".canvas-node")?.dataset.id ?? "")`;
    let reached = false;
    for (let press = 0; press < 12 && !reached; press++) { await app.keys("\uE004"); reached = /^(VIDEO|BUTTON)\.$/.test(await app.run(focused)); }
    expect(reached, `Tab goes into the chosen card's video: ${await app.run(focused)}`);
    await app.keys("\uE00C");
    expect(await app.run(focused) === "DIV.v", `Escape comes back to the card: ${await app.run(focused)}`);
    now = await app.run(kept);
    expect(now.same && now.playing.every(Boolean), `the same pages and videos, and these still play: ${JSON.stringify(now)}`);
    assert.deepEqual(asked, count, "no page was loaded again");
    // And after all of it the board is still sharp.
    await clear();
    await mouseAway();
    // What was said about the last Undo goes.
    await pause(600);
    await stand(2);
    const last = compare(still[2], await grab(), area(2));
    report["200% after all of it"] = last;
    await save("light-200-after", await grab());
    expect(last.other < 0.005 && last.sharp > 0.98, `sharp after all of it: ${JSON.stringify(last)}`);
    // The dark board, for the eye.
    await app.run(`localStorage.setItem("pkm-settings", JSON.stringify({ mode: "dark" }))`);
    await app.reload();
    await app.until(`return document.querySelectorAll("iframe.web-embed-frame").length === 2`);
    await playAll(true);
    // Fitted to the window once, as above; on a busy machine that takes a while.
    await pause(2500);
    for (const scale of [1, 2]) {
      await stand(scale);
      // The page shows and stays; at 200% its card is larger than the window.
      if (scale === 1) await inPlace("p", RED, "on the dark board");
      await pause(1000);
      const picture = await grab();
      expect(colored(picture, RED), `the page is there on the dark board at ${scale * 100}%`);
      await save(`dark-${scale * 100}`, picture);
    }
    assert.deepEqual(await app.errors(), []);
    console.log(JSON.stringify(report, null, 2));
  }
  assert.deepEqual(measuring ? [] : failures, []);
  console.log("desktop canvas with pages and videos: passed.");
} finally {
  await app?.close();
  screen?.close();
  server.closeAllConnections();
  server.close();
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
