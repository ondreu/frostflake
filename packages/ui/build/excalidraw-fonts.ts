import { cpSync, createReadStream, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, normalize, sep } from "node:path";
import type { Plugin } from "vite";

// Excalidraw draws text with fonts it loads at run time from
// `window.EXCALIDRAW_ASSET_PATH` (set by drawing-editor.tsx to the app's own
// origin). This plugin puts the package's `fonts` folder where that path
// points: copied into the build output, and served by the dev server. The
// fonts are not committed; they come from node_modules at build time. The
// stylesheet's own font (Assistant) is bundled by Vite as usual.
//
// Xiaolai (the CJK fallback, 13 of the folder's 14 MB) is left out so the
// desktop and Android packages stay small; Chinese, Japanese, and Korean text
// in a drawing falls back to the system's fonts (docs/excalidraw.md, Limits).

/** Font folders not shipped. */
const SKIPPED = new Set(["Xiaolai"]);

const TYPES: Record<string, string> = { ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf" };

/** The `fonts` folder of the Excalidraw package installed for the app at `appRoot`. */
export function excalidrawFontsDir(appRoot: string): string {
  const require = createRequire(join(appRoot, "package.json"));
  // The package's entry is dist/prod/index.js; its fonts sit beside it (its package.json is not exported).
  return join(dirname(require.resolve("@excalidraw/excalidraw")), "fonts");
}

export function excalidrawFonts(appRoot: string): Plugin {
  const fonts = excalidrawFontsDir(appRoot);
  const runtime = `${dirname(fonts).split(sep).join("/")}/`;
  let outDir = "dist";
  return {
    name: "excalidraw-fonts",
    configResolved(config) {
      outDir = join(config.root, config.build.outDir);
    },
    transform(code, id) {
      if (!id.startsWith(runtime) || !code.includes(".ASSETS_FALLBACK_URL")) return;
      // The pinned runtime appends a CDN URL even when EXCALIDRAW_ASSET_PATH
      // is provided. A missing optional font should fall back to system text.
      const fallback = /return ([\w$]+)\.push\(new URL\([\w$]+,[\w$]+\.ASSETS_FALLBACK_URL\)\),\1(?=[;}])/;
      const local = code.replace(fallback, "return $1");
      if (local === code) this.error("The Excalidraw font loader changed. Check its local-only fallback.");
      return local;
    },
    configureServer(server) {
      server.middlewares.use("/fonts", (request, response, next) => {
        const relative = decodeURIComponent((request.url ?? "").split("?")[0]).replace(/^\/+/, "");
        const file = normalize(join(fonts, relative));
        const type = TYPES[relative.slice(relative.lastIndexOf("."))];
        if (!file.startsWith(fonts + sep) || SKIPPED.has(relative.split("/")[0]) || !type || !existsSync(file) || !statSync(file).isFile()) return next();
        response.setHeader("Content-Type", type);
        response.setHeader("Cache-Control", "no-cache");
        createReadStream(file).pipe(response);
      });
    },
    closeBundle() {
      if (!existsSync(fonts)) this.warn(`Excalidraw fonts not found at ${fonts}; drawing text will use fallback fonts.`);
      else cpSync(fonts, join(outDir, "fonts"), { recursive: true, filter: (source) => !SKIPPED.has(source.slice(fonts.length + 1).split(sep)[0]) });
    },
  };
}
