// The AI workspace's small dialogs: a window on a computer, a sheet on a phone.
import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import { t } from "./i18n";
import { PhoneSheet } from "./phone-sheet";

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
