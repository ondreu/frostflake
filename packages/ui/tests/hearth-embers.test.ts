// Hearth embers must be a visible, JS-free upward drift that a mote crosses
// in 8-14 s, and a calm slow drift (never a hidden layer) under reduced motion.
// Source-level assertions complement the browser displacement probe in
// scripts/web_hearth_embers_1219.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");

function keyframes(css: string): { percent: number; prop: string; value: string }[] {
  const block = /@keyframes hearth-ember\s*\{([\s\S]*?)\n\}/.exec(css);
  assert.ok(block, "the hearth-ember keyframes must exist");
  const entries: { percent: number; prop: string; value: string }[] = [];
  for (const stop of block[1].matchAll(/(\d{1,3})%\s*\{([^}]*)\}/g)) {
    for (const decl of stop[2].matchAll(/([\w-]+)\s*:\s*([^;]+);/g)) {
      entries.push({ percent: Number(stop[1]), prop: decl[1], value: decl[2].trim() });
    }
  }
  return entries;
}

function embers(): Record<string, string | number>[] {
  const hearth = source("hearth.tsx");
  const match = /const EMBERS[^=]*= (Array\.from\([\s\S]*?\n\}(?:\s+as\s+CSSProperties)?\)\);)/.exec(hearth);
  if (!match) throw new Error("mote geometry must be built once, outside render");
  // Strip TypeScript-only syntax so the production list is evaluated, not copied.
  return new Function(`return ${match[1].replace(/ as CSSProperties/g, "")}`)() as Record<string, string | number>[];
}

test("E1: embers rise the full card in 8-14 s using compositor properties only", () => {
  const motes = embers();
  assert.equal(motes.length, 10, "sparse set of ten motes");
  for (const mote of motes) {
    const duration = parseFloat(String(mote["--ember-duration"]));
    assert.ok(duration >= 8 && duration <= 14, `a mote must cross the card in 8-14 s, got ${duration}s`);
    assert.ok(parseFloat(String(mote["--ember-delay"])) <= 0, "negative delays start motes mid-flight");
  }
  assert.ok(new Set(motes.map((mote) => mote.left)).size >= 8, "motes spread across the card");

  const entries = keyframes(source("hearth.css"));
  for (const entry of entries) {
    assert.ok(["transform", "opacity"].includes(entry.prop),
      `ember keyframe ${entry.percent}% must not animate ${entry.prop} (layout/paint thrash)`);
  }
  const transforms = entries.filter((entry) => entry.prop === "transform").map((entry) => entry.value);
  assert.ok(transforms.length >= 2, "the rise needs a start and an end transform");
  assert.ok(transforms.every((value) => value.includes("translate3d")),
    "transforms must use translate3d so they stay on the compositor");
  const end = entries.find((entry) => entry.percent === 100 && entry.prop === "transform");
  assert.ok(end && end.value.includes("--ember-travel") && end.value.includes("100vh"),
    "the end transform must carry the motes a full viewport upward");
  const firstOpacity = entries.find((entry) => entry.percent === 0 && entry.prop === "opacity");
  const lastOpacity = entries.find((entry) => entry.percent === 100 && entry.prop === "opacity");
  assert.ok(firstOpacity && lastOpacity && firstOpacity.value === "0" && lastOpacity.value === "0",
    "both ends fade out so the loop reset is invisible");
  assert.match(source("hearth.css"), /will-change:\s*transform,\s*opacity/,
    "motes must be promoted to the compositor");
});

test("E2: reduced motion stays present as a slow, tiny drift instead of hiding embers", () => {
  const css = source("hearth.css");
  assert.doesNotMatch(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.hearth-light i\s*\{\s*display:\s*none/,
    "reduced motion must not make Hearth feel dead by hiding every mote");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?--ember-travel:\s*200px[\s\S]*?animation:\s*hearth-ember calc\(var\(--ember-duration, 12s\) \* 2\.5\)[^;]*!important/,
    "the reduce drift overrides the shell's global animation: none !important");
  assert.match(css, /:root\[data-motion="reduce"\] \.hearth-light i[\s\S]*?--ember-travel:\s*200px[\s\S]*?animation:\s*hearth-ember calc\(var\(--ember-duration, 12s\) \* 2\.5\)[^;]*!important/,
    "the app's reduce setting gets the same calm drift");

  const hearth = source("hearth.tsx");
  assert.match(hearth, /\{EMBERS\.map\(/, "the CSS layer renders the stable mote list");
  assert.doesNotMatch(hearth, /requestAnimationFrame[\s\S]{0,400}set[A-Z]\w*\(/,
    "no animation frame may drive React state");
});
