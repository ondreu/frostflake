import { badgeText } from "./tasks-model.ts";
import { FileIcon } from "./file-icon";
import type { ReactNode } from "react";
import { t } from "./i18n";
import { Icon, type IconName } from "./icons";
import { shownPath } from "./note-names.ts";
import { noteLabel } from "./search-view.ts";

/** What the phone shell puts on whichever home page is chosen. */
export type HomeParts = { showNote: (path?: string) => void; tiles: ReactNode; menu: ReactNode; pinned: ReactNode };

/** Quick access on the phone: the way to the other screens, pinned notes, and the notes opened last. */
export function PhoneQuick({ parts, vault, status, recent, typeOf, onOpen }: {
  parts: HomeParts; vault: ReactNode; status?: ReactNode; recent: string[]; typeOf?: (path: string) => string | null; onOpen: (path: string) => void;
}) {
  const shown = recent.filter((path) => !typeOf || typeOf(path) !== null).slice(0, 8);
  return <div className="phone-quick">
    <header className="phone-home">
      <div className="phone-vault"><h1 className="visually-hidden">{t("workspace.quick", "Quick access")}</h1>{vault}</div>
      {status && <div className="phone-sync">{status}</div>}
      {parts.menu}
    </header>
    {parts.tiles}
    {parts.pinned}
    <section className="phone-card" aria-labelledby="phone-recent">
      <h2 id="phone-recent" className="cap">{t("quick.recent", "Recent")}</h2>
      {shown.map((path) => <button key={path} type="button" className="row" title={shownPath(path)} data-open-path={path} onClick={() => onOpen(path)}>
        <FileIcon path={path} name={/\.(base|csv)$/i.test(path) ? "table" : "file"} /><span>{noteLabel(path)}</span>
        <small>{typeOf ? typeOf(path) : path.split("/").slice(0, -1).join("/")}</small></button>)}
      {!shown.length && <p className="instruction">{t("phone.noRecent", "Notes you open show up here.")}</p>}
    </section>
  </div>;
}

export function PhoneTiles({ tiles, onChoose }: { tiles: { id: string; label: string; icon: IconName; badge?: number; badgeLabel?: string }[]; onChoose: (id: string) => void }) {
  if (!tiles.length) return null;
  return <nav className="phone-tiles" aria-label={t("phone.more", "More screens")}>
    {tiles.map((tile) => <button key={tile.id} type="button" data-tile={tile.id} onClick={() => onChoose(tile.id)}>
      <Icon name={tile.icon} /><span>{tile.label}</span>
      {!!tile.badge && <em className="badge" aria-label={tile.badgeLabel ?? t("phone.badge", "{count} new", { count: tile.badge })}>{badgeText(tile.badge)}</em>}
    </button>)}
  </nav>;
}
