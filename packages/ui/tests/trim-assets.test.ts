import assert from "node:assert/strict";
import { test } from "node:test";
import { isUnusedGrammars, isUnusedLocale, woff2Only } from "../build/trim-assets.ts";

const EXCALIDRAW = "/app/node_modules/@excalidraw/excalidraw/dist/prod/index.js";

test("only Excalidraw's own translations are left out, English stays", () => {
  assert.ok(isUnusedLocale("./locales/de-DE-ABCDEF12.js", EXCALIDRAW));
  assert.ok(isUnusedLocale("./locales/kab-KAB-ABCDEF12.js", EXCALIDRAW));
  assert.ok(isUnusedLocale("./locales/de-DE-ABCDEF12.js", EXCALIDRAW.split("/").join("\\")));
  assert.ok(!isUnusedLocale("./locales/en-B4ZKOASM.js", EXCALIDRAW));
  assert.ok(!isUnusedLocale("./locales/percentages-BXMCSKIN.js", EXCALIDRAW));
  assert.ok(!isUnusedLocale("./locales/de-DE-ABCDEF12.js", "/app/packages/ui/src/i18n.ts"));
  assert.ok(!isUnusedLocale("./locales/de-DE-ABCDEF12.js", undefined));
});

test("KaTeX keeps its woff2 fonts and loses the two older copies", () => {
  const face = (sources: string) => `@font-face{font-family:KaTeX_AMS;src:${sources}}.katex{font:1em KaTeX_Main}`;
  const woff2 = 'url(fonts/KaTeX_AMS-Regular.woff2) format("woff2")';
  const older = ',url(fonts/KaTeX_AMS-Regular.woff) format("woff"),url(fonts/KaTeX_AMS-Regular.ttf) format("truetype")';
  assert.equal(woff2Only(face(woff2 + older)), face(woff2));
  // Unknown shapes are left alone; the build then stops with an error.
  assert.equal(woff2Only(face('url(a.ttf) format("truetype")')), face('url(a.ttf) format("truetype")'));
});

test("only lowlight's own full language set is left out", () => {
  assert.ok(isUnusedGrammars("./lib/all.js", "/app/node_modules/lowlight/index.js"));
  assert.ok(!isUnusedGrammars("./lib/common.js", "/app/node_modules/lowlight/index.js"));
  assert.ok(!isUnusedGrammars("./lib/all.js", "/app/node_modules/other/index.js"));
});
