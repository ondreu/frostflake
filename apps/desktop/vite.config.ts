import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { excalidrawFonts } from "../../packages/ui/build/excalidraw-fonts";
import { startScreen } from "../../packages/ui/build/start-screen";
import { appVersion } from "../../packages/ui/build/app-version";

export default defineConfig({
  define: appVersion(),
  // Bundled KaTeX fonts stay files under /assets: the web app's CSP allows
  // font-src 'self', not data: URLs inlined by Vite.
  build: { assetsInlineLimit: 0 },
  // The shared UI lives in packages/ui; resolve React and Pele from this app only.
  plugins: [startScreen(), excalidrawFonts(fileURLToPath(new URL(".", import.meta.url)))],
  resolve: { dedupe: ["defuddle", "exceljs", "marked", "pdfjs-dist", "react", "react-dom", "pele", "@tiptap/core", "@tiptap/pm", "@tiptap/react", "@excalidraw/excalidraw", "katex", "lowlight"] },
  server: { fs: { allow: ["../.."] } },
});
