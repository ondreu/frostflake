import { useEffect, useRef, useState } from "react";
import { answers, BaseRows, Gone, isStopped, sameQuestion, type Question } from "./base-rows.ts";
import { errorMessage, type BaseResult, type NoteHost } from "./host";

/** Rows that come with an answer; the others follow when they are scrolled to. */
const FIRST = 200;
/** Long enough that a large vault is not looked through at each click. */
const LOOK_AGAIN = 15_000;
/** Rows on paper. */
export const PRINTED = 5_000;
/** Groups that come with an answer, and that a button adds. */
export const GROUPS = 200;

export type Asked = {
  /** Names what is open, also where it is no file. */
  opened: string | null;
  base: string | null;
  /** The view as it is named outside, and where it is in the text. */
  view: number;
  at: number;
  search: string;
  source: string | null;
  thisPath?: string;
  /** Another number when files changed elsewhere. */
  refresh: number;
  print: boolean;
};
export type Loaded = { opened: string | null; view: number; search: string; question: Question; result: BaseResult; rows: BaseRows; automatic: boolean };

/**
 * One view of a base, asked again whenever it may have changed. A question
 * that another one overtakes is withdrawn, and what is on the screen stays
 * until the new rows are here.
 */
export function useBaseRows(host: NoteHost, asked: Asked) {
  const { opened, base, view, at, search, source, thisPath, refresh, print } = asked;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  /** Counts the rows that came in, to draw them. */
  const [, setCame] = useState(0);
  /** The files written here since the last answer; null when others may have changed too. */
  const written = useRef<Set<string> | null>(null);
  const seen = useRef(refresh);
  if (seen.current !== refresh) { seen.current = refresh; written.current = null; }
  const options = { ...(source !== null ? { source } : {}), ...(thisPath ? { thisPath } : {}) };

  const question: Question = { opened, view, at, search, source, thisPath, refresh, version };

  /** Asks again: after writing these files, or when any may have changed. */
  function again(paths: readonly string[] | null) {
    written.current = paths && written.current && new Set([...written.current, ...paths]);
    setVersion((count) => count + 1);
  }

  useEffect(() => {
    let live = true;
    let answered = false;
    let later: ReturnType<typeof setTimeout> | undefined;
    const stop = new AbortController();
    const before = loaded && answers(loaded, opened, view, search) ? loaded.rows : null;
    const told = written.current;
    written.current = new Set();
    host.askBase(base, { view: at, search, rows: print ? PRINTED : FIRST, groups: Math.max(GROUPS, before?.groups.length ?? 0), properties: true, windows: before?.windows() ?? [] },
      { ...options, ...(told ? { changed: [...told] } : {}), signal: stop.signal }).then(
      (result) => {
        if (!live) return;
        answered = true;
        before?.end();
        const rows = new BaseRows(host, result, () => setCame((count) => count + 1), (problem) => {
          if (!live) return;
          if (isStopped(problem)) again([]); else setError(errorMessage(problem));
        }, before);
        setLoaded({ opened, view, search, question, result, rows, automatic: base === null && source === null });
        setError("");
        // What was shown at once may be from before a change made elsewhere.
        if (result.old) again(null);
        // A large vault took our word for what changed: look once for what others did.
        else if (told) later = setTimeout(() => again(null), LOOK_AGAIN);
      },
      (problem) => { if (live) { setLoaded(null); setError(errorMessage(problem)); } },
    );
    return () => {
      live = false;
      clearTimeout(later);
      if (answered) return;
      stop.abort();
      // Nothing came of this question, so the next one says what it said.
      written.current = told && written.current && new Set([...told, ...written.current]);
    };
  }, [host, opened, view, at, refresh, version, source, thisPath, search, print]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Does something with every row of the view. The answer on the screen is
   * used only when nothing newer is asked. One that is not kept any more is
   * asked again once, and `work` starts over. `found` keeps to what is searched
   * for now, also while the rows on the screen are of the search before.
   */
  async function withRows<T>(work: (rows: BaseRows) => Promise<T>, found = true): Promise<T> {
    const wanted = found ? search : "";
    if (loaded && sameQuestion(loaded.question, { ...question, search: wanted })) {
      try { return await work(loaded.rows); } catch (problem) { if (!(problem instanceof Gone)) throw problem; }
    }
    return work(new BaseRows(host, await host.askBase(base, { view: at, search: wanted }, options)));
  }

  return { loaded, error, again, withRows, question };
}
