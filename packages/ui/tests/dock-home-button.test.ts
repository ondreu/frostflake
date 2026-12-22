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
  assert.match(around, /homeView === "hearth"/,
    "the control beside Search must open Hearth or Quick access according to the setting");
  assert.doesNotMatch(editor, /className="row hearth-open"/,
    "the always-Hearth sidebar shortcut is a second entry point and must be gone");
  assert.equal(resolveHomeView("auto", true), "hearth", "the default choice is Hearth");
  assert.equal(resolveHomeView("quick", true), "quick", "the Quick choice wins when selected");
});

test("D2: the phone dock has one Home, and Hearth is a choice of what it shows", () => {
  const mobile = source("mobile.tsx");
  assert.match(mobile, /id: "home", label: t\("workspace\.home", "Home"\)/);
  assert.match(mobile, /writePhoneHome\("quick"\)[\s\S]{0,200}writePhoneHome\("hearth"\)/, "both pages stay reachable from Home's menu");
  assert.match(mobile, /phone\.hearthAvailable \?/, "without Hearth there is nothing to choose");
});

test("D3: Settings offers a two-way home button choice with Hearth as the default", () => {
  const settings = source("settings.tsx");
  const choices = /const HOME_CHOICES[\s\S]*?\];/.exec(settings);
  assert.ok(choices, "the shared home choice list must exist");
  assert.match(choices[0], /value:\s*"hearth"/);
  assert.match(choices[0], /value:\s*"quick"/);
  assert.doesNotMatch(choices[0], /value:\s*"auto"/,
    "the settings choice is Hearth or Quick access, not an ambiguous third option");
  assert.match(settings, /t\("hearth\.settings\.home", "Home page"\)/);
  assert.match(settings, /value=\{settings.home\}/);
});
