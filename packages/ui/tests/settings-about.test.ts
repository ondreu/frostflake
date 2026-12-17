// The About section lives in the one Settings dialog shared by web and
// desktop. These assertions pin its contract before the browser probes render
// it in both hosts; node --test cannot import a .tsx module directly.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../src/settings.tsx", import.meta.url), "utf8");

test("Settings lists an About section in the shared section list", () => {
  assert.match(source, /\{\s*id:\s*"about",\s*name:\s*t\("settings\.about",\s*"About"\)/,
    "the shared Settings sections must include About with a stable i18n key");
  assert.match(source, /section === "about"/, "the shared Settings body must render the About section");
});

test("About exposes a keyboard-focusable Source code link with a safe target", () => {
  const start = source.indexOf('section === "about"');
  assert.ok(start >= 0, "About body must exist before its link can be checked");
  const about = source.slice(start, start + 1200);
  assert.match(about, /href="https:\/\/github\.com\/ondreu\/frostflake"/,
    "the Source link must point at the project's repository exactly");
  assert.match(about, /target="_blank"/, "the Source link opens outside the app");
  assert.match(about, /rel="[^"]*\bnoopener\b[^"]*"/, "the Source link must use a safe rel");
  assert.match(about, /<a\b[^>]*href="https:\/\/github\.com\/ondreu\/frostflake"/,
    "the link must be a plain anchor, which is focusable without a tab index");
  assert.match(about, /t\("settings\.about\.source",\s*"Source code"\)/,
    "the link needs a stable i18n key with a clear English label");
  assert.match(about, /AGPL-3\.0-or-later/, "the About section must show the license name");
});
