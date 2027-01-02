// The phone's widgets and their setup are drawn without the page, so they have
// their own copy of the app's words, icons and type colours. It must not differ.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { icons, target } from "../../../scripts/android_icons.mjs";
import { FILTER_CHIPS, GROUPS } from "../src/tasks-model.ts";

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const android = "apps/desktop/src-tauri/android/";
const words = Object.fromEntries([...read(`${android}res/values/frostflake_capture.xml`).matchAll(/<string name="frostflake_(\w+)">([^<]*)</g)]
  .map(([, name, text]) => [name, text.replaceAll("&amp;", "&")]));
const setup = read(`${android}kotlin/WidgetSetup.kt`);
/** The choices of a list in the setup, in its order. */
const listed = (name: string) => [...setup.slice(setup.indexOf(`val ${name} = listOf(`)).split("\n        )")[0].matchAll(/"(\w+)" to R\.string\.frostflake_(\w+)/g)]
  .map(([, id, word]) => [id, words[word]]);

test("the setup names and orders what tasks to show as the Tasks view does", () => {
  const chips = FILTER_CHIPS.filter(({ id }) => id !== "done").map(({ id, label }) => [id, label]);
  assert.deepEqual(listed("SHOWS"), [...chips, ["tag", "Tag"], ["folder", "Folder"]]);
  assert.deepEqual(listed("GROUPS"), GROUPS.map(({ id, label }) => [id, label]));
});

test("the themes are named as in Settings", () => {
  const settings = read("packages/ui/src/settings.tsx");
  const themes = new Map([...settings.matchAll(/t\("settings\.theme\.(\w+)", "([^"]+)"\)/g)].map(([, id, label]) => [id, label]));
  for (const [id, label] of listed("THEMES").slice(0, 3)) assert.equal(themes.get(id), label);
});

test("the icons are the app's", () => {
  assert.equal(readFileSync(target, "utf8"), icons(), "run: node scripts/android_icons.mjs");
});

test("the types have the app's colours, in light and dark", () => {
  const css = read("packages/ui/src/workspace.css");
  const names = ["blue", "orange", "green", "violet", "rose", "amber", "teal", "gray"];
  const themes = [...css.matchAll(/--graph-plain:[^}]*/g)].map(([block]) =>
    names.map((name, at) => new RegExp(`--graph-${name === "gray" ? "plain" : at + 1}: [^#;]*(#[0-9A-Fa-f]{6})`).exec(block)?.[1]));
  const look = read(`${android}kotlin/WidgetLook.kt`);
  const own = names.map((name) => new RegExp(`"${name}" to \\("(#\\w+)" to "(#\\w+)"\\)`).exec(look)!.slice(1));
  assert.deepEqual([own.map(([light]) => light), own.map(([, dark]) => dark)], themes.slice(0, 2));
});
