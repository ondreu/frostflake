import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  DAILY_LIST_PAGE, addDays, adoptedDailySettings, dailyDayState, dailyErrorMessage, dailySettings, dailySettingsKey, dayLabel, dayNear, listDays,
  mergeDailyPage, reaches, shouldOpenDailyNote, todayString, wordCount, type DailyInfo, type DetectedDailyConvention,
} from "./daily-model";
import type { DailyNoteEntry, DailySettings, NoteHost, Snapshot } from "./host";
import { Timeline, type TimelineHandle } from "./daily-timeline.tsx";
import { Icon } from "./icons";
import { DateStrip } from "./date-strip.tsx";
import { useIsMobile } from "./mobile";
import { openTaskDialog } from "./task-dialog.tsx";
import { Preview, type Anchor, type PreviewProps } from "./preview";
import { Row, SetCard, Toggle, WidgetRow, useSettings } from "./settings";
import { t } from "./i18n";
import { useDailySettings } from "./ai-daily";
import { useNotebook } from "./notebook-kind";
import { useTemplates } from "./templates";
import { SCOPE } from "./settings-catalog.ts";
import { useVaultRules } from "./use-rules.ts";

const DailyRules = lazy(() => import("./rules-settings").then((module) => ({ default: module.DailyRules })));

// The Daily view: one note per day. The editor shows one day with the note's
// normal editor (`Preview`); the Timeline (daily-timeline.tsx) has every day in
// one column, newest on top, each editable in place. The host opens (and, when
// missing, creates from the template in one write through the core) the
// day's note; this file never builds a path.

export type { DailyInfo };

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

function Problem({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { open } = useSettings();
  return (
    <div className="daily-problem" role="alert">
      <p>{message}</p>
      <div className="actions">
        {onRetry && <button type="button" onClick={onRetry}>{t("common.tryAgain", "Try again")}</button>}
        <button type="button" className="secondary" onClick={() => open("daily")}>{t("daily.openSettings", "Daily notes settings")}</button>
      </div>
    </div>
  );
}

const same = (a: readonly DailyNoteEntry[] | null, b: readonly DailyNoteEntry[]) =>
  !!a && a.length === b.length && a.every((entry, index) => entry.path === b[index].path && entry.date === b[index].date);

/**
 * Every daily note of the vault, newest first. The first pages show as they
 * come; later, when the files change, the old list stands until the new one is
 * whole. It is read again when the other view is chosen. Reading it creates nothing.
 */
function useDayList(host: NoteHost, settings: DailySettings, ready: boolean, scope: string, version: string) {
  const [list, setList] = useState<{ scope: string; notes: DailyNoteEntry[]; whole: boolean } | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const turn = useRef(0);
  const latest = useRef({ settings, list });
  latest.current = { settings, list };
  useEffect(() => {
    if (!ready || !host.listDailyNotes) return;
    const mine = ++turn.current, live = () => turn.current === mine;
    setError("");
    const old = latest.current.list?.scope === scope && latest.current.list.whole;
    const keep = (notes: DailyNoteEntry[], whole: boolean) => setList((now) => now?.scope === scope && now.whole === whole && same(now.notes, notes) ? now : { scope, notes, whole });
    const read = () => listDays((cursor) => host.listDailyNotes!(cursor, DAILY_LIST_PAGE, latest.current.settings), () => !live(),
      (notes, more) => { if (live() && (!old || !more)) keep(notes, !more); });
    // A day made or deleted between two pages: the list is asked for again.
    void read().catch((problem) => { if (!live()) return; return read().catch(() => { throw problem; }); })
      .catch((problem) => { if (live()) setError(dailyErrorMessage(problem)); });
    return () => { if (live()) turn.current += 1; };
  }, [host, ready, scope, version, attempt]);
  /** A note just made: it is there before the list is read again. */
  const add = useCallback((entry: DailyNoteEntry) => {
    turn.current += 1;
    setList((now) => ({ scope, whole: now?.whole ?? false, notes: mergeDailyPage(now?.notes ?? [], [entry]) }));
    setAttempt((count) => count + 1);
  }, [scope]);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const now = list?.scope === scope ? list : null;
  return { notes: now?.notes ?? null, whole: !!now?.whole, error, add, retry };
}

/** What a day's note says of itself beside its text: its properties, a cover, a picture. */
export function DetailsToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const label = open ? t("daily.hideDetails", "Hide details") : t("daily.showDetails", "Show details");
  return <button type="button" className="icobtn day-details" aria-expanded={open} aria-label={label} title={label} onClick={onToggle}><Icon name="info" /></button>;
}

