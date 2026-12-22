import type { Plugin } from "vite";

// Leaves out bundled files the app never asks for. Every file here also ends
// up in the desktop and Android binaries and in the web app's offline cache.
//
// Every step fails the build when the package it trims changes shape, so an
// upgrade cannot bring the files back unnoticed.

const EXCALIDRAW = /\/@excalidraw\/excalidraw\/dist\/prod\//;
/** Excalidraw's translations. English (`en-…`) is part of its fallback and stays. */
const LOCALE = /^\.\/locales\/(?!en-)[a-z]{2,3}-[A-Z]{2,3}-[A-Z0-9]+\.js$/;
const NO_LOCALE = "\0excalidraw-no-locale";
const LOWLIGHT = /\/lowlight\/index\.js$/;
const NO_GRAMMARS = "\0lowlight-no-extra-grammars";
const KATEX_CSS = /\/katex\/dist\/katex\.min\.css$/;

/** Whether `source`, imported by `importer`, is an Excalidraw translation the app never selects. */
export function isUnusedLocale(source: string, importer: string | undefined): boolean {
  return LOCALE.test(source) && EXCALIDRAW.test((importer ?? "").split("\\").join("/"));
}

/**
 * Whether this is lowlight's `all` set: about 150 grammars besides `common`.
 * highlight.ts reads only `common`, which holds every language it supports.
 */
export function isUnusedGrammars(source: string, importer: string | undefined): boolean {
  return source === "./lib/all.js" && LOWLIGHT.test((importer ?? "").split("\\").join("/"));
}

/** KaTeX's stylesheet with only the woff2 copy of each font; every engine the app runs in reads woff2. */
export function woff2Only(css: string): string {
  return css.replace(/(url\([^)]*\.woff2\) format\("woff2"\))(?:,url\([^)]*\.(?:woff|ttf)\) format\("(?:woff|truetype)"\))+/g, "$1");
}

/**
 * The drawing editor runs in English (drawing-excalidraw.tsx sets no
 * `langCode`), so the other 50-odd translations are one empty module. Setting
 * `langCode` later falls back to English text, never an error; remove this
 * step then.
 */
export function trimAssets(): Plugin {
  let locales = 0;
  let grammars = 0;
  return {
    name: "trim-assets",
    apply: "build",
    enforce: "pre",
    resolveId(source, importer) {
      if (isUnusedGrammars(source, importer)) {
        grammars += 1;
        return NO_GRAMMARS;
      }
      if (!isUnusedLocale(source, importer)) return;
      locales += 1;
      return NO_LOCALE;
    },
    load(id) {
      if (id === NO_LOCALE) return "export default {};";
      if (id === NO_GRAMMARS) return "export const grammars = {};";
    },
    transform(code, id) {
      if (!KATEX_CSS.test(id.split("?")[0].split("\\").join("/"))) return;
      const trimmed = woff2Only(code);
      if (trimmed === code || /\.(?:woff|ttf)\)/.test(trimmed)) this.error("KaTeX's font list changed. Check trim-assets.ts.");
      return { code: trimmed, map: null };
    },
    buildEnd(error) {
      if (!error && locales === 0) this.error("Excalidraw's translation files moved. Check trim-assets.ts.");
      if (!error && grammars === 0) this.error("lowlight's `all` set moved. Check trim-assets.ts.");
    },
  };
}
