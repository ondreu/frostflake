// Every theme gives every color role, its text is readable, and its source and
// license are written down.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { contrast, themeFor, themeRoles, THEMES, themeVariables, type Palette } from "../src/theme.ts";

const read = (name: string) => readFileSync(new URL(`../src/themes/${name}`, import.meta.url), "utf8");
const roles: string[] = JSON.parse(read("contract.json")).requiredColorRoles;
const sources = read("SOURCES.md");
const sides = THEMES.slice(1).flatMap(({ id, light, dark }) =>
  [[light, false], [dark, true]].filter(([side]) => side).map(([side, dark]) => ({ id, side: side as Palette, dark: dark as boolean })));
const section = (title: string) => sources.split(`## ${title}\n`)[1]!.split("\n## ")[0]!.split("\n")
  .filter((line) => line.startsWith("| ")).slice(2).map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));

test("there are themes for both modes, each with its own id and name", () => {
  assert.ok(sides.filter(({ dark }) => dark).length >= 20 && sides.filter(({ dark }) => !dark).length >= 12);
  assert.equal(new Set(sides.map(({ side }) => side.name)).size, sides.length);
  for (const { light, dark, id } of THEMES) assert.ok(light || dark, id);
});

for (const { side, dark } of sides) test(`${side.name}: every role is set and its text reaches 4.5:1`, () => {
  const vars = themeRoles(side, dark);
  assert.deepEqual(Object.keys(side).length, 18, "a name and 17 colors");
  for (const [name, color] of Object.entries(vars)) assert.match(color, /^#[0-9A-F]{6}$/, name);
  for (const role of roles) assert.ok(vars[`--color-${role}`], `${role} is not set`);
  const reads = (ink: string, back: string, least = 4.5) => {
    const ratio = contrast(vars[`--color-${ink}`]!, vars[`--color-${back}`]!);
    assert.ok(ratio >= least, `${ink} on ${back} is ${ratio.toFixed(2)}:1`);
  };
  for (const ink of ["text", "text-secondary", "text-muted", "text-faint", "accent-ink", "accent-strong", "slate"]) {
    for (const back of ["canvas-deep", "canvas", "surface", "surface-2", "surface-3", "surface-4", "accent-soft", "accent-softer"]) reads(ink, back);
  }
  for (const ink of ["success", "danger", "warning", "moss", "code-keyword", "code-string", "code-number", "code-comment", "code-function"]) {
    for (const back of ["canvas", "surface", "surface-2"]) reads(ink, back);
  }
  for (const tone of ["success", "danger", "warning", "moss", "slate"]) { reads(tone, `${tone}-soft`); reads("text", `${tone}-soft`); }
  reads("variable", "variable-soft"); reads("variable", "surface");
  for (const fill of ["accent", "accent-hover", "accent-pressed"]) reads("on-accent", fill);
  reads("border-strong", "surface", 3);
  const hues = Object.entries(vars).filter(([name]) => name.startsWith("--hue-") && !/plain|selection/.test(name)).map(([, color]) => color);
  assert.equal(new Set(hues).size, 8, "graph groups can be told apart");
  for (const hue of hues) assert.ok(contrast(hue, vars["--color-surface-2"]!) >= 3, `${hue} on the graph`);
});

test("light and dark are chosen apart, and a theme without a side leaves Glacier there", () => {
  const names = (settings: object) => [false, true].map((dark) => themeFor(settings, dark)?.colors.name ?? "Glacier");
  assert.deepEqual(names({ theme: "default", lightTheme: "github", darkTheme: "dracula" }), ["GitHub Light", "Dracula"]);
  assert.deepEqual(names({ theme: "default", lightTheme: "", darkTheme: "nord" }), ["Glacier", "Nord"]);
  assert.deepEqual(names({ theme: "nord" }), ["Glacier", "Nord"]);
  assert.deepEqual(names({ theme: "gone" }), ["Glacier", "Glacier"]);
  // Saved before the two could differ.
  assert.deepEqual(names({ theme: "catppuccin", lightTheme: "", darkTheme: "" }), ["Catppuccin Latte", "Catppuccin Mocha"]);
  assert.deepEqual(names({ theme: "solarized" }), ["Solarized Light", "Solarized Dark"]);
  assert.deepEqual(names({ theme: "solarized", darkTheme: "default" }), ["Solarized Light", "Glacier"]);
  const off = { theme: "default", lightTheme: "", darkTheme: "", accent: "theme", canvas: "theme", shadows: true, bodySize: 15, lineWidth: 760 };
  for (const dark of [false, true]) assert.deepEqual(Object.keys(themeVariables(off, dark)), ["--body-size", "--line-width"], "Glacier sets no color");
});

test("every theme names its source and an open license, and every changed official color is listed", () => {
  const rows = section("Sources and licenses");
  assert.deepEqual(rows.map(([name]) => name).sort(), sides.map(({ side }) => side.name).sort());
  for (const [name, source, license, owner] of rows) {
    assert.match(source!, /^https:\/\//, name);
    assert.match(license!, /^(MIT|Apache-2\.0|BSD-2-Clause|GPL-3\.0-or-later)/, name);
    assert.ok(owner, name);
  }
  for (const [name, key, official, used] of section("Official colors made readable")) {
    const side = sides.find((one) => one.side.name === name)!.side;
    assert.equal(side[key as keyof Palette], used, `${name}: ${key}`);
    assert.notEqual(official, used);
  }
});
