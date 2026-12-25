import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { anchorFloating, type Box } from "./menu-anchor";

// The one menu of tables and embeds in a note: beside its button or the
// pointer on a wide window, a sheet from the bottom edge on a phone.

export type PopItem = "-" | {
  label: string;
  icon?: IconName;
  /** Drawn in the icon's place. */
  mark?: ReactNode;
  /** One of a set: whether it is the chosen one. */
  checked?: boolean;
  run?: () => void;
  /** Opens these in place of the menu, with a way back. */
  items?: PopItem[];
  disabled?: boolean;
  danger?: boolean;
  /** A stable name for tests: `data-menu-item`. */
  id?: string;
};

export type MenuPoint = { left: number; top: number; right: number; bottom: number; width: number; height: number };
export const pointBox = (x: number, y: number): MenuPoint => ({ left: x, right: x, top: y, bottom: y, width: 0, height: 0 });

/** Where a menu or dialog is drawn: in the modal dialog on top, which makes the page under it inert, or in the page. */
export function topLayer(): Element {
  const open = document.querySelectorAll("dialog:modal");
  return open[open.length - 1] ?? document.body;
}

const stop = (event: SyntheticEvent) => event.stopPropagation();

export function PopMenu({ at, items, label, start = false, onClose }: {
  at: Box; items: PopItem[]; label: string;
  /** Its button stands at the start of a line: the menu starts where the button does. */
  start?: boolean;
  onClose: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const [inner, setInner] = useState<PopItem[] | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const shown = inner ?? items;
  const [layer] = useState(topLayer);
  const came = useRef<HTMLElement | null>(null);
  if (!place && !came.current && document.activeElement !== document.body) came.current = document.activeElement as HTMLElement | null;

  useLayoutEffect(() => {
    const size = menu.current?.getBoundingClientRect();
    if (!size) return;
    // Under its button the menu ends where the button does; at the pointer it starts there.
    const { top, right, bottom, width, height } = at;
    setPlace(anchorFloating({ left: width && !start ? right - size.width : at.left, top, right, bottom, width, height }, size,
      { width: window.innerWidth, height: window.innerHeight }));
    // Placed once for each list it shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inner]);
  // Only now: a menu still hidden takes no focus, and its keys would go to what is under it.
  useLayoutEffect(() => {
    if (place) menu.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [place]);

  useEffect(() => {
    const opener = came.current;
    const outside = (event: Event) => { if (!menu.current?.contains(event.target as Node)) close.current(); };
    // The phone's sheet stays while the keyboard leaves and the note settles.
    // Elsewhere it closes once what its button stands in scrolls on from here and takes the button along.
    // The end of a scroll from before the press is told late but changes nothing any more. The button's
    // place alone would not do: it may still be gliding there, in a list that has just grown.
    const stood = new Map<Element, [number, number]>();
    for (let around = at.width ? opener?.parentElement : null; around; around = around.parentElement) stood.set(around, [around.scrollTop, around.scrollLeft]);
    const moved = (event: Event) => {
      if (!stood.size) return true;
      const pane = event.target instanceof Element ? event.target : document.scrollingElement;
      const from = pane && stood.get(pane);
      if (!from || (Math.abs(pane.scrollTop - from[0]) <= 2 && Math.abs(pane.scrollLeft - from[1]) <= 2)) return false;
      const now = opener!.getBoundingClientRect();
      return !now.width || Math.abs(now.top - at.top) > 2 || Math.abs(now.right - at.right) > 2;
    };
    const scrolled = (event: Event) => { if (!window.matchMedia("(max-width: 600px)").matches && moved(event)) outside(event); };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("scroll", scrolled, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", scrolled, true);
      if (opener?.isConnected && document.activeElement === document.body) opener.focus({ preventScroll: true });
    };
  }, []);

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); onClose(); return; }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const buttons = Array.from(menu.current!.querySelectorAll<HTMLElement>("button:not(:disabled)"));
    const next = buttons.indexOf(document.activeElement as HTMLElement) + step;
    buttons[(next + buttons.length) % buttons.length]?.focus();
  }

  return createPortal(<>
    <div className="pop-shade" />
    <div ref={menu} className="pop-menu" role="menu" aria-label={label} style={place ?? { left: 0, top: 0, visibility: "hidden" }}
      onKeyDown={onKey} onClick={stop} onPointerDown={stop} onMouseDown={stop} onContextMenu={(event) => { event.preventDefault(); stop(event); }}>
      {inner && <button type="button" role="menuitem" className="pop-back" onClick={() => setInner(null)}><Icon name="chevron" /> {t("common.back", "Back")}</button>}
      {shown.map((item, index) => item === "-" ? <hr key={index} /> : (
        <button key={item.label} type="button" role={item.checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={item.checked} disabled={item.disabled} data-menu-item={item.id}
          className={item.danger ? "danger" : undefined} aria-haspopup={item.items ? "menu" : undefined}
          onClick={() => {
            if (item.items) { setInner(item.items); return; }
            onClose();
            item.run?.();
          }}>
          {item.mark}{item.icon && <Icon name={item.icon} />}<span>{item.label}</span>{item.checked && <Icon name="check" />}{item.items && <Icon name="chevron" />}
        </button>
      ))}
    </div>
  </>, layer);
}
