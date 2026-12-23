import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { t } from "./i18n";

// A full-screen view over the app: an artefact frame or a Markdown table.
// It is a modal dialog: focus moves into it when it opens (to Close) and
// returns to the element that opened it when it closes. Escape closes it.
// It is drawn in place with `position: fixed` (no ancestor of a note unit
// sets a transform), and clicks and keys inside it stop here, so they do not
// reach the note unit around the button that opened it (which would start
// an edit).

/** Whether a press is on the backdrop, which counts as the dialog itself. */
function beside(event: PointerEvent<HTMLDialogElement>) {
  const box = event.currentTarget.getBoundingClientRect();
  return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
}

export function FullScreen({ title, onClose, children, edgeToEdge = false, window: windowed = false }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  edgeToEdge?: boolean;
  /** A window over the app, which stays in sight around it; a press beside it closes it. */
  window?: boolean;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const surface = dialog.current;
    if (surface && !surface.open) surface.showModal();
    close.current?.focus();
    return () => {
      if (surface?.open) surface.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  }

  return (
    <dialog ref={dialog} aria-modal="true" aria-label={title} className={`fullscreen${edgeToEdge ? " fullscreen-grid" : ""}${windowed ? " fullscreen-window" : ""}`}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={onKeyDown} onClick={(event: MouseEvent) => event.stopPropagation()}
      onPointerDown={(event) => { if (windowed && event.target === event.currentTarget && beside(event)) onClose(); }}>
      <header className="fullscreen-bar">
        <h2>{title}</h2>
        <button ref={close} type="button" className="secondary" onClick={onClose}>{t("common.close", "Close")}</button>
      </header>
      <div className="fullscreen-body">{children}</div>
    </dialog>
  );
}
