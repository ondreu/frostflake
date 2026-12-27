import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { arrowPath, edgeCurve } from "../src/canvas.ts";

const from = { x: 0, y: 0, width: 100, height: 100 }, to = { x: 300, y: 0, width: 100, height: 100 };
const numbers = (path: string) => (path.match(/-?[\d.]+/g) ?? []).map(Number);

test("an arrowhead stands at the end of its line and points along it", () => {
  const curve = edgeCurve(from, to, "right", "left");
  assert.equal(arrowPath(curve, { from: false, to: false }), "");
  const [tipX, tipY, ax, ay, bx, by] = numbers(arrowPath(curve, { from: false, to: true }));
  assert.ok(Math.abs(tipX - 300) < 2 && tipY === 50, "its tip is on the card");
  assert.ok(ax < tipX && ax === bx, "its foot is behind it");
  assert.equal((ay + by) / 2, 50, "the same to both sides of the line");
  const back = numbers(arrowPath(curve, { from: true, to: false }));
  assert.ok(Math.abs(back[0] - 100) < 2 && back[2] > back[0], "the other end points the other way");
  assert.equal(arrowPath(curve, { from: true, to: true }).split("Z").length - 1, 2);
});

test("a line into the top of a card has its arrow pointing down", () => {
  const [tipX, tipY, ax, ay, bx, by] = numbers(arrowPath(edgeCurve(from, { ...to, x: 0, y: 400 }, "bottom", "top"), { from: false, to: true }));
  assert.ok(Math.abs(tipY - 400) < 2 && ay < tipY && ay === by);
  assert.equal((ax + bx) / 2, tipX);
});

// With one such rule in any style sheet, Chromium works out the style of the whole page again for each element that comes or
// goes anywhere: 120 ms on a canvas of 1,000 cards (docs/perf/2026-12-27-hearth-canvas.md).
test("no :has() rule in the style sheets is about any child, or any div", async () => {
  const { readdir } = await import("node:fs/promises");
  const folder = new URL("../src/", import.meta.url);
  const found: string[] = [];
  for (const name of (await readdir(folder)).filter((each) => each.endsWith(".css"))) {
    const css = (await readFile(new URL(name, folder), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, selectors] of css.matchAll(/([^{};]+)\{/g)) {
      let depth = 0, one = "";
      const list: string[] = [];
      for (const letter of selectors) {
        if (letter === "(") depth += 1;
        if (letter === ")") depth -= 1;
        if (letter === "," && !depth) { list.push(one); one = ""; } else one += letter;
      }
      for (const selector of [...list, one].map((each) => each.trim())) {
        // What the rule is about: the part after the last space or ">" outside brackets.
        let at = selector.length, inside = 0;
        while (at > 0 && (inside || !/[\s>+~]/.test(selector[at - 1]))) { at -= 1; if (selector[at] === ")") inside += 1; if (selector[at] === "(") inside -= 1; }
        const subject = selector.slice(at), before = selector.slice(0, at);
        // The one right after another (+) is a single element, and costs nothing.
        if (before.includes(":has(") && !/[+~]\s*$/.test(before) && /^(?:div|\*)?(?::not\([^)]*\))*$/.test(subject)) found.push(`${name}: ${selector}`);
      }
    }
  }
  assert.deepEqual(found, []);
});
