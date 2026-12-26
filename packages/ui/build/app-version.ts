import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** `0.1.0 (ce61843)`: the app's version and the commit it was built from, where that is known. */
export function appVersion(): Record<string, string> {
  const { version } = JSON.parse(readFileSync(new URL("../../../apps/desktop/src-tauri/tauri.conf.json", import.meta.url), "utf8")) as { version: string };
  let commit = (process.env.GITHUB_SHA ?? "").slice(0, 7);
  try {
    commit = execFileSync("git", ["rev-parse", "--short=7", "HEAD"], { cwd: new URL(".", import.meta.url), stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || commit;
  } catch { /* not a checkout */ }
  return { __APP_VERSION__: JSON.stringify(commit ? `${version} (${commit})` : version) };
}
