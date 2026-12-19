// The Hearth embers must be a quiet CSS-only drift: compositor properties,
// a closed loop, and no React state driving individual frames. Source-level
// assertions complement the browser probe in scripts/web_dock_embers.mjs.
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

test("E1: ember keyframes animate only transform and opacity, with a closed calm loop", () => {
  const entries = keyframes(source("hearth.css"));
  assert.ok(entries.length >= 5, "the drift needs several gentle stops");
  for (const entry of entries) {
    assert.ok(["transform", "opacity", "animation-timing-function"].includes(entry.prop),
      `ember keyframe ${entry.percent}% must not animate ${entry.prop} (layout/paint thrash)`);
  }
  const transforms = entries.filter((entry) => entry.prop === "transform").map((entry) => entry.value);
  assert.ok(transforms.length >= 3, "the drift needs several transform stops");
  assert.ok(transforms.every((value) => value.includes("translate3d")),
    "transforms must use translate3d so they stay on the compositor");
  const first = entries.find((entry) => entry.percent === 0 && entry.prop === "transform");
  const last = entries.find((entry) => entry.percent === 100 && entry.prop === "transform");
  assert.ok(first && last && first.value === last.value,
    "0% and 100% transforms must match so the loop never jumps");
  const firstOpacity = entries.find((entry) => entry.percent === 0 && entry.prop === "opacity");
  const lastOpacity = entries.find((entry) => entry.percent === 100 && entry.prop === "opacity");
  assert.ok(firstOpacity && lastOpacity && firstOpacity.value === lastOpacity.value,
    "0% and 100% opacity must match so the loop never flickers");
  const vertical = transforms.map((value) => parseFloat(/-?\d+(?:\.\d+)?px/.exec(value.split(",")[1])?.[0] ?? "0"));
  assert.ok(Math.max(...vertical) - Math.min(...vertical) <= 12,
    `ember drift must stay calm; vertical travel ${Math.max(...vertical) - Math.min(...vertical)}px`);
});

test("E2: ember motes are a deterministic list, never a per-frame React state", () => {
  const hearth = source("hearth.tsx");
  assert.match(hearth, /const EMBERS(?:: CSSProperties\[\])? = Array\.from\(\{ length: 10 \}/,
    "mote geometry must be built once, outside render");
  assert.match(hearth, /\{EMBERS\.map\(/,
    "the CSS layer must render the stable mote list");
  assert.doesNotMatch(hearth, /requestAnimationFrame[\s\S]{0,400}set[A-Z]\w*\(/,
    "no animation frame may drive React state");
  assert.match(source("hearth.css"), /@media \(prefers-reduced-motion: reduce\) \{ \.hearth-light i \{ display: none; \} \}/,
    "reduced motion must keep the layer static");
});
