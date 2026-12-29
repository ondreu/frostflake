import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import {
  OUTLINER_PAGE, addDays, adoptedDailySettings, dailyDayState, dailyErrorMessage, dailySettings, dailySettingsKey, dayKicker, dayLabel, isDay,
  mergeDailyPage, shouldOpenDailyNote, todayString, wordCount, type DetectedDailyConvention,
} from "./daily-model";
import { errorMessage, type DailyNoteEntry, type DailySettings, type NoteHost, type Snapshot } from "./host";
import { Icon } from "./icons";
import { DateStrip } from "./date-strip.tsx";
import { openTaskDialog } from "./task-dialog.tsx";
import { Preview, type Anchor, type PreviewProps } from "./preview";
import { Row, SetCard, Toggle, useSettings } from "./settings";
import { t } from "./i18n";
import { useDailySettings } from "./ai-daily";
import { useNotebook } from "./notebook-kind";
import { useTemplates } from "./templates";
import { SCOPE } from "./settings-catalog.ts";
import { useVaultRules } from "./use-rules.ts";

const DailyRules = lazy(() => import("./rules-settings").then((module) => ({ default: module.DailyRules })));

// The Daily view: one note per day. The editor shows one day with the note's
// normal editor (`Preview`); the outliner lists every daily note in one
// column, newest on top, each day editable in place. The host opens (and, when
// missing, creates from the template in one write through the core) the
// day's note; this file never builds a path.

/** What the context panel shows about the open day. */
export type DailyInfo = { day: string; path: string; created: boolean; words: number; carried?: number };

