import { useEffect, useRef } from "react";

/** Without a sign of the person for this long, the embers burn down. */
export const REST_AFTER = 60_000;
const SIGNS = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart", "focus"] as const;

/**
 * Marks the element with `data-resting` while nobody is there: the page is
 * hidden, its window is not the active one, or nothing was touched for a
 * minute. The style sheet stops the embers then, so an open Hearth draws
 * nothing. It sets an attribute and no state: a move of the mouse must not
 * render the dashboard.
 */
export function useHearthRest(on: boolean) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const node = root.current;
    if (!node || !on) return;
    let timer = 0, last = 0;
    const rest = () => { window.clearTimeout(timer); timer = 0; last = 0; node.dataset.resting = ""; };
    const wake = () => {
      if (document.visibilityState === "hidden" || !document.hasFocus()) return;
      const now = Date.now();
      // A moving mouse says so a hundred times a second; once a second is enough.
      if (timer && now - last < 1_000) return;
      last = now;
      delete node.dataset.resting;
      window.clearTimeout(timer);
      timer = window.setTimeout(rest, REST_AFTER);
    };
    const seen = () => { if (document.visibilityState === "hidden") rest(); else wake(); };
    if (document.visibilityState === "hidden" || !document.hasFocus()) rest(); else wake();
    for (const sign of SIGNS) window.addEventListener(sign, wake, { passive: true });
    window.addEventListener("blur", rest);
    document.addEventListener("visibilitychange", seen);
    return () => {
      window.clearTimeout(timer);
      delete node.dataset.resting;
      for (const sign of SIGNS) window.removeEventListener(sign, wake);
      window.removeEventListener("blur", rest);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [on]);
  return root;
}