/** The day as the page's title: the date, and how near it is. */
function DayTitle({ day, today, children }: { day: string; today: string; children?: React.ReactNode }) {
  const near = dayNear(day, today);
  return <>
    <h1>{dayLabel(day)}</h1>
    {near && <p className="crumbs daily-kicker">{near}</p>}
    {children}
  </>;
}

/** One day in the editor: opens its note, creating today's when missing; other missing days are offered, not minted. */
function DayEditor({ host, canWrite, day, paths, today, isNew, make, onInfo, onStatus, onRecovery, openPath, objects, version }: Omit<Callbacks, "onCreated"> & {
  host: NoteHost; canWrite: boolean; day: string; today: string;
  /** The day's notes; null until the list has come as far as this day. */
  paths: string[] | null;
  isNew: (path: string) => boolean;
  /** Creates the day's note, or gives the one the vault's rules mean where there is one. */
  make: (day: string) => Promise<string>;
  onInfo: (info: DailyInfo | null) => void;
  /** Counts changes of the vault's files. */
  version: number;
}) {
  const [note, setNote] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [details, setDetails] = useState(false);
  const [creating, setCreating] = useState(false);
  const root = useRef<HTMLElement>(null);
  /** It had a note while it was open here: deleted since, it is not made again by itself. */
  const [had, setHad] = useState(false);
  const latest = useRef({ onInfo, make });
  latest.current = { onInfo, make };
  const path = paths === null ? undefined : paths[0] ?? null;
  const several = (paths?.length ?? 0) > 1;
  // Browsing must not mint notes: only today is created on open. Another
  // day's note is created by the person's explicit choice below.
  const state = dailyDayState(day, today, (paths ?? []).map((each) => ({ date: day, path: each })));
  const makes = path === null && state.kind === "create-today" && canWrite && !had;

  // Each day is read from its top, wherever the one before was left.
  useLayoutEffect(() => { root.current?.closest(".doc-scroll, .phone-tab")?.scrollTo({ top: 0, behavior: "instant" }); }, []);

  useEffect(() => {
    if (path === undefined) return;
    let live = true;
    if (path === null) {
      setNote(null);
      if (makes) latest.current.make(day).catch((problem) => live && setError(dailyErrorMessage(problem)));
      return () => { live = false; };
    }
    setHad(true);
    setError("");
    void (async () => {
      const read = await host.readNote(several ? await latest.current.make(day) : path);
      if (live) setNote((now) => now?.path === read.path && now.revision === read.revision ? now : read);
    })().catch((problem) => live && setError(dailyErrorMessage(problem)));
    return () => { live = false; };
  }, [host, day, path, several, makes, version]);

  const shown = note?.path, words = note ? wordCount(note.source) : 0, created = !!shown && isNew(shown);
  useEffect(() => {
    if (shown) latest.current.onInfo({ day, path: shown, created, words });
    else latest.current.onInfo(path === null ? { day, path: null, created: false, words: 0 } : null);
  }, [day, shown, words, created, path]);

  async function createThisDay() {
    if (creating) return;
    setCreating(true);
    setError("");
    try { await make(day); } catch (problem) { setError(dailyErrorMessage(problem)); } finally { setCreating(false); }
  }

  if (note && path !== null) {
    return (
      <article className="daily-editor" data-date={day} data-path={note.path} ref={root}>
        <header className="note-header" data-path={note.path}>
          <DayTitle day={day} today={today}><DetailsToggle open={details} onToggle={() => setDetails(!details)} /></DayTitle>
        </header>
        {error && <p className="instruction" role="alert">{error}</p>}
        <Preview key={note.path} host={host} note={note} canWrite={canWrite} objects={objects} day={day} dayPage={{ details }}
          onNote={setNote} onStatus={onStatus} onRecovery={onRecovery} openPath={openPath} />
      </article>
    );
  }
  return (
    <article className="daily-missing" ref={root} aria-busy={path !== null && !error}>
      <header className="note-header"><DayTitle day={day} today={today} /></header>
      {error ? <Problem message={error} /> : path === null && !makes && (
        <div className="daily-problem" role="status">
          <p>{t("daily.noNote", "There is no note for this day yet. Looking at a day never creates one.")}</p>
          {canWrite && <div className="actions">
            <button type="button" disabled={creating} onClick={() => void createThisDay()}>
              {creating ? t("daily.creating", "Creating…") : !had && state.kind === "missing" ? state.createLabel : t("daily.createThisDay", "Create this day's note")}
            </button>
          </div>}
        </div>
      )}
    </article>
  );
}

