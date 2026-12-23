// Shared readiness + shortcut helpers for scripts/desktop_window.mjs.
//
// The product listens for Ctrl/Cmd+K in a React effect on `window`, which runs
// after the first paint. The quick-open button is already in the DOM at that
// point, and after window.location.reload() the old document keeps that button
// while the navigation is still in flight. Waiting for the button alone and
// sending one keydown therefore races the listener (and can hit the old
// document). These helpers wait for a new document explicitly and retry the
// shortcut until the switcher really opens. Kept in their own module so the
// race has a deterministic unit test (desktop_goto_race.test.mjs).

/** Set on the outgoing document; a fresh document has no such property. */
export const RELOAD_SENTINEL = "__pkmDesktopReloadPending";
export const RELOAD_SCRIPT =
  `window.${RELOAD_SENTINEL} = true; window.location.reload(); return true`;
/** Ready means a NEW document, with its app rendered, not a stale quick-open button. */
export const FRESH_DOCUMENT_SCRIPT =
  `return window.${RELOAD_SENTINEL} === undefined && document.readyState !== 'loading' && !!document.querySelector('button.quick-open')`;
/** The event must bubble: the app listens on window, some shells on document. */
export const SHORTCUT_SCRIPT =
  "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true }))";
/** The switcher's dialog only carries `open` after its own mount effect. */
export const SWITCHER_OPEN_SCRIPT =
  "return !!document.querySelector(\"dialog.switcher[open] input[aria-label='Find a note']\")";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** Navigation can replace the document between WebDriver commands. */
const transient = (error) => /no such frame|before the unload event|stale element/.test(String(error));

/** Reloads and waits until the new document has actually rendered the app. */
export async function reloadDocument(window) {
  await window.run(RELOAD_SCRIPT);
  await window.until(FRESH_DOCUMENT_SCRIPT);
}

/**
 * Sends Ctrl+K until the quick switcher is really open. The first dispatch
 * right after a reload can land before React attached its keydown effect;
 * retrying keeps the assertion intact (the switcher must open) and fails with
 * a clear message if the app never handles the shortcut.
 * @returns {number} the attempt on which the switcher opened.
 */
export async function openSwitcher(window, { attempts = 20, delay = 100 } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await window.run(SHORTCUT_SCRIPT);
    let open = false;
    try { open = Boolean(await window.run(SWITCHER_OPEN_SCRIPT)); } catch (error) {
      if (!transient(error)) throw error;
    }
    if (open) return attempt;
    if (attempt < attempts) await sleep(delay);
  }
  throw new Error(`Ctrl+K did not open the quick switcher after ${attempts} attempts`);
}
