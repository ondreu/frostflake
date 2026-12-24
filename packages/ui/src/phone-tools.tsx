import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from "react";
import { revealCaret, scrollerOf } from "./caret-view";
import { t } from "./i18n";
import { keyboardHeight, nativeInsets, onKeyboard, setKeyboard } from "./phone-insets";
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

/** By then a browser's own smooth scroll has arrived. */
const SLIDE_MS = 500;

/** Taller than any browser bar that slides in or out, lower than any keyboard. */
const KEYBOARD_MIN = 150;

/**
 * Follows the on-screen keyboard: `--keyboard-inset` is how much of the page it
 * lies over, so anything fixed to the bottom sits right above it. The Android
 * app says so itself (phone-insets.ts); in a browser it is measured.
 */
export function useKeyboardInset() {
  useEffect(() => {
    // Android's back puts the keyboard away but leaves the caret in the field.
    // Writing is over then: the toolbar goes and the note's bar returns.
    const stop = onKeyboard((height, before) => { if (nativeInsets() && !height && before > KEYBOARD_MIN) hideKeyboard(); });
    const viewport = window.visualViewport;
    let last = { width: window.innerWidth, height: viewport?.height ?? window.innerHeight };
    const update = () => {
      if (nativeInsets()) return;
      const now = { width: window.innerWidth, height: viewport?.height ?? window.innerHeight };
      if (now.width === last.width && (viewport?.scale ?? 1) === 1 && now.height - last.height > KEYBOARD_MIN) hideKeyboard();
      last = now;
      setKeyboard(viewport ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0);
    };
    update();
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      stop();
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, []);
}

/**
 * Keeps the caret above the toolbar and the keyboard: as they rise, as the
 * toolbar grows, as the caret moves, and as the note changes its height above
 * the caret (a paste that is drawn late, a picture that loads). It looks again
 * after a slide, which any other scroll stops on its way. A note the person
 * scrolls stays where they put it until they write again.
 */
function useCaretInSight(toolbar: RefObject<HTMLElement | null>) {
  useEffect(() => {
    let frame = 0;
    let smooth = false;
    let slid: ReturnType<typeof setTimeout> | undefined;
    let away = false;
    let settled = true;
    const again = () => { if (!away) later(); };
    const later = (gently = false) => {
      smooth ||= gently;
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        const gentle = smooth && !calm();
        smooth = false;
        revealCaret(keyboardHeight() + (toolbar.current?.offsetHeight ?? 0), gentle);
        // A slide can be stopped on its way, and the page may still settle after a key.
        if (gentle || !settled) { clearTimeout(slid); slid = setTimeout(() => { settled = true; again(); }, SLIDE_MS); }
      });
    };
    const moved = () => { away = false; settled = false; later(); };
    const covered = () => later(true);
    covered();
    const stop = onKeyboard(covered);
    const grown = new ResizeObserver(covered);
    if (toolbar.current) grown.observe(toolbar.current);
    const looked = (event: Event) => { if (!toolbar.current?.contains(event.target as Node)) away = true; };
    const taller = new ResizeObserver(again);
    const field = () => {
      taller.disconnect();
      const active = document.activeElement;
      if (!active) return;
      taller.observe(active);
      // What stands above the field may fill in late, such as the head of a day.
      for (let part: Element | null = active, box = scrollerOf(active); box && part && part !== box; part = part.parentElement) {
        for (const above of Array.from(part.parentElement?.children ?? [])) if (above !== part) taller.observe(above, { box: "border-box" });
      }
    };
    field();
    document.addEventListener("focusin", field);
    for (const event of ["touchmove", "wheel"] as const) document.addEventListener(event, looked, { passive: true });
    document.addEventListener("selectionchange", moved);
    document.addEventListener("input", moved);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(slid);
      stop();
      grown.disconnect();
      taller.disconnect();
      document.removeEventListener("focusin", field);
      for (const event of ["touchmove", "wheel"] as const) document.removeEventListener(event, looked);
      document.removeEventListener("selectionchange", moved);
      document.removeEventListener("input", moved);
    };
  }, [toolbar]);
}

const calm = () => document.documentElement.dataset.motion === "reduce" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;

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
  const tall = useRef(0);
  useCaretInSight(toolbar);

  // The toolbar's height, so the text above it can leave room as it grows.
  useLayoutEffect(() => {
    const node = toolbar.current;
    const root = document.documentElement;
    if (!node) return;
    let sliding: Animation | undefined;
    const measure = () => { if (sliding?.playState !== "running") root.style.setProperty("--toolbar-h", `${node.offsetHeight}px`); };
    measure();
    // More rows slide out from under the handle, and back, instead of jumping.
    const [from, to] = [tall.current, node.offsetHeight];
    tall.current = to;
    if (from && from !== to && !calm()) {
      sliding = node.animate({ height: [`${from}px`, `${to}px`] }, { duration: 220, easing: "cubic-bezier(.2, 0, 0, 1)" });
      sliding.onfinish = measure;
    }
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(node);
    return () => {
      observer?.disconnect();
      sliding?.cancel();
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
