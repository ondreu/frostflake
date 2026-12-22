import type { ReactNode } from "react";
import { useNoteLinks } from "./context-panel";
import type { NoteHost } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { PhoneSheet } from "./phone-sheet";

export const linksAndInfo = () => t("panel.linksInfo", "Links & info");

/** The phone's "Links & info" (docs/design/side-panel.md, phase 5): the side panel's sections in a bottom sheet. */
export function NoteSheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  return <PhoneSheet title={linksAndInfo()} className="ctx" expandable onClose={onClose}>{children}</PhoneSheet>;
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

/** The number behind "Links" in the phone's note bar; nothing at zero. */
export function BacklinkCount({ host, path, revision, refresh }: { host: NoteHost; path: string; revision: string; refresh: number }) {
  const count = useNoteLinks(host, path, revision, refresh, { links: true, similar: false }).links?.backlinks.length ?? 0;
  return count ? <> {count}</> : null;
}
