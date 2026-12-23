// What of the page the system covers: the status bar, the gesture bar and the
// on-screen keyboard. The Android app draws from edge to edge and tells the
// page these itself (apps/desktop/src/phone-shell.ts); a browser has env() and
// its visual viewport.

/** In CSS pixels; `ms` is how long the keyboard takes to get there. */
export type PhoneInsets = { top: number; bottom: number; keyboard: number; ms: number };

let native = false;
let keyboard = 0;
const listeners = new Set<(height: number, before: number) => void>();

/** Runs when the keyboard's height over the page changes. */
export function onKeyboard(listener: (height: number, before: number) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const keyboardHeight = () => keyboard;
/** The app itself says where the keyboard is, so nothing is measured. */
export const nativeInsets = () => native;

export function setKeyboard(height: number, ms = 0): void {
  if (height === keyboard) return;
  const before = keyboard;
  keyboard = height;
  const { style } = document.documentElement;
  style.setProperty("--keyboard-inset", `${height}px`);
  if (ms) style.setProperty("--keyboard-ms", `${ms}ms`); else style.removeProperty("--keyboard-ms");
  // A browser moves what it shows by itself; in the app the page makes the room (phone.css).
  document.documentElement.toggleAttribute("data-keyboard", native && height > 0);
  for (const listener of listeners) listener(height, before);
}

export function setPhoneInsets({ top, bottom, keyboard: height, ms }: PhoneInsets): void {
  native = true;
  const { style } = document.documentElement;
  style.setProperty("--safe-top", `${top}px`);
  // The keyboard has the gesture bar under itself.
  style.setProperty("--safe-bottom", `${height ? 0 : bottom}px`);
  setKeyboard(height, ms);
}
