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

const about = readFileSync(new URL("../src/about-page.tsx", import.meta.url), "utf8");

test("About exposes a keyboard-focusable Source code link with a safe target", () => {
  assert.match(about, /<a\b[^>]*href="https:\/\/github\.com\/ondreu\/frostflake" target="_blank" rel="[^"]*\bnoopener\b[^"]*"/,
    "a plain anchor to the project's repository exactly, focusable without a tab index, that opens outside the app");
  assert.match(about, /t\("settings\.about\.source",\s*"Source code"\)/,
    "the link needs a stable i18n key with a clear English label");
  assert.match(about, /AGPL-3\.0-or-later/, "the About section must show the license name");
});

test("About says what the app is for, where it comes from, and how to reach its makers", () => {
  assert.match(about, /assets\/brand\/frostflake\.svg/, "the logo is the master, not a copy");
  assert.match(about, /Preserve your thoughts\. Crystallize your knowledge\./);
  assert.match(about, /"Built with ❤️ in 🇪🇺"/);
  assert.match(about, /"Report a bug"/);
  assert.match(about, /"Suggest a feature"/);
  assert.match(about, /\$\{REPOSITORY\}\/issues\/new\?/, "both open a new issue in the project's repository");
});

test("About offers the recorder of movements, closed and loaded only when it is asked for", () => {
  assert.match(about, /<details className="about-recorder">/, "nobody else needs it");
  assert.match(about, /import\("\.\/movement-recorder"\)/);
  assert.doesNotMatch(about, /^import .*movement-recorder/m);
});
