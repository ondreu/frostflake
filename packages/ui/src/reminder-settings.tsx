import { useEffect, useRef, useState } from "react";
import { errorMessage } from "./host";
import { t } from "./i18n";
import { sendsNothing, type ReminderChoices, type ReminderHost } from "./reminders.ts";
import { Row, SetCard, Toggle } from "./settings";
import { SCOPE } from "./settings-catalog";

/** Settings → Tasks → Reminders, in apps that can show notifications. */
export function ReminderSettings({ host }: { host: ReminderHost }) {
  const [choices, setChoices] = useState<ReminderChoices | null>(null);
  const [allowed, setAllowed] = useState(true);
  const [exact, setExact] = useState(true);
  const [problem, setProblem] = useState("");
  // One save after the other: the last choice wins.
  const saving = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    let live = true;
    void Promise.all([host.load(), host.allowed(false)]).then(([own, may]) => {
      if (live) { setChoices(own); setAllowed(may); }
    }, (error) => { if (live) setProblem(errorMessage(error)); });
    const look = () => void host.exact?.(false).then((may) => { if (live) setExact(may); }, () => undefined);
    look();
    // The permission may have been given in the system's settings meanwhile.
    const front = () => { if (document.visibilityState !== "visible") return; look(); void host.allowed(false).then((may) => { if (live) setAllowed(may); }, () => undefined); };
    document.addEventListener("visibilitychange", front);
    return () => { live = false; document.removeEventListener("visibilitychange", front); };
  }, [host]);

  function change(part: Partial<ReminderChoices>) {
    if (!choices) return;
    const next = { ...choices, ...part };
    setChoices(next);
    setProblem("");
    saving.current = saving.current.then(() => host.save(next)).then(async () => {
      if (part.on) setAllowed(await host.allowed(true));
    }).catch(async (error) => {
      setProblem(errorMessage(error));
      setChoices(await host.load().catch(() => choices));
    });
  }

  const labels = {
    on: t("reminders.on", "Remind me of tasks"), due: t("reminders.due", "Remind by due date"), scheduled: t("reminders.scheduled", "Remind by scheduled date"),
    start: t("reminders.start", "Remind by start date"), summary: t("reminders.summary", "Daily summary"), each: t("reminders.each", "Each task by itself"),
    timed: t("reminders.timed", "Tasks with a time"),
  };
  const nothing = choices && sendsNothing(choices);
  const time = (label: string, value: string, take: (time: string) => void) => <input type="time" className="set-time" aria-label={label} value={value} required
    // An empty field is on the way to a time, not one.
    onChange={(event) => { if (event.currentTarget.value) take(event.currentTarget.value.slice(0, 5)); }} />;
  return <SetCard title={t("reminders.title", "Reminders")} scope={SCOPE.device}>
    <Row title={labels.on} hint={host.always
      ? t("reminders.always", "Notifications for the notebook you opened last, also with the app closed. To save power, the phone may show them some minutes later.")
      : t("reminders.running", "Notifications for the notebook you opened last, while Frostflake is running.")}>
      <Toggle label={labels.on} on={choices?.on ?? false} onChange={(on) => change({ on })} />
    </Row>
    {choices?.on && <>
      {(["due", "scheduled", "start"] as const).map((date) => <Row key={date} title={labels[date]}>
        <Toggle label={labels[date]} on={choices[date]} onChange={(on) => change({ [date]: on })} />
      </Row>)}
      <Row title={labels.summary} hint={t("reminders.summaryHint", "One notification with what the day brings and what is overdue. None on a day without tasks.")}>
        {choices.summary && time(t("reminders.summaryAt", "Time of the daily summary"), choices.summaryAt, (summaryAt) => change({ summaryAt }))}
        <Toggle label={labels.summary} on={choices.summary} onChange={(summary) => change({ summary })} />
      </Row>
      <Row title={labels.each} hint={t("reminders.eachHint", "A notification for every task on its day. A click opens the task.")}>
        {choices.each && time(t("reminders.eachAt", "Time for each task"), choices.eachAt, (eachAt) => change({ eachAt }))}
        <Toggle label={labels.each} on={choices.each} onChange={(each) => change({ each })} />
      </Row>
      <Row title={labels.timed} hint={t("reminders.timedHint", "A notification at that time, for a task such as “tomorrow 15:00”.")}>
        <Toggle label={labels.timed} on={choices.timed} onChange={(timed) => change({ timed })} />
      </Row>
      {!exact && <Row title={t("reminders.exact", "To the minute")} hint={t("reminders.exactHint", "Without the system’s permission for alarms, they can come some minutes late.")}>
        <button type="button" className="secondary" aria-label={t("reminders.exact", "To the minute")} onClick={() => void host.exact?.(true)}>{t("reminders.allow", "Allow")}</button>
      </Row>}
      <Row title={t("reminders.try", "Show one now")}>
        <button type="button" className="secondary" aria-label={t("reminders.try", "Show one now")}
          onClick={() => void host.sample().then(() => setProblem(""), (error) => setProblem(errorMessage(error)))}>{t("reminders.show", "Show")}</button>
      </Row>
    </>}
    {choices?.on && !allowed && <div className="set-note"><p role="alert">{t("reminders.blocked", "The system does not let Frostflake show notifications. Allow them in the system’s settings for this app.")}</p></div>}
    {nothing && <div className="set-note"><p role="status">{nothing === "dates"
      ? t("reminders.noDates", "No date is chosen, so nothing is sent.")
      : t("reminders.noKinds", "No kind of notification is chosen, so nothing is sent.")}</p></div>}
    {problem && <div className="set-note"><p role="alert">{problem}</p></div>}
  </SetCard>;
}
