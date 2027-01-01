import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { t } from "./i18n";
import { Icon, type IconName } from "./icons";
import { slideHeight } from "./motion.ts";
import { phoneHistory, type CloseLayer } from "./phone-history.ts";

/** Lets Android's back gesture close what is open before it leaves the screen. */
export function usePhoneLayer(open: boolean, close: CloseLayer) {
  const latest = useRef(close);
  latest.current = close;
  useLayoutEffect(() => open ? phoneHistory().open(() => latest.current()) : undefined, [open]);
}

/** The drag, in pixels, that closes a sheet or opens it fully. */
const DRAG = 48;

/**
 * The phone's bottom sheet: menus, properties, links, capture and the chat.
 * Swipe down, tap outside, Escape or Android's back closes it. An
 * `expandable` sheet opens at half height and grows with a swipe up.
 * It sits above the on-screen keyboard.
 */
export function PhoneSheet({ title, label = title, onClose, expandable = false, full: startFull = false, className = "", actions, children }: {
  title?: string; label?: string;
  /** Return false to refuse, while something is being saved. */
  onClose: CloseLayer;
  expandable?: boolean; full?: boolean; className?: string; actions?: ReactNode; children: ReactNode;
}) {
  const [full, setFull] = useState(startFull);
  const sheet = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; y: number; moved: boolean } | null>(null);
  const swiped = useRef(false);
  /** Where its upper edge was before it got its other size. */
  const edge = useRef<number | null>(null);
  usePhoneLayer(true, onClose);
  useLayoutEffect(() => {
    const node = sheet.current, was = edge.current;
    edge.current = null;
    if (!node || was === null) return;
    node.style.transition = "none";
    node.style.transform = "";
    slideHeight(node, was - node.getBoundingClientRect().top);
    node.style.transition = "";
  }, [full]);
  function resize(next: boolean) {
    edge.current = sheet.current?.getBoundingClientRect().top ?? null;
    setFull(next);
  }
  /** Follows the finger, without a render; null lets it go back. */
  function pull(by: number | null) {
    const node = sheet.current;
    if (!node) return;
    node.style.transition = by === null ? "" : "none";
    node.style.transform = by ? `translateY(${by}px)` : "";
  }

  useEffect(() => {
    const trigger = document.activeElement;
    const node = sheet.current;
    if (node && !node.contains(document.activeElement)) node.focus({ preventScroll: true });
    return () => {
      // A command may already have moved focus on, for example into the note.
      const active = document.activeElement;
      if (active && active !== document.body && !node?.contains(active)) return;
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);

  function down(event: PointerEvent) {
    if ((event.target as HTMLElement).closest("header button")) return;
    swiped.current = false;
    drag.current = { pointer: event.pointerId, y: event.clientY, moved: false };
  }
  function move(event: PointerEvent) {
    const start = drag.current;
    if (!start || start.pointer !== event.pointerId) return;
    const by = event.clientY - start.y;
    if (!start.moved && Math.abs(by) < 6) return;
    if (!start.moved) { start.moved = true; (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId); }
    pull(Math.max(0, by));
  }
  function up(event: PointerEvent) {
    const start = drag.current;
    if (!start || start.pointer !== event.pointerId) return;
    drag.current = null;
    if (!start.moved) return;
    swiped.current = true;
    const by = event.clientY - start.y;
    if (by < -DRAG && expandable && !full) { resize(true); return; }
    if (by > DRAG && full && expandable && !startFull) { resize(false); return; }
    pull(null);
    if (by > DRAG) onClose();
  }
  function keys(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); return; }
    if (event.key !== "Tab") return;
    const stops = Array.from(sheet.current?.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], summary, [tabindex="0"]') ?? [])
      .filter((each) => each.offsetParent !== null);
    if (!stops.length) return;
    const at = stops.indexOf(document.activeElement as HTMLElement);
    if (event.shiftKey ? at <= 0 : at === stops.length - 1) {
      event.preventDefault();
      stops[event.shiftKey ? stops.length - 1 : 0].focus();
    }
  }
  const handleLabel = !expandable ? t("common.close", "Close")
    : full ? t("panel.sheetHalf", "Show less") : t("panel.sheetFull", "Show more");
  // React sends a portal's events to the component that rendered it: a tap in
  // the sheet must not reach the note under it.
  const inside = (event: SyntheticEvent) => event.stopPropagation();
  // The finger that opened the sheet (a long press) may still send its click;
  // it lands on whatever row or backdrop is now under it and must do nothing.
  const pressed = useRef(false);
  return createPortal(
    <div className="phone-sheet-layer" onPointerDownCapture={() => { pressed.current = true; }}
      onClickCapture={(event) => { if (event.detail && !pressed.current) { event.preventDefault(); event.stopPropagation(); } }}
      onPointerDown={inside} onPointerUp={inside} onClick={inside} onKeyDown={inside} onFocus={inside} onBlur={inside}>
      <div className="note-sheet-backdrop" aria-hidden="true" onClick={() => onClose()} />
      <div ref={sheet} className={`note-sheet phone-sheet ${className}`.trim()} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}
        data-size={full ? "full" : "half"} data-expandable={expandable || undefined}
        onKeyDown={keys}>
        <div className="phone-sheet-grab" onPointerDown={down} onPointerMove={move} onPointerUp={up}
          onPointerCancel={() => { drag.current = null; pull(null); }}>
          <button type="button" className="note-sheet-handle" aria-label={handleLabel} aria-expanded={expandable ? full : undefined}
            onClick={() => { if (swiped.current) { swiped.current = false; return; } if (expandable) resize(!full); else onClose(); }}><i aria-hidden="true" /></button>
          {title && <header className="note-sheet-head">
            <h2>{title}</h2>
            {actions}
            {expandable && <button type="button" className="icobtn" aria-label={t("common.close", "Close")} onClick={() => onClose()}><Icon name="x" /></button>}
          </header>}
        </div>
        <div className="note-sheet-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/** One row of a sheet menu. `checked` makes it a radio choice; `danger` sets a destructive action apart. */
