import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import type { NoteHost } from "./host";
import { LEFT_EVENT, recordingSignal } from "./recording-signal";

const RecorderBar = lazy(() => import("./recorder-bar"));

/** Loads the recorder's bar once there is something for it to show: most days nobody records. */
export function RecorderPlace({ host }: { host: NoteHost }) {
  const goes = useSyncExternalStore(recordingSignal.subscribe, recordingSignal.read);
  const [left, setLeft] = useState(false);
  useEffect(() => {
    let live = true;
    const found = () => setLeft(true);
    setLeft(false);
    // Never while one is made: looking ends what this window still records.
    if (!recordingSignal.read()) void host.recordings?.left().then((all) => { if (live && all.length) found(); }, () => undefined);
    window.addEventListener(LEFT_EVENT, found);
    return () => { live = false; window.removeEventListener(LEFT_EVENT, found); };
  }, [host]);
  return goes || left ? <Suspense fallback={null}><RecorderBar host={host} /></Suspense> : null;
}
