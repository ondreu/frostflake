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

test("E3: the bigger fire is for desktops, and it stops when nobody is there", () => {
  const hearth = source("hearth.tsx"), css = source("hearth.css"), rest = source("hearth-rest.ts");
  assert.match(hearth, /\{!phone && MORE_EMBERS\.map\(/, "the phone keeps its ten motes");
  assert.match(hearth, /useHearthRest\(!phone && settings\.hearthAmbient\)/);
  for (const rule of css.matchAll(/([^{}]*\.hearth-light::before[^{}]*)\{/g)) {
    assert.match(rule[1], /:not\(\[data-phone="true"\]\)|, \[data-phone="true"\]\)/, "the breathing light is never on the phone");
  }
  assert.match(css, /\.hearth\[data-resting\][^{]*\.hearth-light :is\(i, \.hearth-embers\) \{ animation-play-state: paused; \}/);
  assert.match(css, /\.hearth\[data-resting\][^{]*\.hearth-light::before \{ animation-play-state: paused; \}/);
  assert.match(css, /:root\[data-motion="reduce"\] \.hearth[^{]*\.hearth-light::before \{ animation: none; \}/);
  for (const reason of ["visibilitychange", '"blur"', "REST_AFTER"]) assert.ok(rest.includes(reason), `${reason} lets it rest`);
  assert.doesNotMatch(rest, /useState|requestAnimationFrame/, "resting costs no render and no frame");
  const frames = /@keyframes hearth-breath\s*\{([\s\S]*?)\n\}/.exec(css);
  assert.ok(frames && [...frames[1].matchAll(/([\w-]+):/g)].every(([, name]) => name === "transform" || name === "opacity"), "only the compositor works");
});

test("E2: reduced motion keeps a static, visible warm glow", () => {
  const css = source("hearth.css");
  const media = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(css);
  if (!media) throw new Error("the reduced-motion rule must exist");
  assert.doesNotMatch(media[1], /display:\s*none/, "decoration stops, it is not hidden");
  assert.match(media[1], /animation:\s*none\s*;/, "the shell's animation cancel must stand");
  assert.doesNotMatch(media[1], /!important/, "the shell rule must not be overridden");
  assert.match(media[1], /top:\s*var\(--ember-static-y/, "motes park at fixed spread positions");
  assert.match(media[1], /bottom:\s*auto/, "the rising start point no longer applies");
  assert.match(media[1], /opacity:\s*calc\(var\(--ember-opacity/, "the static glow stays visible in both themes");

  const setting = /:root\[data-motion="reduce"\] \.hearth-light i\s*\{([\s\S]*?)\}/.exec(css);
  if (!setting) throw new Error("the app's reduce setting must also park the motes");
  assert.match(setting[1], /animation:\s*none\s*;/, "the app's reduce setting stops decoration");
  assert.doesNotMatch(setting[1], /!important/, "no forced animation under the app setting either");
  assert.match(setting[1], /top:\s*var\(--ember-static-y/, "the app setting uses the same static spread");
  assert.doesNotMatch(css, /--ember-travel:\s*200px/, "no reduced drift remains");

  const motes = embers();
  assert.ok(motes.every((mote) => /^\d+(?:\.\d+)?%$/.test(String(mote["--ember-static-y"] ?? ""))),
    "every mote carries a fixed vertical position");
  assert.ok(new Set(motes.map((mote) => mote["--ember-static-y"])).size >= 8,
    "static motes spread across the card");

  const hearth = source("hearth.tsx");
  assert.match(hearth, /\{EMBERS\.map\(/, "the CSS layer renders the stable mote list");
  assert.doesNotMatch(hearth, /requestAnimationFrame[\s\S]{0,400}set[A-Z]\w*\(/,
    "no animation frame may drive React state");
});
