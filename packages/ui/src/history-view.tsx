import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { byDay, dayName } from "./history-changes.ts";
import { clockTime, dateTime, shortDate } from "./date-format.ts";
import { moment } from "./timeline.ts";
import { t } from "./i18n";
import { Icon } from "./icons";
import "./version-history.css";

// The look every version history shares: the versions by day on the left, the
// chosen one beside them, and the way back to it below. On a phone the list
// comes first and a chosen version takes its place.

export type VersionItem = {
  revision: string;
  time: string;
  device?: string;
  /** What changed in it, in a few words; undefined while that is worked out. */
  words?: string;
  /** Holds what the file holds now. */
  now?: boolean;
  /** Where it is kept, for whoever needs to tell. */
  source?: string;
  kind?: string;
};

/** "Today, 3:04 PM": how a version is called wherever it stands alone. */
export function versionName(time: string): string {
  const at = moment(time);
  const day = dayName(at, Date.now(), shortDate);
  return day ? t("history.dayAt", "{day}, {time}", { day, time: clockTime(at) }) : t("history.noTime", "Time not known");
}

/** The same inside a sentence, after "from". */
export const versionFrom = (time: string): string => Number.isFinite(moment(time)) ? versionName(time) : t("history.noTimeFrom", "an unknown time");

function When({ time }: { time: string }) {
  const at = moment(time);
  return Number.isFinite(at) ? <time dateTime={new Date(at).toISOString()} title={dateTime(at)}>{clockTime(at)}</time> : <span>{t("history.noTime", "Time not known")}</span>;
}

export function VersionList({ items, top, selected, busy, onChoose, onSeen }: {
  items: VersionItem[];
  /** The file as it is now, where no version holds the same. */
  top?: { words?: string };
  selected: string | null;
  busy: boolean;
  onChoose: (revision: string) => void;
  /** A row came into sight: its words are wanted. */
  onSeen?: (revision: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const seen = useRef(onSeen);
  seen.current = onSeen;
  const shown = items.map(({ revision }) => revision).join();
  useEffect(() => {
    if (!list.current || !seen.current) return;
    const watch = new IntersectionObserver((entries) => {
      for (const { isIntersecting, target } of entries) if (isIntersecting) seen.current?.((target as HTMLElement).dataset.revision!);
    }, { rootMargin: "120px" });
    list.current.querySelectorAll("[data-revision]").forEach((row) => watch.observe(row));
    return () => watch.disconnect();
  }, [shown]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".history-revision")];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    rows[at + step]?.focus();
  }

  const day = ({ time }: VersionItem) => dayName(moment(time), Date.now(), shortDate) || t("history.noTime", "Time not known");
  return <div className="history-timeline" ref={list} role="group" aria-label={t("history.versions", "Versions")} onKeyDown={onKeyDown}>
    {top && <div className="history-now"><b>{t("history.now", "Now")}</b>{top.words && <span>{top.words}</span>}</div>}
    {byDay(items, day).map((group, index) => <section key={index}>
      <h3>{group.day}</h3>
      <ul aria-label={group.day}>
        {group.rows.map((row) => <li key={row.revision}><button type="button" className="history-revision" data-revision={row.revision}
          data-version-source={row.source} data-version-kind={row.kind} aria-pressed={row.revision === selected} disabled={busy}
          onClick={() => onChoose(row.revision)}>
          <span className="history-when">
            <When time={row.time} />
            {row.now && <em>{t("history.now", "Now")}</em>}
          </span>
          <span className="history-words">{row.words ?? "\u00a0"}</span>
          {row.device && <small>{row.device}</small>}
        </button></li>)}
      </ul>
    </section>)}
  </div>;
}

/** The chosen version: what it is called, how it is looked at, the version itself, and the way back to it. */
export function VersionDetail({ item, looks, look, onLook, onBack, restore, children }: {
  item: VersionItem;
  looks: { id: string; label: string }[];
  look: string;
  onLook: (id: string) => void;
  /** To the list, on a phone. */
  onBack: () => void;
  restore: { says: string; run?: () => void; busy: boolean };
  children: ReactNode;
}) {
  return <>
    <header className="history-head">
      <button type="button" className="ghost history-back" onClick={onBack}><Icon name="arrowLeft" />{t("history.allVersions", "All versions")}</button>
      <div className="history-called">
        <h3>{versionName(item.time)}</h3>
        <p>{[item.words, item.device].filter(Boolean).join(" · ")}</p>
      </div>
      {looks.length > 1 && <div className="seg" role="group" aria-label={t("history.look", "How to look at it")}>
        {looks.map(({ id, label }) => <button key={id} type="button" aria-pressed={id === look} data-history-look={id} onClick={() => onLook(id)}>{label}</button>)}
      </div>}
    </header>
    <div className="history-body" tabIndex={-1}>{children}</div>
    <footer className="history-restore">
      <p>{restore.says}</p>
      {restore.run && <button type="button" className="primary" data-version="restore" disabled={restore.busy} onClick={restore.run}>
        {restore.busy ? t("history.restoring", "Restoring…") : t("history.restoreThis", "Restore this version")}</button>}
    </footer>
  </>;
}

/** The two beside each other; on a phone one at a time. */
export function VersionLayout({ list, reading, children }: { list: ReactNode; reading: boolean; children: ReactNode }) {
  const pane = useRef<HTMLElement>(null);
  const before = useRef(reading);
  useEffect(() => {
    if (before.current === reading) return;
    before.current = reading;
    // What had the focus went out of sight with its side.
    const root = pane.current?.parentElement;
    if (!root || (document.activeElement as HTMLElement | null)?.getClientRects().length) return;
    root.querySelector<HTMLElement>(reading ? ".history-back" : '.history-revision[aria-pressed="true"]')?.focus();
  }, [reading]);
  return <div className="history-layout" data-reading={reading ? "" : undefined}>
    {list}
    <section ref={pane} className="history-preview" aria-label={t("history.selected", "Selected version")}>{children}</section>
  </div>;
}

/** Two pictures of the same thing: what it was, and what it is now. */
export function BesideNow({ then, now }: { then: ReactNode; now: ReactNode }) {
  return <div className="history-pictures">
    <figure><figcaption>{t("history.thisVersion", "This version")}</figcaption>{then}</figure>
    <figure><figcaption>{t("history.now", "Now")}</figcaption>{now}</figure>
  </div>;
}
