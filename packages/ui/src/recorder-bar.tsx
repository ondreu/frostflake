import "./recorder.css";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { shortDate, clockTime } from "./date-format";
import { clock } from "./embed-edit";
import { errorMessage, type LeftRecording, type NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { keepLeft, recorder, recordingName } from "./recording";
import { LEFT_EVENT } from "./recording-signal";
import { taskNotice } from "./task-actions";
import { localDate } from "./tasks-model";

export const useRecording = () => useSyncExternalStore(recorder.subscribe, recorder.read);

/** The time and how loud it is. Only `transform` moves, and not through React. */
function Meter() {
  const time = useRef<HTMLSpanElement>(null), level = useRef<HTMLElement>(null);
  useEffect(() => {
    let shown = 0;
    const draw = () => {
      if (time.current) time.current.textContent = clock(recorder.seconds());
      // Up at once and down slowly, as the eye expects of a level.
      shown = Math.max(recorder.level(), shown * 0.8);
      if (level.current) level.current.style.transform = `scaleX(${shown.toFixed(3)})`;
    };
    draw();
    const timer = window.setInterval(draw, 100);
    return () => window.clearInterval(timer);
  }, []);
  return <><span ref={time} className="recorder-time" role="timer" data-recording-time />
    <span className="recorder-level" aria-hidden="true"><i ref={level} data-recording-level /></span></>;
}

/** What one recording shows and offers: in the bar, and in the form of quick capture. */
export function RecorderRow() {
  const { phase, form, message, fleeting } = useRecording();
  const [asking, setAsking] = useState(false);
  useEffect(() => { if (phase === "none" || phase === "starting") setAsking(false); }, [phase]);
  if (phase === "none") return null;
  const going = phase === "recording" || phase === "paused";
  const cancel = () => { if (recorder.seconds() < 3 && going) void recorder.cancel(); else setAsking(true); };
  if (asking) return <div className="recorder-row" role="group" aria-label={t("record.delete", "Delete recording")}>
    <span className="recorder-words">{t("record.deleteAsk", "Delete this recording? It cannot be brought back.")}</span>
    <button type="button" className="ghost" autoFocus data-recording-keep onClick={() => setAsking(false)}>{t("record.keepIt", "Keep it")}</button>
    <button type="button" className="ghost danger" data-recording-delete onClick={() => { setAsking(false); void recorder.cancel(); }}>{t("common.delete", "Delete")}</button>
  </div>;
  return <div className="recorder-row" role="group" aria-label={t("record.title", "Recording")} data-recording={phase}>
    {phase === "starting" && <span className="recorder-words" role="status">{t("record.asking", "Waiting for the microphone…")}</span>}
    {phase === "saving" && <span className="recorder-words" role="status">{t("record.saving", "Saving the recording…")}</span>}
    {phase === "failed" && <span className="recorder-words" role="alert">{message}</span>}
    {(going || phase === "ready") && <>
      <span className="recorder-dot" data-on={phase === "recording" || undefined} aria-hidden="true" />
      <span className="sr-only" role="status">{phase === "recording" ? t("record.on", "Recording") : phase === "paused" ? t("record.paused", "Paused") : t("record.ready", "Recorded")}</span>
      <Meter />
    </>}
    {going && <>
      <button type="button" className="icobtn" data-recording-pause aria-label={phase === "paused" ? t("record.resume", "Go on recording") : t("record.pause", "Pause recording")}
        title={phase === "paused" ? t("record.resume", "Go on recording") : t("record.pause", "Pause recording")}
        onClick={() => void (phase === "paused" ? recorder.resume() : recorder.pause())}><Icon name={phase === "paused" ? "microphone" : "pause"} /></button>
      <button type="button" className={form ? "secondary" : "primary"} data-recording-stop onClick={() => void recorder.stop()}>{t("record.stop", "Stop")}</button>
    </>}
    {phase === "failed" && <button type="button" className="ghost" data-recording-again onClick={() => void recorder.again()}>{t("common.tryAgain", "Try again")}</button>}
    {phase !== "saving" && <button type="button" className="icobtn" data-recording-cancel
      aria-label={phase === "failed" ? t("common.close", "Close") : t("record.delete", "Delete recording")}
      title={phase === "failed" ? t("common.close", "Close") : t("record.delete", "Delete recording")}
      // What could not be saved stays on the device and is offered again.
      onClick={() => phase === "failed" ? void recorder.leave() : phase === "starting" ? void recorder.cancel() : cancel()}>
      <Icon name={phase === "failed" || phase === "starting" ? "x" : "trash"} /></button>}
    {going && (message || fleeting) && <span className="recorder-note" role="status">{message || t("record.fleeting", "Nothing is kept in this browser: closing the tab loses the recording.")}</span>}
  </div>;
}

/** A recording an earlier run of the app left on this device. */
function LeftRow({ host, left, onDone }: { host: NoteHost; left: LeftRecording; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState("");
  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setProblem("");
    try {
      const text = await work();
      if (text) taskNotice({ text });
      onDone();
    } catch (error) {
      // Cut off before the first sound was written.
      if ((error as { code?: string }).code === "recording_empty") { await host.recordings!.drop(left.id).catch(() => undefined); onDone(); }
      else setProblem(errorMessage(error));
    } finally { setBusy(false); }
  };
  const at = new Date(left.started);
  return <div className="recorder-row" role="group" aria-label={recordingName(left.started)} data-recording-left={left.id}>
    <span className="recorder-words" role={problem ? "alert" : "status"}>{problem || (asking ? t("record.deleteAsk", "Delete this recording? It cannot be brought back.")
      : t("record.left", "A recording from {date}, {time} is not in your notes yet.", { date: shortDate(localDate(at)), time: clockTime(at) }))}</span>
    {asking ? <>
      <button type="button" className="ghost" disabled={busy} onClick={() => setAsking(false)}>{t("record.keepIt", "Keep it")}</button>
      <button type="button" className="ghost danger" data-left-delete disabled={busy} onClick={() => void run(async () => { await host.recordings!.drop(left.id); return ""; })}>{t("common.delete", "Delete")}</button>
    </> : <>
      <button type="button" className="primary" data-left-keep disabled={busy} onClick={() => void run(() => keepLeft(host, left))}>{busy ? t("record.savingShort", "Saving…") : t("record.saveLeft", "Save it")}</button>
      <button type="button" className="icobtn" disabled={busy} aria-label={t("record.delete", "Delete recording")} title={t("record.delete", "Delete recording")} onClick={() => setAsking(true)}><Icon name="trash" /></button>
    </>}
  </div>;
}

/** The recording that goes on, or else what an earlier run left. It stands over every page of the app, as a notice does. */
export default function RecorderBar({ host }: { host: NoteHost }) {
  const { phase, form } = useRecording();
  const [left, setLeft] = useState<LeftRecording[]>([]);
  useEffect(() => {
    let live = true;
    // Never while one is made: looking ends what this window still records.
    const look = () => { if (!recorder.busy) void host.recordings?.left().then((found) => { if (live) setLeft(found); }, () => undefined); };
    look();
    window.addEventListener(LEFT_EVENT, look);
    return () => { live = false; window.removeEventListener(LEFT_EVENT, look); };
  }, [host]);
  const own = phase !== "none" && !form;
  if (!own && (phase !== "none" || !left.length)) return null;
  return createPortal(<div className="task-toast recorder-bar" data-recorder-bar>
    {own ? <RecorderRow /> : <LeftRow key={left[0].id} host={host} left={left[0]} onDone={() => setLeft((all) => all.slice(1))} />}
  </div>, document.body);
}
