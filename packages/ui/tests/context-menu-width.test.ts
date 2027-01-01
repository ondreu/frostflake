// R12 finding 2: the app context menu is a fixed, auto-width box. Its entry
// buttons and labels were width:100%, so shrink-to-fit resolved to the space
// left of the viewport edge (582-802 px) instead of the words in the rows.
// These are source-level contracts read from CSS because node --test cannot
// render it; the real rendered width is pinned by scripts/web_ui_slice2.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("../src/workspace.css", import.meta.url), "utf8");

function rule(selector: string): string {
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, `missing CSS rule for ${selector}`);
  return css.slice(at, css.indexOf("}", at));
}

test("R12 finding 2: the menu sizes to its longest row, between 190 and 320 px", () => {
  const menu = rule(".app-context-menu");
  assert.match(menu, /width:\s*max-content/, "the menu must size to its content, not to the viewport");
  assert.match(menu, /min-width:\s*190px/, "the smallest menu stays comfortably tappable");
  assert.match(menu, /max-width:\s*320px/, "a long label cannot stretch the menu past 320 px");
});

test("R12 finding 2: long labels ellipsize and shortcuts stay right-aligned inside the menu", () => {
  // The row of every menu, this one's among them.
  const at = css.indexOf("\n.app-context-menu button, ");
  assert.ok(at >= 0, "missing CSS rule for the row of a menu");
  const button = css.slice(at, css.indexOf("\n}", at));
  // Tried on every element of the page, which a long list of daily notes pays for while it scrolls.
  assert.doesNotMatch(css, /^:is\(\.app-context-menu button[^()]*\)(?![^{]*\.(?:danger|icon))/m, "a rule for the rows names each menu");
  assert.match(button, /min-width:\s*0/, "entry buttons must be allowed to shrink below their text");
  const label = rule(".app-context-menu .menu-entry-label");
  assert.match(label, /min-width:\s*0/, "the label row must be allowed to shrink");
  const text = rule(".app-context-menu .menu-words");
  assert.match(text, /text-overflow:\s*ellipsis/, "a long label ellipsizes instead of stretching the box");
  assert.match(text, /white-space:\s*nowrap/, "the ellipsis needs a single line");
  const shortcut = rule(".app-context-menu .menu-shortcut");
  assert.match(shortcut, /flex:\s*0 0 auto/, "the shortcut badge keeps its own width at the right edge");
});
