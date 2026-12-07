import { defineConfig } from "vite";

export default defineConfig({
  // The shared UI lives in packages/ui; resolve React from this app only.
  resolve: { dedupe: ["react", "react-dom"] },
  server: { fs: { allow: ["../.."] } },
});
