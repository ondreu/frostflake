import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";

// A full-screen view over the app: an artefact frame or a Markdown table.
// It is a modal dialog: focus moves into it when it opens (to Close) and
// returns to the element that opened it when it closes. Escape closes it.
// It is drawn in place with `position: fixed` (no ancestor of a note unit
// sets a transform), and clicks and keys inside it stop here, so they do not
// reach the note unit around the button that opened it (which would start
// an edit).

export function FullScreen({ title, onClose, children }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const close = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    close.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fullscreen"
      onKeyDown={onKeyDown} onClick={(event: MouseEvent) => event.stopPropagation()}>
      <header className="fullscreen-bar">
        <h2>{title}</h2>
        <button ref={close} type="button" className="secondary" onClick={onClose}>Close</button>
      </header>
      <div className="fullscreen-body">{children}</div>
    </div>
  );
}
