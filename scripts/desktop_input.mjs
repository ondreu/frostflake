#!/usr/bin/env node
// Deterministic WebDriver fill for a React-controlled text input.
//
// The welcome form's name field starts with the default "Notes". WebDriver's
// clear() plus /element/value typing can lose a race with a late React render
// that re-commits that default: the typed name is then appended to it, so the
// second window of desktop_server_setup.mjs created "NotesSecond" instead of
// "Second" (CI run 50034285396) and the header wait timed out.
//
// The form also mounts just after the welcome choice is clicked. A value set
// before React attaches its input listener is lost on the next render (CI run
// 50041700882, first window stayed on "Notes"). Re-apply on every poll and
// wait for the app's own path hint to show the name: that hint is rendered
// from React state, so it proves the name is committed before Create vault.
export const SET_AND_SETTLED_SCRIPT = `const input = document.querySelector(arguments[0]);
  if (!input) return false;
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, arguments[1]);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return input.value === arguments[1]
    && [...document.querySelectorAll('.welcome-location')]
      .some((hint) => hint.textContent.includes(arguments[1]));`;

/** Fill a controlled input and wait until both DOM and app state agree. */
export async function setControlledInput(window, selector, value) {
  await window.until(SET_AND_SETTLED_SCRIPT, selector, value);
}