/** The local day, refreshed when the window gets focus again or a minute passes (midnight rolls over). */
export function useToday(): string {
  const [today, setToday] = useState(() => todayString());
  useEffect(() => {
    const check = () => setToday(todayString());
    const timer = window.setInterval(check, 60_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, []);
  return today;
}

/** Whether the host can open and list daily notes. */
export function hasDaily(host: NoteHost): boolean {
  return typeof host.dailyNote === "function" && typeof host.listDailyNotes === "function";
}

type Callbacks = {
  onStatus: (text: string) => void;
  onRecovery: (id: string) => void;
  openPath: (path: string, anchor?: Anchor) => void;
  /** The vault's types, when a day is an object there. */
  objects?: PreviewProps["objects"];
  /** A daily note was created: the file list and the counts follow. */
  onCreated: () => void;
};

function Problem({ message }: { message: string }) {
  const { open } = useSettings();
  return (
    <div className="daily-problem" role="alert">
      <p>{message}</p>
      <button type="button" className="secondary" onClick={() => open("daily")}>Daily notes settings</button>
    </div>
  );
}

/** One day in the editor: opens its note, creating today's when missing; other missing days are offered, not minted. */
function DayEditor({ host, canWrite, day, settings, today, onInfo, onStatus, onRecovery, openPath, onCreated, objects, version }: Callbacks & {
  host: NoteHost; canWrite: boolean; day: string; settings: DailySettings; today: string;
  onInfo: (info: DailyInfo | null) => void;
  /** Counts changes of the vault's files. */
  version: number;
}) {
  const [note, setNote] = useState<Snapshot | null>(null);
  const [created, setCreated] = useState(false);
  const [error, setError] = useState("");
  // Browsing must not mint notes: only today is created on open. Another
  // day's note is created by the person's explicit choice below.
  const [missing, setMissing] = useState<DailyInfo["day"] | null>(null);
  const [offerLabel, setOfferLabel] = useState("");
  const [creating, setCreating] = useState(false);
  const key = dailySettingsKey(settings);
  const latest = useRef({ onCreated, onInfo, onDay: undefined as ((day: string) => void) | undefined });
  latest.current = { onCreated, onInfo, onDay: latest.current.onDay };

  const open = useCallback(async (target: string, create: boolean) => {
    const opened = await host.dailyNote!(target, settings);
    const read = await host.readNote(opened.path);
    return { opened, read };
  }, [host, key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let live = true;
    setNote(null);
    setMissing(null);
    setError("");
    latest.current.onInfo(null);
    void (async () => {
      try {
        const state = dailyDayState(day, today, (await host.listDailyNotes!(undefined, 366, settings)).notes, settings);
        if (!live) return;
        if (state.kind === "missing") {
          setMissing(day);
          setOfferLabel(state.createLabel);
          return;
        }
        const { opened, read } = await open(day, state.kind === "create-today");
        if (!live) return;
        setCreated(opened.created);
        setNote(read);
        if (opened.created) latest.current.onCreated();
      } catch (problem) {
        if (live) setError(dailyErrorMessage(problem));
      }
    })();
    return () => { live = false; };
    // `settings` is compared by value through its key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, day, key, today]);

  useEffect(() => {
    if (note) latest.current.onInfo({ day, path: note.path, created, words: wordCount(note.source) });
  }, [note, day, created]);

  // Deleted while it is open: nobody is left typing into a note that is gone.
  const path = note?.path;
  useEffect(() => {
    if (!path) return;
    let live = true;
    void host.listDailyNotes!(undefined, 366, settings).then(({ notes }) => {
      if (!live || notes.some((entry) => entry.path === path)) return;
      return host.readNote(path).then(() => {}, () => {
        if (!live) return;
        setNote(null);
        latest.current.onInfo(null);
        setOfferLabel("");
        setMissing(day);
      });
    }, () => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, path, version, day]);

  async function createThisDay() {
    if (!missing || creating) return;
    setCreating(true);
    setError("");
    try {
      const { opened, read } = await open(missing, true);
      setMissing(null);
      setCreated(opened.created);
      setNote(read);
      if (opened.created) latest.current.onCreated();
    } catch (problem) {
      setError(dailyErrorMessage(problem));
    } finally {
      setCreating(false);
    }
  }

  if (error) return <Problem message={error} />;
  if (missing) {
    return (
      <div className="daily-problem" role="status">
        <p>{t("daily.noNoteYet", "There is no note for {day} yet. Looking at a day never creates one.", { day: dayLabel(missing) })}</p>
        <div className="actions">
          <button type="button" disabled={creating || !canWrite} onClick={() => void createThisDay()}>
            {creating ? t("daily.creating", "Creating…") : offerLabel || t("daily.createThisDay", "Create this day's note")}
          </button>
        </div>
      </div>
    );
  }
  if (!note) return <p className="instruction" role="status">Opening {dayLabel(day)}…</p>;
  return (
    <article className="daily-editor" data-date={day} data-path={note.path}>
      <header className="note-header" data-path={note.path}>
        <p className="crumbs daily-kicker">{dayKicker(day, today)}</p>
        <h1>{dayLabel(day)}</h1>
      </header>
      <Preview key={note.path} host={host} note={note} canWrite={canWrite} objects={objects} day={day}
        onNote={setNote} onStatus={onStatus} onRecovery={onRecovery} openPath={openPath} />
    </article>
  );
}

/** One day of the outliner: its date, and the note read when the section is drawn, editable in place. */
function DaySection({ host, canWrite, entry, today, toolbar, onActive, onStatus, onRecovery, openPath, objects }: Omit<Callbacks, "onCreated"> & {
  host: NoteHost; canWrite: boolean; entry: DailyNoteEntry; today: string;
  /** The column's one toolbar; null while it serves another day. */
  toolbar: HTMLElement | null;
  onActive: (path: string) => void;
}) {
  const [note, setNote] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setNote(null);
    setError("");
    host.readNote(entry.path).then((read) => live && setNote(read), (problem) => live && setError(errorMessage(problem)));
    return () => { live = false; };
  }, [host, entry.path]);
  return (
    <section className="daily-day day-block" data-date={entry.date} data-path={entry.path} aria-label={dayLabel(entry.date)}
      onFocus={() => onActive(entry.path)} onPointerDown={() => onActive(entry.path)}>
      <header className="day-head">
        <h2 className="day-date">{dayLabel(entry.date)}</h2>
        <span className="day-meta">{dayKicker(entry.date, today)}</span>
      </header>
      {error && <p className="instruction" role="alert">{error}</p>}
      {!note && !error && <p className="instruction">Loading…</p>}
      {note && (
        <Preview key={note.path} host={host} note={note} canWrite={canWrite} objects={objects} day={entry.date} toolbarTarget={toolbar}
          onNote={setNote} onStatus={onStatus} onRecovery={onRecovery} openPath={openPath} />
      )}
    </section>
  );
}

/** Every daily note in one column, newest first; today's note is made first so it is on top. */
function Outliner({ host, canWrite, settings, today, onStatus, onRecovery, openPath, onCreated, objects }: Callbacks & {
  host: NoteHost; canWrite: boolean; settings: DailySettings; today: string;
}) {
  const [entries, setEntries] = useState<DailyNoteEntry[] | null>(null);
  const [next, setNext] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const key = dailySettingsKey(settings);
  const busy = useRef(false);
  const latest = useRef({ onCreated, settings });
  latest.current = { onCreated, settings };
  const sentinel = useRef<HTMLDivElement>(null);
  // One toolbar stands over the whole column and works for the day that is written in.
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    busy.current = false;
    setEntries(null);
    setNext(undefined);
    setLoading(false);
    setError("");
    void (async () => {
      try {
        const opened = await host.dailyNote!(today, latest.current.settings);
        if (opened.created) latest.current.onCreated();
        const page = await host.listDailyNotes!(undefined, OUTLINER_PAGE, latest.current.settings);
        if (!live) return;
        setEntries(mergeDailyPage([], page.notes));
        setNext(page.next);
      } catch (problem) {
        if (live) setError(dailyErrorMessage(problem));
      }
    })();
    return () => { live = false; };
  }, [host, key, today, attempt]);

  const more = useCallback(async () => {
    if (!next || busy.current) return;
    busy.current = true;
    setLoading(true);
    try {
      const page = await host.listDailyNotes!(next, OUTLINER_PAGE, latest.current.settings);
      setEntries((current) => mergeDailyPage(current ?? [], page.notes));
      setNext(page.next);
    } catch (problem) {
      setError(dailyErrorMessage(problem));
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [host, next]);

  // Scrolling the end of the list into view loads the next page; a new
  // observer reports the state at once, so a short page chains on.
  const count = entries?.length ?? 0;
  useEffect(() => {
    const target = sentinel.current;
    if (!target || !next || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((seen) => {
      if (seen.some((entry) => entry.isIntersecting)) void more();
    }, { rootMargin: "160px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [more, next, count]);

  if (error && !entries) {
    return (
      <div className="daily-problem" role="alert">
        <p>{error}</p>
        <div className="actions">
          <button type="button" className="secondary" onClick={() => setAttempt((value) => value + 1)}>Try again</button>
        </div>
      </div>
    );
  }
  if (!entries) return <p className="instruction" role="status">Opening the daily notes…</p>;
  const shownDay = entries.some((entry) => entry.path === active) ? active : entries[0]?.path;
  return (
    <div className="daily-outliner" aria-label="Daily notes">
      <div className="daily-toolbar" ref={setToolbar} />
      {entries.map((entry) => (
        <DaySection key={entry.path} host={host} canWrite={canWrite} entry={entry} today={today}
          toolbar={entry.path === shownDay ? toolbar : null} onActive={setActive}
          onStatus={onStatus} onRecovery={onRecovery} openPath={openPath} objects={objects} />
      ))}
      {error && <p className="instruction" role="alert">{error}</p>}
      {next && <div ref={sentinel} className="daily-sentinel" aria-hidden="true" />}
      {next
        ? <button type="button" className="secondary daily-more" disabled={loading} onClick={() => void more()}>
          {loading ? "Loading…" : "Load more"}
        </button>
        : <p className="instruction daily-end">That is every daily note.</p>}
    </div>
  );
}

/**
 * The Daily view: a header with the day, previous / Today / next, and the
 * Editor / Outliner switch, then one day or the column of days. `day` is
 * kept by the app so the sidebar and the phone dock open it on today.
 */
export function DailyView({ host, canWrite, day, onDay, today, onInfo, inlineStatus = false, version = 0, ...callbacks }: Callbacks & {
  host: NoteHost;
  canWrite: boolean;
  day: string;
  onDay: (day: string) => void;
  today: string;
  onInfo: (info: DailyInfo | null) => void;
  /** Show the save status in the view itself (the phone has no top bar for it). */
  inlineStatus?: boolean;
  /** Counts changes of the vault's files, so that a deleted day is noticed. */
  version?: number;
}) {
  const { settings: app, update } = useSettings();
  const settings = useDailySettings();
  const { rules, problem: rulesProblem, version: rulesVersion } = useVaultRules(host);
  // Until the vault has said what it is, no note is made: its settings depend on it.
  const known = useNotebook() !== null;
  const [status, setStatus] = useState("");
  const [notedDays, setNotedDays] = useState<string[]>([]);
  const outliner = app.dailyOutliner;
  const onStatus = useCallback((text: string) => { setStatus(text); callbacks.onStatus(text); },
    // The parent's callback is stable (a state setter).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [callbacks.onStatus]);
  const shown = { ...callbacks, onStatus };

  // The context card is for one day; the column has none.
  useEffect(() => { if (outliner) onInfo(null); }, [outliner, onInfo]);

  // Days with a note are marked on the strip. This is a read-only list:
  // browsing never creates a note.
  useEffect(() => {
    let live = true;
    if (!host.listDailyNotes) return;
    void host.listDailyNotes(undefined, 366, settings).then(
      (page) => { if (live) setNotedDays(page.notes.map((entry) => entry.date)); },
      () => { if (live) setNotedDays([]); },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, dailySettingsKey(settings), rulesVersion]);

  // An external vault's own daily convention, offered before the day is
  // opened: under either convention a missing note would be created, so
  // nothing opens (and nothing is created) until the user picks one.
  const [convention, setConvention] = useState<DetectedDailyConvention | null>(null);
  const [conventionDone, setConventionDone] = useState(false);
  const [conventionChecked, setConventionChecked] = useState(false);
  useEffect(() => {
    let live = true;
    void host.detectConventions({ rulesOnly: true }).then((found) => {
      if (!live) return;
      setConventionChecked(true);
      const detected = found.daily;
      if (!detected) return;
      const candidate: DetectedDailyConvention =
        { folder: detected.folder, format: detected.date_format, template: detected.template };
      if (!shouldOpenDailyNote(settings, candidate)) setConvention(candidate);
    }, () => { if (live) setConventionChecked(true); });
    return () => { live = false; };
    // Detection runs once per mount; the device settings are the baseline.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host]);
  // The vault's own rule says where the day is; then there is nothing to ask.
  const ruled = !!rules?.daily;
  const awaitingChoice = !known || (!rules && !rulesProblem) || !ruled && !conventionDone && (!conventionChecked || convention !== null);

  function useConvention() {
    if (!convention) return;
    update(adoptedDailySettings(app, convention));
    setConventionDone(true);
    setConvention(null);
  }

  return (
    <section className="daily-view" aria-label="Daily notes">
      <header className="daily-top">
        {outliner
          ? <div className="daily-title"><h2>Daily notes</h2><p className="dsub">Newest first</p></div>
          : <h2 className="visually-hidden">Daily note</h2>}
        {!outliner && (
          <>
            <DateStrip day={day} today={today} notedDays={notedDays} onDay={onDay} />
            <button type="button" className="today-pill" aria-label="Today" aria-pressed={day === today}
              onClick={() => onDay(today)}>Today</button>
            <button type="button" className="daily-new-task" aria-label={t("tasks.new", "Add task")}
              title={t("tasks.new", "Add task")} disabled={!canWrite} onClick={() => openTaskDialog()}>
              <Icon name="plus" /><span>{t("tasks.new", "Add task")}</span>
            </button>
          </>
        )}
        <div className="daily-switch" role="group" aria-label="Daily view">
          <button type="button" aria-pressed={!outliner} onClick={() => update({ dailyOutliner: false })}>Editor</button>
          <button type="button" aria-pressed={outliner} onClick={() => update({ dailyOutliner: true })}>{t("daily.timeline", "Timeline")}</button>
        </div>
      </header>
      {inlineStatus && status && <p className="status daily-status" role="status">{status}</p>}
      {convention && !conventionDone && !ruled && (
        <div className="daily-convention" role="status">
          <p>{t("daily.conventionNotice", "This vault keeps daily notes in {folder} · {format}.", { folder: convention.folder || t("daily.vaultRoot", "vault root"), format: convention.format })}</p>
          <div className="actions">
            <button type="button" onClick={useConvention}>{t("daily.useConvention", "Use them")}</button>
            <button type="button" className="secondary" onClick={() => setConventionDone(true)}>{t("daily.keepMine", "Keep mine")}</button>
          </div>
        </div>
      )}
      <div className="daily-body">
        {awaitingChoice
          ? (convention && !ruled
            ? null
            : <p className="instruction" role="status">Checking this vault's daily notes…</p>)
          : outliner
            ? <Outliner key={rulesVersion} host={host} canWrite={canWrite} settings={settings} today={today} {...shown} />
            : <DayEditor key={`${day} ${rulesVersion}`} host={host} canWrite={canWrite} day={day} settings={settings} today={today} version={version}
              onInfo={onInfo} {...shown} />}
      </div>
    </section>
  );
}

/** The context panel's card for the open day: date, path, whether this open created it, and its words. */
export function DailyCard({ info, today }: { info: DailyInfo; today: string }) {
  return (
    <section className="ctx-card" aria-label="Daily note">
      <p className="ctx-kicker">Daily · {dayKicker(info.day, today)}</p>
      <h3>{dayLabel(info.day)}</h3>
      <p className="ctx-path">{info.path}</p>
      <p className="ctx-meta">
        <span>{info.created ? "New note" : "Existing note"}</span>
        <span>{info.words} words</span>
        {info.carried ? <span>{t("daily.carried", "Carried over {count} tasks.", { count: info.carried })}</span> : null}
      </p>
    </section>
  );
}

/**
 * Settings → Daily notes: what is a daily note (rules-settings.tsx), a
 * template, the outliner, and carry-over. The core checks the settings (`invalid_settings`);
 * its message is shown under the fields as soon as they are not valid.
 */
export function DailySettingsSection({ host, canWrite, onSaved }: { host: NoteHost; canWrite: boolean; onSaved: () => void }) {
  const templates = useTemplates(host);
  const templateListId = "daily-template-options";
  const { settings, update } = useSettings();
  const [problem, setProblem] = useState("");
  const objects = useNotebook() === "objects";
  const core = dailySettings(settings, objects);
  const key = dailySettingsKey(core);

  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      host.listDailyNotes!(undefined, 1, core).then(
        () => live && setProblem(""),
        (error) => live && setProblem(dailyErrorMessage(error)),
      );
    }, 250);
    return () => { live = false; window.clearTimeout(timer); };
    // `core` is compared by value through its key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, key]);

  return (
    <>
    {!objects && <Suspense fallback={null}><DailyRules host={host} canWrite={canWrite} settings={core} onSaved={onSaved} /></Suspense>}
    <SetCard title={t("settings.daily.view", "Writing a day")} scope={SCOPE.travels}>
      {!objects && <Row title={t("settings.daily.template", "Template note")} hint="A note in this vault whose text starts every new daily note, for example Templates/Daily.md. It must exist in this vault. Empty: start with an empty note.">
        <input aria-label="Daily note template" value={settings.dailyTemplate} placeholder="Templates/Daily.md" list={templateListId}
          onChange={(event) => update({ dailyTemplate: event.currentTarget.value })} />
        <datalist id={templateListId}>{(templates?.templates ?? []).map((template) => <option key={template.path} value={template.path} />)}</datalist>
      </Row>}
      <Row title={t("settings.daily.timeline", "Timeline")} hint="Show every daily note in one column, newest on top, each day editable in place.">
        <Toggle label={t("settings.daily.timeline", "Timeline")} on={settings.dailyOutliner} onChange={(dailyOutliner) => update({ dailyOutliner })} />
      </Row>
      <Row title={t("settings.daily.carryOver", "Carry over unfinished tasks")} hint="When a new daily note is created, copy the last daily note's unfinished tasks into it.">
        <Toggle label="Carry over unfinished tasks" on={settings.dailyCarryOver}
          onChange={(dailyCarryOver) => update({ dailyCarryOver })} />
      </Row>
      {problem && <p className="daily-settings-problem" role="alert">{problem}</p>}
    </SetCard>
    </>
  );
}