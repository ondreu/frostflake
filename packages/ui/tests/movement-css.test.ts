import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

// A movement is drawn by the compositor alone. What is laid out while it moves
// (a width, a height, a margin) breaks the lines of an open note in each frame.
// `scripts/web_movement_probe.mjs` watches the same in a browser.
const folder = join(import.meta.dirname, "../src");
const sheets = readdirSync(folder).filter((name) => name.endsWith(".css"))
  .map((name) => ({ name, css: readFileSync(join(folder, name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "") }));
const FREE = /^(transform|translate|rotate|scale|opacity|visibility|color|fill|stroke|filter|background|(background|border|outline|text-decoration|caret)(-(top|right|bottom|left|block|inline)(-(start|end))?)?-color|box-shadow|text-shadow|none|inherit|--card-fade)$/;

/** Splits at commas that are not inside brackets. */
function parts(value: string): string[] {
  const found = [""];
  let deep = 0;
  for (const letter of value) {
    if (letter === "(") deep += 1;
    if (letter === ")") deep -= 1;
    if (letter === "," && !deep) found.push(""); else found[found.length - 1] += letter;
  }
  return found.map((part) => part.trim()).filter(Boolean);
}

test("a transition changes nothing that is laid out", () => {
  const wrong: string[] = [];
  for (const { name, css } of sheets) for (const [, property, value] of css.matchAll(/(?<![\w-])(transition(?:-property)?)\s*:\s*([^;}]+)/g)) {
    for (const part of parts(value!.replace("!important", ""))) {
      const what = part.split(/\s+/)[0]!;
      if (!FREE.test(what)) wrong.push(`${name}: ${property}: ${part}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("keyframes change nothing that is laid out", () => {
  const wrong: string[] = [];
  for (const { name, css } of sheets) for (const [, frames, body] of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)/g)) {
    for (const [, block] of body!.matchAll(/\{([^{}]*)\}/g)) for (const line of block!.split(";")) {
      const what = line.split(":")[0]!.trim();
      if (what && !/^(animation-timing-function|transform-origin)$/.test(what) && !FREE.test(what)) wrong.push(`${name}: @keyframes ${frames}: ${line.trim()}`);
    }
  }
  assert.deepEqual(wrong, []);
});

// WebKit works out the style of the whole page anew when any element of a kind
// named in `:not(:has(…))` appears: 35 ms beside a long note for each menu.
/** Measured in WebKitGTK 2.52: these two cost nothing beside a long note. */
const MEASURED = [":not(:has(span)", ':not(:has(> button[aria-expanded="true"])'];
test("no rule waits for the absence of a common element", () => {
  const wrong: string[] = [];
  for (const { name, css } of sheets) for (const [rule] of css.matchAll(/:not\(\s*:has\((?:[^()]|\([^()]*\))*\)/g)) {
    if (!MEASURED.includes(rule) && /(^|[\s,(>+~])(a|button|input|select|textarea|summary|div|span|p|svg)(?=[\s,):.[]|$)/.test(rule.slice(rule.indexOf(":has(") + 5))) wrong.push(`${name}: ${rule}`);
  }
  assert.deepEqual(wrong, []);
});

// Beside anything that moves, WebKitGTK blurs all of what is behind it again for each picture.
test("nothing blurs what is behind it", () => {
  for (const { name, css } of sheets) assert.doesNotMatch(css, /backdrop-filter\s*:/, name);
});