/**
 * The Daily view: a header with the strip of days, Today, Add task and the
 * Editor / Timeline switch, then one day or the column of days. `day` is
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
  const outliner = app.dailyOutliner;
  // The app hands over new functions with every draw; the days of the Timeline must not be drawn again for that.
  const latest = useRef({ ...callbacks, settings, onDay });
  latest.current = { ...callbacks, settings, onDay };
  const stable = useMemo(() => ({
    onStatus: (text: string) => { setStatus(text); latest.current.onStatus(text); },
    onRecovery: (id: string) => latest.current.onRecovery(id),
    openPath: (path: string, anchor?: Anchor) => latest.current.openPath(path, anchor),
  }), []);
  const types = callbacks.objects?.types, changes = !!callbacks.objects?.onTypeChanged;
  const objects = useMemo<PreviewProps["objects"]>(() => types && { types,
    ...(changes ? { onTypeChanged: (said) => latest.current.objects?.onTypeChanged?.(said) } : {}) }, [types, changes]);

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

  const scope = `${dailySettingsKey(settings)} ${rulesVersion}`;
  const { notes, whole, error, add, retry } = useDayList(host, settings, known, scope, `${version} ${app.dailyOutliner}`);
  const noted = useMemo(() => [...new Set((notes ?? []).map((entry) => entry.date))], [notes]);

  /** The notes made on the day that is open, for the card. */
  const made = useRef(new Set<string>());
  const isNew = useCallback((path: string) => made.current.has(path), []);
  // A note is new while its day is open; whoever comes back finds one that is there.
  useEffect(() => () => made.current.clear(), [day]);
  const make = useCallback(async (which: string) => {
    const opened = await host.dailyNote!(which, latest.current.settings);
    if (opened.created) {
      made.current.add(opened.path);
      add({ date: which, path: opened.path });
      latest.current.onCreated();
    }
    return opened.path;
  }, [host, add]);

  // In the Timeline the day in view goes with the scrolling; the app hears of it once that rests.
  const timeline = useRef<TimelineHandle>(null);
  const [inView, setInView] = useState(day);
  const settled = useRef(day);
  const rest = useCallback((which: string) => { settled.current = which; latest.current.onDay(which); }, []);
  const shownDay = outliner ? inView : day;
  useEffect(() => {
    if (settled.current === day) return;
    settled.current = day;
    // Asked for from outside: the sidebar, a card, the phone's bar.
    if (timeline.current) timeline.current.go(day); else setInView(day);
  }, [day]);
  const go = (which: string) => {
    if (outliner && timeline.current) { setInView(which); timeline.current.go(which); }
    else onDay(which);
  };
  const switchTo = (dailyOutliner: boolean) => {
    if (dailyOutliner === outliner) return;
    if (dailyOutliner) setInView(day); else rest(inView);
    update({ dailyOutliner });
  };
  const openDay = useCallback((which: string) => { rest(which); update({ dailyOutliner: false }); },
    // `update` writes one key into the newest settings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rest]);

  const keys = useRef((_: KeyboardEvent) => {});
  keys.current = (event) => {
    if (event.defaultPrevented || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
      || document.querySelector("dialog:modal, [aria-modal='true']")) return;
    const to = event.key === "PageUp" ? addDays(shownDay, -1) : event.key === "PageDown" ? addDays(shownDay, 1) : event.key === "Home" ? today : null;
    if (!to) return;
    event.preventDefault();
    go(to);
  };
  useEffect(() => {
    const press = (event: KeyboardEvent) => keys.current(event);
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, []);

  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  const head = useRef<HTMLDivElement>(null);
  const phone = useIsMobile();
  const reached = notes !== null && (whole || reaches(notes, day));
  const dayPaths = useMemo(() => {
    const found = (notes ?? []).filter((entry) => entry.date === day).map((entry) => entry.path);
    return found.length || reached ? found : null;
  }, [notes, day, reached]);
  const checking = <p className="instruction" role="status">{t("daily.checking", "Checking this vault's daily notes…")}</p>;
  return (
    <section className="daily-view" aria-label={t("daily.title", "Daily notes")} data-view={outliner ? "timeline" : "editor"}>
      <div className="daily-head" ref={head}>
        <header className="daily-top">
          <h2 className="visually-hidden">{outliner ? t("daily.title", "Daily notes") : t("daily.one", "Daily note")}</h2>
          <DateStrip day={shownDay} today={today} notedDays={noted} onDay={go} />
          <button type="button" className="today-pill" aria-pressed={shownDay === today}
            onClick={() => go(today)}>{t("daily.today", "Today")}</button>
          <button type="button" className="daily-new-task" aria-label={t("tasks.new", "Add task")}
            title={t("tasks.new", "Add task")} disabled={!canWrite} onClick={() => openTaskDialog()}>
            <Icon name="plus" /><span>{t("tasks.new", "Add task")}</span>
          </button>
          <div className="daily-switch" role="group" aria-label={t("daily.view", "Daily view")}>
            <button type="button" aria-pressed={!outliner} onClick={() => switchTo(false)}>{t("daily.editor", "Editor")}</button>
            <button type="button" aria-pressed={outliner} onClick={() => switchTo(true)}>{t("daily.timeline", "Timeline")}</button>
          </div>
        </header>
        {outliner && canWrite && !phone && <div className="daily-toolbar" ref={setToolbar} />}
      </div>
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
          ? (convention && !ruled ? null : checking)
          : error && !notes ? <Problem message={error} onRetry={retry} />
            : !outliner
              ? <DayEditor key={`${day} ${scope}`} host={host} canWrite={canWrite} day={day} paths={dayPaths} today={today} version={version}
                isNew={isNew} make={make} onInfo={onInfo} objects={objects} {...stable} />
              : reached ? <Timeline key={scope} ref={timeline} host={host} canWrite={canWrite} notes={notes!} whole={whole} start={day} today={today} version={version}
                head={head} toolbar={toolbar} isNew={isNew} make={make} onView={setInView} onRest={rest} onInfo={onInfo} onOpenDay={openDay} objects={objects} {...stable} />
                : checking}
      </div>
    </section>
  );
}

/** The context panel's card for the open day: date, path, whether this open created it, and its words. */
export function DailyCard({ info, today }: { info: DailyInfo; today: string }) {
  return (
    <section className="ctx-card" aria-label="Daily note">
      <p className="ctx-kicker">{[t("workspace.daily", "Daily"), dayNear(info.day, today)].filter(Boolean).join(" · ")}</p>
      <h3>{dayLabel(info.day)}</h3>
      {info.path !== null && <p className="ctx-path">{info.path}</p>}
      <p className="ctx-meta">
        <span>{info.path === null ? t("daily.cardNone", "No note yet") : info.created ? t("daily.cardNew", "New note") : t("daily.cardThere", "Existing note")}</span>
        {info.path !== null && <span>{t("daily.cardWords", "{count} words", { count: info.words })}</span>}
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
      <WidgetRow kind="daily" />
    </SetCard>
    </>
  );
}