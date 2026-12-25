import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, type NoteHost } from "./host";
import { arrangementText, OBJECTS_PATH, PLAIN, readArrangement, type Arrangement } from "./object-look.ts";

export type Arranging = {
  arrangement: Arrangement;
  /** Shows a change at once and saves it over what is in the vault by then. */
  arrange: (change: (now: Arrangement) => Arrangement) => void;
};

/** The file's text, null when there is none yet. Any other failure throws, so that nothing is written over a file that could not be read. */
async function stored(host: NoteHost): Promise<string | null> {
  try { return await host.readText(OBJECTS_PATH); } catch (error) {
    const { code, message } = (error ?? {}) as { code?: string; message?: string };
    if (code === "not_found" || /not found/i.test(message ?? "")) return null;
    throw error;
  }
}

/** The order and the looks of the object list, from the vault. */
export function useArrangement(host: NoteHost, on: boolean, refresh: number, onProblem: (message: string) => void): Arranging {
  const [arrangement, setArrangement] = useState<Arrangement>(PLAIN);
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const waiting = useRef(0);
  const problem = useRef(onProblem);
  problem.current = onProblem;
  useEffect(() => {
    if (!on) { setArrangement(PLAIN); return; }
    let live = true;
    void stored(host).then((text) => {
      // A change on its way to the vault is newer than what was read.
      if (!live || waiting.current) return;
      try {
        const next = readArrangement(text);
        setArrangement((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
      } catch { setArrangement(PLAIN); }
    }, () => {});
    return () => { live = false; };
  }, [host, on, refresh]);
  const arrange = useCallback((change: (now: Arrangement) => Arrangement) => {
    setArrangement(change);
    waiting.current += 1;
    // One after the other: each starts from what the one before it wrote.
    saving.current = saving.current.then(async () => {
      try {
        const text = await stored(host);
        await host.writeConfig(OBJECTS_PATH, arrangementText(text, change(readArrangement(text))));
      } catch (error) {
        try { setArrangement(readArrangement(await stored(host))); } catch { setArrangement(PLAIN); }
        problem.current(errorMessage(error));
      } finally { waiting.current -= 1; }
    });
  }, [host]);
  return useMemo(() => ({ arrangement, arrange }), [arrangement, arrange]);
}
