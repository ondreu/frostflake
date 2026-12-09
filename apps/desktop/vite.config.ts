import { defineConfig } from "vite";

export default defineConfig({
  // The shared UI lives in packages/ui; resolve React and Pele from this app only.
  resolve: { dedupe: ["react", "react-dom", "pele", "@tiptap/core", "@tiptap/pm", "@tiptap/react"] },
  server: { fs: { allow: ["../.."] } },
});
