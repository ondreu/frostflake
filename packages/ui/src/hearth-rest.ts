import { useEffect, useRef } from "react";

/** Without a sign of the person for this long, the embers burn down. */
export const REST_AFTER = 60_000;
const SIGNS = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart", "focus"] as const;

type Watcher = { rest(): void; wake(): void };
const watchers = new Set<Watcher>();
let resting = false, timer = 0, last = 0;

function rest() {
  window.clearTimeout(timer); timer = 0; last = 0;
  if (resting) return;
  resting = true;
  for (const watcher of watchers) watcher.rest();
}
function wake() {
  if (document.visibilityState === "hidden" || !document.hasFocus()) return;
  const now = Date.now();
  // A moving mouse says so a hundred times a second; once a second is enough.
  if (timer && now - last < 1_000) return;
  last = now;
  window.clearTimeout(timer);
  timer = window.setTimeout(rest, REST_AFTER);
  if (!resting) return;
  resting = false;
  for (const watcher of watchers) watcher.wake();
}
function seen() { if (document.visibilityState === "hidden") rest(); else wake(); }

/**
 * Says when nobody is there: the page is hidden, its window is not the active
 * one, or nothing was touched for a minute. It says at once how it is now. One
 * set of listeners serves all who ask, and none stays when nobody asks.
 */
export function watchPerson(onRest: () => void, onWake: () => void): () => void {
  const watcher: Watcher = { rest: onRest, wake: onWake };
  watchers.add(watcher);
  if (watchers.size === 1) {
    for (const sign of SIGNS) window.addEventListener(sign, wake, { passive: true });
    window.addEventListener("blur", rest);
    document.addEventListener("visibilitychange", seen);
    resting = false;
  }
  if (document.visibilityState === "hidden" || !document.hasFocus()) rest(); else wake();
  if (resting) onRest(); else onWake();
  return () => {
    watchers.delete(watcher);
    if (watchers.size) return;
    window.clearTimeout(timer); timer = 0; last = 0;
    for (const sign of SIGNS) window.removeEventListener(sign, wake);
    window.removeEventListener("blur", rest);
    document.removeEventListener("visibilitychange", seen);
  };
}

/**
 * Marks the element with `data-resting` while nobody is there. The style sheet
 * stops the embers then, so an open Hearth draws nothing. It sets an attribute
 * and no state: a move of the mouse must not render the dashboard.
 */
export function useHearthRest(on: boolean) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const node = root.current;
    if (!node || !on) return;
    const stop = watchPerson(() => { node.dataset.resting = ""; }, () => { delete node.dataset.resting; });
    return () => { stop(); delete node.dataset.resting; };
  }, [on]);
  return root;
}
