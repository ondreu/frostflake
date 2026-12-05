import { defineConfig } from "vite";

export default defineConfig({
  build: { target: "es2022" },
  // The shared editor lives in apps/desktop; resolve React from this app only.
  resolve: { dedupe: ["react", "react-dom"] },
  server: { fs: { allow: ["../.."] } },
});
