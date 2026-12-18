// User decision of 2026-12-18: one home button, beside Search, chosen in
// Settings. These contracts are read from source because node --test cannot
// import the .tsx shell; the pure resolver is exercised directly.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resolveHomeView } from "../src/home-choice.ts";

const source = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");

test("D1: the shell's home control beside Search follows the chosen home only", () => {
  const editor = source("editor.tsx");
  const marker = 'className="icobtn quick-open"';
  const at = editor.indexOf(marker);
  assert.ok(at >= 0, "the home control next to the sidebar Search button must exist");
  const around = editor.slice(Math.max(0, at - 500), at + 500);
  assert.match(around, /desktopView === "hearth"/,
    "the control beside Search must open Hearth or Quick access according to the setting");
  assert.doesNotMatch(editor, /className="row hearth-open"/,
    "the always-Hearth sidebar shortcut is a second entry point and must be gone");
  assert.equal(resolveHomeView("auto", true), "hearth", "the default choice is Hearth");
  assert.equal(resolveHomeView("quick", true), "quick", "the Quick choice wins when selected");
});

test("D2: the phone dock no longer offers a Hearth entry when Quick access is chosen", () => {
  const mobile = source("mobile.tsx");
  assert.match(mobile,
    /homeView === "hearth"[\s\S]{0,120}id:\s*"home",\s*label:\s*t\("workspace\.hearth",\s*"Hearth"\)[\s\S]{0,240}t\("workspace\.quick",\s*"Quick access"\)/,
    "the dock Home tab must follow the chosen home, never keep a Hearth entry with Quick access");
  assert.match(mobile, /phone-home .phone-actions|aria-label=\{t\("workspace\.quick"/,
    "the remaining home button beside phone Search must still support Quick access");
});

test("D3: Settings offers a two-way home button choice with Hearth as the default", () => {
  const settings = source("settings.tsx");
  const choices = /const HOME_CHOICES[\s\S]*?\];/.exec(settings);
  assert.ok(choices, "the shared home choice list must exist");
  assert.match(choices[0], /value:\s*"hearth"/);
  assert.match(choices[0], /value:\s*"quick"/);
  assert.doesNotMatch(choices[0], /value:\s*"auto"/,
    "the settings choice is Hearth or Quick access, not an ambiguous third option");
  assert.match(settings, /t\("hearth\.settings\.buttonHint",\s*"[^"]*Home button[^"]*"\)/,
    "the new hint uses a stable key with an English default naming the Home button");
});
