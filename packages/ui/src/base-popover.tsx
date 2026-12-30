import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { t } from "./i18n";
import { Icon, type IconName } from "./icons";
import { anchorFloating, type Box } from "./menu-anchor.ts";
import { usePhoneLayer } from "./phone-sheet";

// The one surface every Bases menu, setting and value editor opens in: under
// its control on the desktop, a bottom sheet on a phone. A modal <dialog>
// gives both the top layer, a focus trap, Escape, and focus back on close.

export function boxOf(element: Element): Box {
  const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
  return { left, top, right, bottom, width, height };
}

export function Popover({ label, anchor, sheet, wide = false, asks = false, title, onBack, onClose, onDismiss, children }: {
  label: string;
  /** The control it belongs to; without one it opens in the middle. */
  anchor?: Box;
  sheet: boolean;
  wide?: boolean;
  /** It has its own Cancel and confirm buttons, so a sheet shows no Done. */
  asks?: boolean;
  /** Shown as a heading; a sheet always has one. */
  title?: string;
  onBack?: () => void;
  /** A click outside, or Done: what was entered counts. */
  onClose: () => void;
  /** Escape; without it, the same as a click outside. */
  onDismiss?: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Back closes the sheet, not the window under it.
  usePhoneLayer(sheet, onClose);
  useEffect(() => {
    const trigger = document.activeElement;
    const element = dialog.current;
    if (element && !element.open) {
      element.showModal();
      // showModal focuses the first control, which may be a chip's remove button.
      element.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
    return () => {
      element?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  const at = anchor && `${anchor.left}:${anchor.top}`;
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (sheet || !anchor) { element.style.left = ""; element.style.top = ""; return; }
    const place = () => {
      const { left, top } = anchorFloating(anchor, { width: element.offsetWidth, height: element.offsetHeight },
        { width: innerWidth, height: innerHeight });
      element.style.left = `${left}px`;
      element.style.top = `${top}px`;
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(element);
    window.addEventListener("resize", place);
    return () => { watch.disconnect(); window.removeEventListener("resize", place); };
  }, [sheet, at]);
  return (
    <dialog ref={dialog} className={`bv-pop${sheet ? " bv-sheet" : anchor ? "" : " bv-center"}${wide ? " bv-wide" : ""}`} aria-label={label}
      // React hands these to the window it was opened from as well, which would close with it.
      onCancel={(event) => { event.preventDefault(); event.stopPropagation(); (onDismiss ?? onClose)(); }} onClose={(event) => event.stopPropagation()}
      onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="bv-pop-in">
        {(sheet || title) && (
          <header className="bv-pop-head">
            {onBack && <button type="button" className="icobtn bv-back" aria-label={t("common.back", "Back")} onClick={onBack}><Icon name="chevron" /></button>}
            <h2>{title ?? label}</h2>
            {sheet && !asks && <button type="button" className="ghost" onClick={onClose}>{t("common.done", "Done")}</button>}
          </header>
        )}
        {children}
      </div>
    </dialog>
  );
}

/** One row of a menu. */
export function MenuItem({ icon, iconColor, label, detail, danger, pressed, disabled, onClick }: {
  icon?: IconName; iconColor?: string; label: ReactNode; detail?: ReactNode; danger?: boolean; pressed?: boolean; disabled?: boolean;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button type="button" className={`bv-item${danger ? " bv-danger" : ""}`} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      {icon && <Icon name={icon} color={iconColor} />}<span className="bv-item-label">{label}</span>
      {detail !== undefined && <span className="bv-item-detail">{detail}</span>}
      {pressed && <Icon name="check" className="bv-item-check" />}
    </button>
  );
}
