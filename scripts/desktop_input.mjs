#!/usr/bin/env node
// Deterministic WebDriver fill for a React-controlled text input.
//
// The welcome form's name field starts with the default "Notes". WebDriver's
// clear() plus /element/value typing can lose a race with a late React render
// that re-commits that default: the typed name is then appended to it, so the
// second window of desktop_server_setup.mjs created "NotesSecond" instead of
// "Second" (CI run 50034285396) and the header wait timed out. Set the value
// in one execute through the native prototype setter and a bubbling input
// event, then wait for the DOM to agree before the harness submits the form.
export const SET_INPUT_SCRIPT = `const input = document.querySelector(arguments[0]);
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, arguments[1]);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;`;

export const VALUE_EQUALS_SCRIPT = `return document.querySelector(arguments[0])?.value === arguments[1];`;

/** Fill a controlled input and wait until its DOM value is the requested one. */
export async function setControlledInput(window, selector, value) {
  await window.run(SET_INPUT_SCRIPT, selector, value);
  await window.until(VALUE_EQUALS_SCRIPT, selector, value);
}
