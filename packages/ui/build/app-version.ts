import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const git = (...args: string[]): string => {
  try { return execFileSync("git", args, { cwd: new URL(".", import.meta.url), stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); }
  catch { return ""; /* not a checkout */ }
};

/**
 * The version of this build. A release build is told its own
 * (`FROSTFLAKE_VERSION`, scripts/build_version.mjs). Another one counts the
 * changes the same way, where the whole history is there.
 */
function version(): string {
  if (process.env.FROSTFLAKE_VERSION) return process.env.FROSTFLAKE_VERSION;
  const { version: base } = JSON.parse(readFileSync(new URL("../../../apps/desktop/src-tauri/tauri.conf.json", import.meta.url), "utf8")) as { version: string };
  const count = git("rev-parse", "--is-shallow-repository") === "false" ? git("rev-list", "--count", "HEAD") : "";
  return count ? base.replace(/\.\d+$/, `.${count}`) : base;
}

/** `0.1.3732 (ce61843)`: the app's version and the commit it was built from, where that is known. */
export function appVersion(): Record<string, string> {
  const commit = git("rev-parse", "--short=7", "HEAD") || (process.env.GITHUB_SHA ?? "").slice(0, 7), own = version();
  return { __APP_VERSION__: JSON.stringify(commit ? `${own} (${commit})` : own) };
}
