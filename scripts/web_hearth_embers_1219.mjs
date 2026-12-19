#!/usr/bin/env node
// Hearth embers: measure real upward movement in a browser at t0 and t0+3 s.
// CSS/DOM harness render of the production hearth.css and the production
// mote list (extracted, never copied). Run through run_heavy.sh --exclusive,
// or from the CI web job. SHOTS_DIR selects the screenshot folder.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(root, "packages/ui/src/hearth.css"), "utf8");
// The shared shell's global "animation: none !important" under reduce is part
// of the real cascade; include it so the harness cannot pass on a rule the app
// would override.
const shell = readFileSync(join(root, "packages/ui/src/ui.css"), "utf8");
const hearth = readFileSync(join(root, "packages/ui/src/hearth.tsx"), "utf8");
const declaration = /const EMBERS[^=]*= (Array\.from\([\s\S]*?\n\}(?:\s+as\s+CSSProperties)?\)\);)/.exec(hearth);
if (!declaration) throw new Error("the production EMBERS mote list was not found");
const motes = new Function(`return ${declaration[1].replace(/ as CSSProperties/g, "")}`)();
if (!Array.isArray(motes) || motes.length < 8) throw new Error("expected a sparse list of at least eight motes");

const require = createRequire(join(root, "apps/web/package.json"));
const { chromium } = require("playwright");
const shots = process.env.SHOTS_DIR ?? join(root, "test-results", "hearth-embers-1219");
mkdirSync(shots, { recursive: true });

function page(dark) {
  const moteMarkup = motes.map((style) => {
    const inline = Object.entries(style).map(([key, value]) => `${key}:${value}`).join(";");
    return `<i style="${inline}"></i>`;
  }).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;height:100%}.fixture{width:100vw;height:100vh}
    ${shell}
    ${css}
  </style></head><body><div class="fixture"><section class="hearth" data-glacier="true"
    data-dark="${dark}" data-ambient="true"><div class="hearth-light">${moteMarkup}</div>
    </section></div></body></html>`;
}

const server = createServer((request, response) => {
  const dark = new URL(request.url, "http://localhost").searchParams.get("dark") === "true";
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(page(dark));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/`;
const launch = { headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) };
const browser = await chromium.launch(launch);
const results = [];
const failures = [];

const positions = (tab) => tab.evaluate(() => [...document.querySelectorAll(".hearth-light i")]
  .map((el) => {
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    return { top: box.top, width: box.width, display: style.display, opacity: Number(style.opacity), name: style.animationName };
  }));

try {
  for (const [shell, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 412, height: 915 }]]) {
    for (const dark of [false, true]) {
      for (const reducedMotion of ["no-preference", "reduce"]) {
        const context = await browser.newContext({ viewport, reducedMotion });
        try {
          const tab = await context.newPage();
          await tab.goto(`${url}?dark=${dark}`);
          await tab.locator(".hearth-light i").first().waitFor({ state: "attached" });
          await tab.waitForTimeout(120);
          const before = await positions(tab);
          await tab.waitForTimeout(3000);
          const after = await positions(tab);
          const rise = before.map((mote, index) => mote.top - after[index].top);
          const label = `${shell}/${dark ? "dark" : "light"}/${reducedMotion}`;
          if (reducedMotion === "reduce") {
            const moved = rise.filter((value) => Math.abs(value) > 1).length;
            const still = before.every((mote) => mote.display !== "none" && mote.width > 0 && mote.opacity > 0 && mote.name === "none");
            results.push({ label, moving: moved, still, rise: rise.map((value) => Math.round(value)) });
            if (moved) failures.push(`${label}: ${moved}/${motes.length} motes moved under reduced motion; rise=${JSON.stringify(results.at(-1).rise)}`);
            if (!still) failures.push(`${label}: reduced motes are not a visible static layer; sample=${JSON.stringify(before[0])}`);
          } else {
            const rising = rise.filter((value) => value >= 20).length;
            results.push({ label, rising, minimum: 20, rise: rise.map((value) => Math.round(value)) });
            if (rising < 5) failures.push(
              `${label}: only ${rising}/${motes.length} motes rose >= 20px in 3 s; rise=${JSON.stringify(results.at(-1).rise)}`);
          }
          if (reducedMotion === "no-preference") {
            const shot = join(shots, `hearth-embers-${shell}-${dark ? "dark" : "light"}.png`);
            await tab.locator(".hearth").screenshot({ path: shot });
          }
        } finally { await context.close(); }
      }
    }
  }
  console.log(JSON.stringify(results));
  assert.deepEqual(failures, [], failures.join("\n"));
  console.log(`Hearth ember displacement probe passed; screenshots in ${shots}`);
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
