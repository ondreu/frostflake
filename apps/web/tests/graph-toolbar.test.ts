import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("../../../packages/ui/src/graph.css", import.meta.url), "utf8");
const capture = (text: string, re: RegExp, label: string): string => {
  const found = re.exec(text);
  assert.ok(found, `${label}: expected ${re}`);
  return found[1];
};
const expectMatch = (text: string, re: RegExp, label: string) =>
  assert.ok(re.test(text), `${label}: expected ${re}`);
const expectNoMatch = (text: string, re: RegExp, label: string) =>
  assert.ok(!re.test(text), `${label}: must not contain ${re}`);

/** Source contract for the layout that a browser geometry probe observes:
 *  workspace.css anchors .graph-zoom absolutely inside .graph-tools, so the
 *  zoom cluster paints over the count/FPS text and hangs above the toolbar. */
test("graph zoom controls stay in the toolbar row instead of covering the counters", () => {
  const rule = capture(css, /\.glacier-graph \.graph-tools \.graph-zoom\s*\{([^}]*)\}/, "graph zoom rule");
  expectMatch(rule, /position:\s*static/, "graph zoom is in flow");
  expectMatch(rule, /inset:\s*auto/, "graph zoom has no absolute offsets");
  expectMatch(rule, /background:\s*transparent/, "graph zoom does not paint over the counters");
  expectNoMatch(rule, /position:\s*absolute/, "graph zoom is not absolute");
});

test("graph toolbar does not inherit absolute inset or max-content width", () => {
  const rule = capture(css, /\.glacier-graph \.graph-tools\s*\{([^}]*)\}/, "graph toolbar rule");
  expectMatch(rule, /inset:\s*auto/, "toolbar clears workspace.css inset");
  expectMatch(rule, /width:\s*auto/, "toolbar is not max-content");
  expectMatch(rule, /max-width:\s*100%/, "toolbar stays inside the graph pane");
});

test("phone graph popovers open into the viewport", () => {
  const media = capture(css, /@media \(max-width:\s*640px\)\s*\{([\s\S]*)\}/, "phone media query");
  expectMatch(media, /left:\s*0/, "phone popovers start at the toolbar's left edge");
  expectNoMatch(media, /right:\s*0/, "phone popovers are not anchored to the right");
});