export type SheetItem = {
  id: string; label: string; icon?: IconName; /** A type's colour. */ iconColor?: string; checked?: boolean; disabled?: boolean; hint?: string; /** A line under the label. */ detail?: string; danger?: boolean;
  /** Rows of one group stand together under its name. */ group?: string; onSelect: () => void;
};

/** A menu in a bottom sheet: 48px rows, arrow keys, closed by choosing. */
export function SheetMenu({ title, label = title, head, items, onClose }: { title?: string; label?: string; /** Over the rows, such as a field that narrows them. */ head?: ReactNode; items: SheetItem[]; onClose: () => void }) {
  const list = useRef<HTMLDivElement>(null);
  const keys = useCallback((event: KeyboardEvent) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const all = Array.from(list.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? []);
    const at = all.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? all.length - 1
      : (at + (event.key === "ArrowDown" ? 1 : -1) + all.length) % all.length;
    all[next]?.focus();
  }, []);
  return (
    <PhoneSheet title={title} label={label} onClose={onClose}>
      {head}
      <div role="menu" aria-label={label} className="sheet-menu" ref={list} onKeyDown={keys}>
        {items.map((item, index) => <Fragment key={item.id}>
          {item.group && item.group !== items[index - 1]?.group && <div className="sheet-group" role="presentation">{item.group}</div>}
          <button type="button" role={item.checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={item.checked}
            data-sheet-item={item.id} disabled={item.disabled} className={item.danger ? "danger" : undefined} aria-label={item.label}
            onClick={() => { item.onSelect(); onClose(); }}>
            {item.icon ? <Icon name={item.icon} color={item.iconColor} /> : <span className="menu-gap" aria-hidden="true" />}
            <span>{item.label}{item.detail && <small className="sheet-detail">{item.detail}</small>}</span>
            {item.hint && <small>{item.hint}</small>}
            {item.checked && <Icon name="check" className="menu-check" />}
          </button>
        </Fragment>)}
      </div>
    </PhoneSheet>
  );
}
