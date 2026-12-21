import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useNoteLinks } from "./context-panel";
import type { NoteHost } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";

export const linksAndInfo = () => t("panel.linksInfo", "Links & info");

/**
 * The phone's "Links & info" (docs/design/side-panel.md, phase 5): a bottom
 * sheet with the side panel's sections. It opens at half height; the handle
 * (tap or swipe up) makes it full, swipe down or Escape closes it.
 */
export function NoteSheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const [full, setFull] = useState(false);
  const sheet = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; y: number } | null>(null);
  useEffect(() => { sheet.current?.focus(); }, []);
  const release = (event: PointerEvent) => {
    const start = drag.current;
    if (!start || start.pointer !== event.pointerId) return;
    drag.current = null;
    const moved = event.clientY - start.y;
    if (moved < -40) setFull(true);
    else if (moved > 40) { if (full) setFull(false); else onClose(); }
  };
  return (
    <>
      <div className="note-sheet-backdrop" aria-hidden="true" onClick={onClose} />
      <div ref={sheet} className="ctx note-sheet" role="dialog" aria-modal="true" aria-label={linksAndInfo()} tabIndex={-1}
        data-size={full ? "full" : "half"}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          event.preventDefault();
          onClose();
        }}>
        <button type="button" className="note-sheet-handle" aria-expanded={full}
          aria-label={full ? t("panel.sheetHalf", "Show less") : t("panel.sheetFull", "Show more")}
          onClick={() => setFull(!full)}
          onPointerDown={(event) => { drag.current = { pointer: event.pointerId, y: event.clientY }; }}
          onPointerUp={release} onPointerCancel={() => { drag.current = null; }}><i aria-hidden="true" /></button>
        <header className="note-sheet-head">
          <h2>{linksAndInfo()}</h2>
          <button type="button" className="icobtn" aria-label={t("common.close", "Close")} onClick={onClose}><Icon name="x" /></button>
        </header>
        <div className="note-sheet-body">{children}</div>
      </div>
    </>
  );
}

/** At the end of a note on the phone: how many notes link here; opens "Links & info". Hidden at zero. */
export function BacklinkChip({ host, path, revision, refresh, onOpen }: {
  host: NoteHost; path: string; revision: string; refresh: number; onOpen: () => void;
}) {
  const { links } = useNoteLinks(host, path, revision, refresh, { links: true, similar: false });
  const count = links?.backlinks.length ?? 0;
  if (!count) return null;
  return (
    <button type="button" className="backlink-chip" onClick={onOpen}>
      <Icon name="link" />{count === 1 ? t("panel.backlinkOne", "1 backlink") : t("panel.backlinkMany", "{count} backlinks", { count })}
    </button>
  );
}
