import { useEffect, useState } from "react";
import type { NoteHost, TaskAsk, TasksFound } from "./host.ts";
import { findTasks } from "./task-list.ts";

/** The answer to `ask`, asked once typing rests and again when `version` changes; null without one. The old answer stays until the new one is here. */
export function useFoundTasks(host: NoteHost | undefined, ask: TaskAsk | null, version: unknown): TasksFound | null {
  const [found, setFound] = useState<TasksFound | null>(null);
  const key = ask && JSON.stringify(ask);
  useEffect(() => {
    if (!key || !host) { setFound(null); return; }
    let live = true;
    const read = (again: boolean): Promise<void> => findTasks(host, JSON.parse(key) as TaskAsk).then((next) => { if (live) setFound(next); },
      // Another view's question may have ended this one.
      () => live && again ? read(false) : undefined);
    const timer = window.setTimeout(() => void read(true), 200);
    return () => { live = false; window.clearTimeout(timer); };
  }, [host, key, version]);
  return key ? found : null;
}
