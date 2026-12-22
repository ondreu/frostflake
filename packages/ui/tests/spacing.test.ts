import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const src = new URL("../src/", import.meta.url);
// The canvas has its own scale: its cards zoom. Code colors carry no spacing of the interface.
const files = readdirSync(src).filter((name) => name.endsWith(".css") && !["canvas.css", "tokens.css", "highlight.css"].includes(name));
/** Room kept for a thing of a fixed size beside or below: a media bar, the button of a row. */
const GEOMETRY = new Set(["embeds.css margin 54px", "ai.css padding 44px"]);
/** The largest step of the scale; what is wider is the place of something, not a gap. */
const LARGEST = 64;

/** Every padding, margin and gap written in pixels, by file, property and number. */
function loose(name: string, css: string): string[] {
  const found: string[] = [];
  for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (/\.scheme|\.canvas-/.test(selector)) continue;
    for (const [, property, value] of body.matchAll(/(?:^|[;\s])((?:padding|margin|gap|row-gap|column-gap)[a-z-]*)\s*:\s*([^;]+)/g)) {
      for (const [, number] of value.replace(/\b(?:clamp|min|max)\([^)]*\)/g, "").matchAll(/(-?\d*\.?\d+)px/g)) {
        // Up to 3px is an optical correction or a line's own width, and a negative margin undoes a control's inner room.
        if (Math.abs(Number(number)) <= 3 || Number(number) < 0) continue;
        if (Number(number) > LARGEST) continue;
        const one = `${name} ${property.replace(/-.*/, "")} ${number}px`;
        if (!GEOMETRY.has(one)) found.push(`${one} in ${selector.trim().split("\n").at(-1)?.trim()}`);
      }
    }
  }
  return found;
}

test("padding, margins and gaps come from the space scale, not from numbers of their own", () => {
  assert.deepEqual(files.flatMap((name) => loose(name, readFileSync(new URL(name, src), "utf8"))), []);
});

test("things of one kind take their padding from the token of that kind", () => {
  const css = files.map((name) => readFileSync(new URL(name, src), "utf8")).join("\n");
  for (const kind of ["menu", "item", "notice", "card", "tile", "dialog"]) {
    assert.ok(css.split(`var(--pad-${kind})`).length > 2, `--pad-${kind} is used by at least two parts`);
  }
});
