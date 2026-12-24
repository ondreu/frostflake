import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { PAINT, startScreen } from "../build/start-screen.ts";
import { nextPaint, type Paint } from "../src/first-paint.ts";

const side = (canvas: string): Paint => ({ canvas, text: "#111111", muted: "#222222", line: "#333333", accent: "color-mix(in srgb, red, blue)" });

/** Runs /paint.js on a page and says what it painted. */
function painted(kept: string | null, { dark = false, search = "", again = false } = {}) {
  const set: Record<string, string> = {}; const read: string[] = [];
  const root = { dataset: {} as Record<string, string>, style: { colorScheme: "", setProperty: (name: string, value: string) => { set[name] = value; } } };
  vm.runInNewContext(PAINT, {
    document: { documentElement: root }, location: { search }, matchMedia: () => ({ matches: dark }), JSON,
    localStorage: { getItem: (key: string) => { read.push(key); return kept; } },
    sessionStorage: { getItem: () => again ? "1" : null, setItem: () => {} },
  });
  return { set, scheme: root.style.colorScheme, data: root.dataset, read };
}

test("the next start has the colours of the last one, on the side that will be shown", () => {
  let kept = nextPaint(null, "system", false, side("#aaaaaa"));
  kept = nextPaint(kept, "system", true, side("#0a0a0a"));
  assert.equal(painted(kept).set["--ff-canvas"], "#aaaaaa");
  assert.equal(painted(kept, { dark: true }).set["--ff-canvas"], "#0a0a0a");
  kept = nextPaint(kept, "dark", true, side("#0b0b0b"));
  const chosen = painted(kept);
  assert.equal(chosen.set["--ff-canvas"], "#0b0b0b", "a chosen side wins over the device's");
  assert.equal(chosen.scheme, "dark");
  assert.equal("--ff-accent" in chosen.set, false, "only plain colours are painted");
});

test("the first start is told apart, damaged colours are the usual ones, and server mode reads nothing", () => {
  assert.equal(painted(null).data.ffFirst, "");
  assert.deepEqual(painted("{").set, {});
  assert.equal(painted(nextPaint("{", "light", false, side("#aaaaaa")), { again: true }).data.ffAgain, "");
  assert.deepEqual(painted(nextPaint(null, "light", false, side("#aaaaaa")), { search: "?mode=server" }), { set: {}, scheme: "", data: {}, read: [] });
});

test("both apps paint the start screen with their HTML", () => {
  const plugin = startScreen()[0].transformIndexHtml as { handler: (html: string) => string };
  for (const app of ["web", "desktop"]) {
    const html = plugin.handler(readFileSync(new URL(`../../../apps/${app}/index.html`, import.meta.url), "utf8"));
    assert.match(html, /<style>[\s\S]*--ff-canvas[\s\S]*<\/head>[\s\S]*id="boot-shell"[\s\S]*id="root"/, app);
    assert.equal(html.match(/class="ff-petal"/g)?.length, 6, app);
  }
});
