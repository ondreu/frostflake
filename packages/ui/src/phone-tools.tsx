import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { t } from "./i18n";
import { SWIPE_THRESHOLD, sheetRows, stepSheet, tapSheet, type SheetState } from "./sheet-state";

/** One tool of the phone's formatting toolbar. */
export type PhoneTool = { id: string; name: string; label: ReactNode; pressed?: boolean; disabled?: boolean; menu?: boolean; run: () => void };

const HANDLE_LABEL: Record<SheetState, string> = {
  compact: t("tools.more", "Show more tools"),
  half: t("tools.all", "Show all tools"),
  full: t("tools.fewer", "Show fewer tools"),
};

/** How far a finger may wander, in pixels, and still tap. */
const TAP_SLOP = 8;

/** Taller than any browser bar that slides in or out, lower than any keyboard. */
const KEYBOARD_MIN = 150;

/**
 * Follows the on-screen keyboard: `--keyboard-inset` is its height where the
 * browser lays it over the page (Chrome), and 0 where the window shrinks
 * (the Android app), so anything fixed to the bottom sits right above it.
 */
export function useKeyboardInset() {
  useEffect(() => {
    const viewport = window.visualViewport;
    let last = { width: window.innerWidth, height: viewport?.height ?? window.innerHeight };
    const update = () => {
      // Android's back puts the keyboard away but leaves the caret in the field.
      // Writing is over then: the toolbar goes and the note's bar returns.
      const now = { width: window.innerWidth, height: viewport?.height ?? window.innerHeight };
      if (now.width === last.width && (viewport?.scale ?? 1) === 1 && now.height - last.height > KEYBOARD_MIN) hideKeyboard();
      last = now;
      const inset = viewport ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
      document.documentElement.style.setProperty("--keyboard-inset", `${inset}px`);
    };
    update();
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, []);
}

/** True while a field that `wanted` accepts, or the toolbar itself, has focus. */
export function useFieldFocus(wanted: (element: HTMLElement) => boolean): boolean {
  const [focused, setFocused] = useState(false);
  const test = useRef(wanted);
  test.current = wanted;
  useEffect(() => {
    const check = () => {
      const active = document.activeElement as HTMLElement | null;
      setFocused(!!active && (test.current(active) || !!active.closest(".markdown-toolbar")));
    };
    // After the event: focusout runs before the next element has focus.
    const later = () => { window.setTimeout(check, 0); };
    check();
    document.addEventListener("focusin", check);
    document.addEventListener("focusout", later);
    return () => {
      document.removeEventListener("focusin", check);
      document.removeEventListener("focusout", later);
    };
  }, []);
  return focused;
}

/**
 * The formatting toolbar on the keyboard, the same for Preview and Source. It
 * has three states (sheet-state.ts): one row, two rows, and every tool with
 * its name. Swipe up or press the handle to open it, swipe down to step back.
 */
export function PhoneTools({ label, rows: all, source = false }: { label: string; rows: readonly (readonly PhoneTool[])[]; source?: boolean }) {
  const [state, setState] = useState<SheetState>("compact");
  const toolbar = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number } | null>(null);
  const swiped = useRef(false);
  const rowsId = useId();

  // The toolbar's height, so the text above it can leave room as it grows.
  useLayoutEffect(() => {
    const node = toolbar.current;
    const root = document.documentElement;
    if (!node) return;
    const measure = () => root.style.setProperty("--toolbar-h", `${node.offsetHeight}px`);
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(node);
    return () => {
      observer?.disconnect();
      root.style.removeProperty("--toolbar-h");
    };
  }, [state]);

  // A vertical drag of at least the threshold moves one state. The click that
  // follows any drag is swallowed, so a swipe given up halfway formats nothing.
  function move(event: PointerEvent) {
    if (!drag.current) return;
    const delta = event.clientY - drag.current.y;
    if (Math.abs(delta) >= TAP_SLOP) swiped.current = true;
    if (Math.abs(delta) < SWIPE_THRESHOLD) return;
    drag.current = null;
    setState((now) => stepSheet(now, delta));
  }
  const end = () => { drag.current = null; };
  const keep = (event: { preventDefault: () => void }) => event.preventDefault();

  return (
    <div className="markdown-toolbar phone-tools" data-markdown-toolbar={source ? "" : undefined} data-state={state} role="toolbar" aria-label={label} ref={toolbar}
      onPointerDown={(event) => { event.stopPropagation(); swiped.current = false; drag.current = { y: event.clientY }; }}
      onPointerMove={move} onPointerUp={end} onPointerCancel={end} onMouseDown={keep}
      onClickCapture={(event) => {
        if (!swiped.current) return;
        swiped.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}>
      <button type="button" className="tool-handle" aria-label={HANDLE_LABEL[state]} title={HANDLE_LABEL[state]}
        aria-expanded={state !== "compact"} aria-controls={rowsId} onClick={() => setState(tapSheet(state))}>
        <i aria-hidden="true" />
      </button>
      <div className="tool-rows" id={rowsId}>
        {sheetRows(state, all).map((row, at) => (
          <div className="tool-row" key={at}>
            {row.map((tool) => (
              <button key={tool.id} type="button" aria-label={tool.name} title={tool.name} aria-pressed={tool.pressed}
                aria-haspopup={tool.menu ? "dialog" : undefined} disabled={tool.disabled} onClick={tool.run}>
                <b aria-hidden="true">{tool.label}</b>
                {state === "full" && <small aria-hidden="true">{tool.name}</small>}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Puts the keyboard away; the note stays where it was. */
export function hideKeyboard() {
  (document.activeElement as HTMLElement | null)?.blur();
}
