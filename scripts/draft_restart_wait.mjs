#!/usr/bin/env node
// Bounded wait for a restored draft to be SAVED, shared by the desktop
// restart check and its loop harness. The restart applies a stored draft
// with an asynchronous editNote AFTER the editor renders its units, so a
// single read at that point can still see the pre-restore bytes (CI run
// 49420295947, desktop attempt 1). Waiting on the saved bytes is the
// observable signal; the web harness already uses the same contract.
//
// `read`, `now` and `sleep` are injected so the wait can be tested without
// real time or a real vault.

/**
 * Polls `read` until it returns `expected`, then returns that value.
 * A missing/unreadable file reads as null (not yet saved). On timeout the
 * error names the last observed value, so a real restore failure is
 * distinguishable from a slow save.
 */
export async function waitForSavedDraft({
  read,
  expected,
  timeoutMs = 15_000,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  what = "draft saved after restart",
}) {
  const deadline = now() + timeoutMs;
  let actual = null;
  for (;;) {
    actual = await read().catch(() => null);
    if (actual === expected) return actual;
    const remaining = deadline - now();
    if (remaining <= 0) {
      throw new Error(`${what}: found ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    }
    await sleep(Math.min(50, remaining));
  }
}
