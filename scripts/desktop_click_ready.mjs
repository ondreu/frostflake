#!/usr/bin/env node
// Native harness helper for clicks that can be lost while React re-renders or
// a control is briefly disabled. A WebDriver click on a disabled or replaced
// node is silently dropped (or reports a stale element), and the following
// wait then times out even though the product is healthy. Wait for an enabled
// control, click it, and re-click only while it is still enabled: a click that
// landed disables the control (busy state) or unmounts it (a wizard opened).
// The caller keeps its own durable wait and assertion; this helper never
// weakens or replaces them.
const RETRYABLE = /stale element|element not interactable|no such element|no such frame|before the unload event/i;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function enabled(window, element) {
  try {
    return Boolean(await window.run(`const el = arguments[0];
      return Boolean(el) && !el.disabled && el.getAttribute?.('aria-disabled') !== 'true';`, element));
  } catch (error) {
    if (RETRYABLE.test(String(error))) return false;
    throw error;
  }
}

async function locate(window, locateElement) {
  try { return await locateElement(); } catch (error) {
    if (RETRYABLE.test(String(error))) return null;
    throw error;
  }
}

/** Clicks an enabled control and retries a lost click. Returns the number of
 *  clicks actually sent; the caller's `until` still proves the outcome. */
export async function clickReady(window, locateElement, done, {
  attempts = 3, settleMs = 200, delay = 100, timeoutMs = 10_000,
} = {}) {
  let clicks = 0;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const deadline = Date.now() + timeoutMs;
    let element = null;
    while (Date.now() < deadline) {
      element = await locate(window, locateElement);
      if (element && await enabled(window, element)) break;
      element = null;
      await sleep(delay);
    }
    if (!element) break; // leave the real timeout to the caller's until()
    try { await window.click(element); clicks += 1; } catch (error) {
      if (!RETRYABLE.test(String(error))) throw error;
    }
    await sleep(settleMs);
    let reached = false;
    try { reached = Boolean(await done()); } catch (error) {
      if (!RETRYABLE.test(String(error))) throw error;
    }
    if (reached) return clicks;
    // A landed click either disables the control or removes it. Re-clicking
    // then would start a second restore/import, so stop and let until() run.
    const still = await locate(window, locateElement);
    if (!still || !(await enabled(window, still))) return clicks;
  }
  return clicks;
}
