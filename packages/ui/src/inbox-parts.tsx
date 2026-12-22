import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { byDay, capturedWhen, type DayGroup } from "./inbox-model";

// What both Inboxes look like: one box to write into, the captures by day,
// and a round check on each that says "dealt with". The views decide what
// the buttons do.

/** Unsaved text per notebook, so that leaving the Inbox does not lose it. */
const drafts = new WeakMap<NoteHost, string>();

/** One box that is always there. Enter saves with a keyboard; on a touch keyboard it makes a new line. */
export function InboxCapture({ host, busy, onSave }: {
  host: NoteHost;
  busy: boolean;
  /** Resolves to whether it was saved; the text stays when it was not. */
  onSave: (text: string) => Promise<boolean>;
}) {
  const [text, setText] = useState(() => drafts.get(host) ?? "");
  const [saving, setSaving] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const change = (next: string) => { drafts.set(host, next); setText(next); };
  useEffect(() => { setText(drafts.get(host) ?? ""); }, [host]);
  useLayoutEffect(() => {
    if (!box.current) return;
    box.current.style.height = "auto";
    box.current.style.height = `${box.current.scrollHeight}px`;
  }, [text]);
  async function save() {
    const value = text.trim();
    if (!value || saving || busy) return;
    setSaving(true);
    try {
      if (await onSave(value)) change("");
    } finally {
      setSaving(false);
      box.current?.focus();
    }
  }
  return <form className="inbox-capture" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <textarea ref={box} rows={1} value={text} readOnly={saving} aria-label={t("inbox.capture", "Capture something")}
      placeholder={t("inbox.captureHint", "A thought, a link, a quote…")}
      onChange={(event) => change(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || matchMedia("(pointer: coarse)").matches) return;
        event.preventDefault();
        void save();
      }} />
    <button type="submit" className="primary" disabled={!text.trim() || saving || busy}>
      {saving ? t("inbox.saving", "Saving…") : t("inbox.saveCapture", "Save to Inbox")}</button>
  </form>;
}

const dayName = (day: DayGroup<unknown>["day"]) => day === "today" ? t("inbox.today", "Today")
  : day === "yesterday" ? t("inbox.yesterday", "Yesterday") : day === "week" ? t("inbox.week", "Last 7 days")
  : day === "earlier" ? t("inbox.earlier", "Earlier") : t("inbox.undated", "No date");

export function InboxDays<T extends { path: string; created: string }>({ items, label, row }: {
  items: readonly T[]; label: string; row: (item: T, when: string) => ReactNode;
}) {
  return <>{byDay(items, new Date()).map(({ day, items: found }) => <section key={day} className="inbox-day">
    <h3>{dayName(day)}</h3>
    <ul className="inbox-list" aria-label={`${label}: ${dayName(day)}`}>{found.map((item) => row(item, capturedWhen(item.created, day)))}</ul>
  </section>)}</>;
}

/** Where a capture came from, in words; nothing for one written in the app. */
function sourceName(source: string): string {
  if (!source || source === "app") return "";
  return source === "agent" ? t("inbox.fromAgent", "From an agent") : source === "mobile" ? t("inbox.fromPhone", "From the phone")
    : source === "webclip" ? t("inbox.fromWeb", "From the web") : t("inbox.from", "From {source}", { source });
}

export function InboxRow({ path, title, excerpt, source, when, created, selected, busy, done, doneLabel, doneHint, onDone, onOpen, onSelect, extra, actions }: {
  path: string; title: string; excerpt: string; source: string; when: string; created: string;
  selected?: boolean; busy?: boolean;
  /** Already dealt with: the check is filled and only shows it. */
  done?: boolean;
  doneLabel?: string; doneHint?: string; onDone?: () => void;
  onOpen: () => void; onSelect?: () => void;
  extra?: ReactNode; actions?: ReactNode;
}) {
  const from = sourceName(source);
  return <li data-path={path} className="inbox-row" aria-current={selected || undefined} data-done={done || undefined}
    onClick={onSelect && ((event) => { if (!(event.target instanceof Element && event.target.closest("button, a, input, select, label"))) onSelect(); })}>
    {onDone ? <button type="button" className="inbox-done inbox-process" aria-label={doneLabel} title={doneHint} disabled={busy} data-inbox-processed onClick={onDone}><Icon name="check" /></button>
      : <span className="inbox-done" aria-hidden="true">{done && <Icon name="check" />}</span>}
    <div className="inbox-row-main">
      <button type="button" className="link inbox-title" title={t("inbox.open", "Open {title}", { title })} onClick={onOpen}>{title}</button>
      {excerpt && <p className="inbox-preview">{excerpt}</p>}
      {(when || from || extra) && <p className="inbox-meta">{when && <time dateTime={created} title={created}>{when}</time>}{from && <span className="inbox-chip">{from}</span>}{extra}</p>}
    </div>
    {actions && <div className="inbox-actions">{actions}</div>}
  </li>;
}

export function InboxEmpty() {
  return <div className="inbox-empty"><Icon name="check" />
    <p><b>{t("inbox.caughtUp", "Nothing to process")}</b>
      {t("inbox.caughtUpHint", "Write down anything above. It waits here until you decide what to do with it.")}</p></div>;
}
