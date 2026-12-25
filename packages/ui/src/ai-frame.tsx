// The AI workspace's small dialogs and menus: a window or a menu on a computer, a sheet on a phone.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { PhoneSheet, SheetMenu } from "./phone-sheet";

export function AiDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const phone = !!document.querySelector(".phone-shell");
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => { if (element?.open) element.close(); };
  }, []);
  if (phone) return createPortal(<PhoneSheet title={title} full className="ai-sheet" onClose={onClose}><div className="ai-dialog-body">{children}</div></PhoneSheet>,
    document.querySelector(".phone-shell")!);
  return createPortal(<dialog ref={dialog} className="ai-dialog" aria-label={title} onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <header><h2>{title}</h2><button type="button" className="icobtn" aria-label={t("common.close", "Close")} onClick={onClose}><Icon name="x" /></button></header>
    <div className="ai-dialog-body">{children}</div>
  </dialog>, document.body);
}

export type DotsItem = { id: string; label: string; icon: IconName; danger?: boolean; disabled?: boolean; onSelect: () => void };

/** The small button with three dots, and its menu. Nothing is drawn when there is nothing to choose. */
export function DotsMenu({ label, title = label, items }: { label: string; title?: string; items: DotsItem[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const phone = !!document.querySelector(".phone-shell");
  useEffect(() => {
    if (!open || phone) return;
    box.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const away = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open, phone]);
  if (!items.length) return null;
  function keys(event: KeyboardEvent) {
    if (!open || phone) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); button.current?.focus(); }
    if (event.key === "Tab") setOpen(false);
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const all = Array.from(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []);
    all[(all.indexOf(document.activeElement as HTMLElement) + (event.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
  }
  return <div className="ai-plus ai-dots" ref={box} onKeyDown={keys}>
    <button type="button" ref={button} className="icobtn" aria-label={label} title={title} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="dots" /></button>
    {open && !phone && <div className="ai-menu down" role="menu" aria-label={label}>{items.map((item) =>
      <button key={item.id} type="button" role="menuitem" disabled={item.disabled} className={item.danger ? "danger" : undefined}
        onClick={() => { setOpen(false); button.current?.focus(); item.onSelect(); }}><Icon name={item.icon} /><span>{item.label}</span></button>)}</div>}
    {open && phone && <SheetMenu title={title} label={label} items={items} onClose={() => setOpen(false)} />}
  </div>;
}
