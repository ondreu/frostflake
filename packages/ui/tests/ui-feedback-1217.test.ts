// User-test findings of 2026-12-17. These assertions pin the shared-UI
// contracts before the fixes land; node --test cannot import a .tsx module,
// so component contracts are read from source and pure logic is imported.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resolveHomeView } from "../src/home-choice.ts";

const source = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
const repo = (name: string) => readFileSync(new URL(`../../../${name}`, import.meta.url), "utf8");

test("F1: the tag panel drops the unwanted Settings hint but keeps tag renaming", () => {
  const explorer = source("explorer.tsx");
  assert.doesNotMatch(explorer, /To rename a tag, use Rename tag in Settings/,
    "the tag panel must not tell the user to rename in Settings");
  assert.doesNotMatch(explorer, /explorer\.renameInSettings/, "the unwanted helper key must be gone");
  assert.match(source("tag-rename-tool.tsx"), /tags\.renameHeading/,
    "the Rename tag tool must remain reachable outside the hint");
});

test("F2: the task dialog drops the long hint but keeps field labels and placeholders", () => {
  const dialog = source("task-dialog.tsx");
  assert.doesNotMatch(dialog, /Leave the note empty for today/, "the unwanted long hint must be gone");
  assert.doesNotMatch(dialog, /tasks\.newHint/, "the unwanted hint key must be gone");
  assert.match(dialog, /tasks\.dateHint/, "date placeholders must stay");
  assert.match(dialog, /tasks\.newTargetHint/, "the daily-note placeholder must stay");
});

test("F3: About is the last Settings section, after every host section", () => {
  const settings = source("settings.tsx");
  const about = settings.indexOf('{ id: "about"');
  const extra = settings.indexOf("...extra,");
  assert.ok(extra >= 0, "host sections must be spread into the section list");
  assert.ok(about > extra,
    `About (offset ${about}) must follow the host sections (offset ${extra}) on desktop and phone`);
});

test("F4: Settings has a keyboard close X on the desktop tab and the phone categories header", () => {
  const tabs = source("workspace-tabs.tsx");
  assert.match(tabs, /t\("workspace\.closeSettingsTab",\s*"Close tab: Settings"\)/,
    "the Settings tab needs its own close control with a distinct accessible name");
  assert.doesNotMatch(tabs, /tab\.id !== "settings" && <button/,
    "every tab, including Settings, must render its close button");
  const settings = source("settings.tsx");
  assert.match(settings, /set-nav-head[\s\S]{0,500}aria-label=\{closeSettings\}/,
    "the phone categories view needs a close X at the top, next to the title");
  assert.doesNotMatch(settings, /className="set-close" onClick=\{onClose\}>\{closeSettings\}/,
    "the old full-width text close button at the bottom of the nav must be replaced");
});

test("F5: action buttons in Settings keep intrinsic widths inside grid layouts", () => {
  const ui = source("ui.css");
  assert.match(ui, /\.settings\s+\.sync-form\s*>\s*button\s*\{[^}]*justify-self:\s*start/s,
    "grid children must not stretch: the Start sync button was 100% of the pane");
  assert.match(ui, /\.settings\s+\.sync-form\s*>\s*button\s*\{[^}]*width:\s*auto/s,
    "the action button keeps its design-kit intrinsic width");
});

test("F6: embers use a smooth multi-stop drift, not a linear two-point slide", () => {
  const css = source("hearth.css");
  const frames = /@keyframes hearth-ember\s*\{([\s\S]*?)\n\}/.exec(css);
  assert.ok(frames, "the ember keyframes must exist");
  const stops = [...frames[1].matchAll(/(\d{1,3})%\s*\{/g)].map((hit) => Number(hit[1]));
  assert.ok(stops.length >= 5, `ember drift needs at least 5 keyframe stops, got ${stops.join(", ")}`);
  const ember = /\.hearth-light i\s*\{([^}]*)\}/.exec(css);
  assert.ok(ember, "the ember element rule must exist");
  assert.match(ember[1], /animation:\s*hearth-ember[^;]*(ease|cubic-bezier)/,
    "ember drift must ease instead of a linear jump");
  assert.match(source("hearth.tsx"), /--ember-duration/, "embers must keep per-mote durations");
});

test("F7: the home icon is Hearth when Hearth is on and Quick access only when it is off", () => {
  assert.equal(resolveHomeView("auto", true), "hearth");
  assert.equal(resolveHomeView("hearth", true), "hearth");
  assert.equal(resolveHomeView("quick", true), "quick");
  assert.equal(resolveHomeView("auto", false), "quick");
  const mobile = source("mobile.tsx");
  assert.match(mobile,
    /homeView === "hearth" && panels\.some\(\(\{ id \}\) => id === "hearth"\)[\s\S]{0,500}: homeView === "quick" && panels\.some\(\(\{ id \}\) => id === "quick"\)/,
    "the Quick access icon must be gated on the Quick preference, never shown as a Hearth fallback");
});

test("F8: the built meta CSP allows the app manifest, and the page links it", () => {
  const vite = repo("apps/web/vite.config.ts");
  assert.match(vite, /manifest-src 'self'/, "the CSP must explicitly allow the same-origin manifest");
  assert.match(repo("apps/web/index.html"), /<link rel="manifest" href="\/manifest\.webmanifest"/,
    "the page must link the manifest the CSP now allows");
});
