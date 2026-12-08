#!/usr/bin/env node
// Checks that the built web app is served with frame-ancestors 'none'.
// Run from web_checks.sh after `npm --prefix apps/web run build`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const executable = join(root, "apps/web/node_modules/.bin/vite");
const child = spawn(executable, ["preview", "--host", "127.0.0.1", "--port", "4199"], {
  cwd: join(root, "apps/web"), stdio: "ignore",
});
try {
  let response;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      response = await fetch("http://127.0.0.1:4199/");
      break;
    } catch {
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  assert.ok(response?.ok, "vite preview did not serve the app");
  const policy = response.headers.get("content-security-policy") ?? "";
  assert.match(policy, /frame-ancestors 'none'/, `missing frame-ancestors header: ${policy}`);
  console.log("web headers: frame-ancestors 'none' served by vite preview");
} finally {
  child.kill("SIGTERM");
}
