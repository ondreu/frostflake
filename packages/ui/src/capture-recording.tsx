import { lazy, Suspense, useEffect, useRef, useSyncExternalStore } from "react";
import type { NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { recorder, recordingName } from "./recording";

const RecorderRow = lazy(() => import("./recorder-bar").then((module) => ({ default: module.RecorderRow })));

/**
 * Recording in the forms of quick capture: the button, or what is recorded.
 * A form that closes without saving leaves its recording on the device, where
 * it is offered again.
 */
export function useCaptureRecording(host: NoteHost) {
  const { phase, form } = useSyncExternalStore(recorder.subscribe, recorder.read);
  const mine = useRef(false);
  useEffect(() => () => { if (mine.current && recorder.read().form) void recorder.leave(); }, []);
  const there = mine.current && form && phase !== "none";
  const start = () => { mine.current = true; void recorder.start(host, { note: null, form: true, put: async () => "" }); };
  return {
    /** There is sound to save with the capture, or there will be. */
    there: there && phase !== "starting" && phase !== "failed",
    button: (className: string) => host.recordings && !there && <button type="button" className={className} data-capture-record disabled={phase !== "none"}
      title={phase === "none" ? undefined : t("record.one", "Another recording is not done yet.")} onClick={start}><Icon name="microphone" />{t("slash.record", "Record audio")}</button>,
    row: there && <div className="recorder-form"><Suspense fallback={null}><RecorderRow /></Suspense></div>,
    /** Saves the capture with the recording in it. What was recorded waits on when that fails. */
    async save<T>(title: string, body: string, write: (title: string, body: string) => Promise<T>): Promise<T | null> {
      if (!there) return write(title, body);
      await recorder.stop();
      const file = await recorder.save();
      // The row says why.
      if (!file) return null;
      try {
        const made = await write(title || recordingName(Date.now()), body.trim() ? `${body.trimEnd()}\n\n${file.embed}` : file.embed);
        recorder.captured(true);
        return made;
      } catch (error) {
        recorder.captured(false);
        throw error;
      }
    },
  };
}
