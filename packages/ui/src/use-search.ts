import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, type NoteHost, type Reading, type SearchCriteria, type SearchHit, type SearchModelStatus, type SearchPage } from "./host";
import { hitGroups, typedWords, type HitGroup } from "./search-view.ts";

/** A key press waits this long for the next one before it asks. */
const TYPING = 40;
/** Search by meaning costs a model run: it waits for a pause. */
const THINKING = 200;
/** While the vault is still being read, the same question finds more. */
const READING = 300;

export type SearchMode = "all" | "words" | "meaning";
export type Found = {
  groups: HitGroup[];
  /** Notes the words find on all pages. */
  total: number;
  /** An answer to what is typed now is on its way; what is shown answers what was typed before. */
  pending: boolean;
  error: string;
  /** How far reading the vault is; null once all of it is searched. */
  reading: Reading | null;
  /** Loads the next page; null on the last one. */
  more: (() => void) | null;
};

/**
 * The one search behind every field. The same words give the same notes in
 * the same order on Hearth, in the switcher, on the phone and in Deep search.
 * Nothing here holds up typing: answers arrive when they do, and an old one
 * never replaces a newer one.
 */
export function useSearch(host: NoteHost, typed: string, { criteria = null, recent = [], mode = "all", active = true }: {
  criteria?: SearchCriteria | null; recent?: string[]; mode?: SearchMode;
  /** Whether the field is in use: from then on the host may read the vault ahead. */
  active?: boolean;
} = {}): Found {
  const query = typed.trim();
  const filters = JSON.stringify(criteria);
  const key = JSON.stringify([query, filters, mode]);
  const nothing = !query && !criteria;
  const [page, setPage] = useState<SearchPage | null>(null);
  const [meaning, setMeaning] = useState<SearchHit[]>([]);
  const [answered, setAnswered] = useState("");
  const [error, setError] = useState("");
  const current = useRef(key);
  current.current = key;
  const last = useRef(recent);
  last.current = recent;
  const paged = useRef(false);

  useEffect(() => {
    if (active) void host.search("").catch(() => undefined);
  }, [host, active]);

  useEffect(() => {
    if (nothing || !active) { setPage(null); setMeaning([]); setError(""); setAnswered(key); return; }
    let live = true;
    paged.current = false;
    const timers = new Set<number>();
    const later = (run: () => void, wait: number) => {
      const timer = window.setTimeout(() => { timers.delete(timer); run(); }, wait);
      timers.add(timer);
    };
    const words = () => {
      void host.search(query, criteria, null, last.current).then((next) => {
        if (!live) return;
        // Whoever asked for more keeps what they see; a fresh first page would take it away.
        if (!paged.current) setPage(next);
        setError("");
        setAnswered(key);
        if (next.reading && !paged.current) later(words, READING);
      }, (problem) => {
        if (!live) return;
        setPage(null);
        setError(errorMessage(problem));
        setAnswered(key);
      });
    };
    const model = mode !== "words" && typedWords(query).length > 2 ? host.searchModel : undefined;
    const near = () => {
      void model!.find(query, criteria, mode === "meaning").then((next) => {
        if (!live) return;
        setMeaning(next?.hits ?? []);
        if (mode === "meaning") setAnswered(key);
        // The model still reads, or is being fetched: more notes may be near.
        if (!next || next.read.done < next.read.total) later(near, 2_000);
      }, () => { if (live) { setMeaning([]); if (mode === "meaning") setAnswered(key); } });
    };
    if (mode === "meaning") { setPage(null); if (!model) { setMeaning([]); setAnswered(key); } }
    else later(words, TYPING);
    if (model) later(near, THINKING);
    else setMeaning([]);
    return () => { live = false; for (const timer of timers) window.clearTimeout(timer); };
    // `criteria` is compared by value through `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, key, active]);

  const cursor = page?.next_cursor ?? null;
  const more = useCallback(() => {
    if (!cursor) return;
    paged.current = true;
    void host.search(query, criteria, cursor, last.current).then((next) => {
      if (current.current !== key) return;
      setPage((shown) => {
        if (!shown || shown.next_cursor !== cursor) return shown;
        const known = new Set(shown.hits.map(({ path }) => path));
        return { ...next, hits: [...shown.hits, ...next.hits.filter(({ path }) => !known.has(path))] };
      });
    }, (problem) => { if (current.current === key) setError(errorMessage(problem)); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, key, cursor]);

  return {
    groups: useMemo(() => hitGroups(page, meaning), [page, meaning]),
    total: page?.total ?? 0,
    pending: !nothing && active && answered !== key,
    error,
    reading: page?.reading && page.reading.done < page.reading.total ? page.reading : null,
    more: cursor && !nothing ? more : null,
  };
}

/** The model as it is now; asked again while something is under way. */
export function useSearchModel(host: NoteHost): { status: SearchModelStatus | null; act: (action: "download" | "cancel" | "remove") => Promise<void> } {
  const model = host.searchModel;
  const [status, setStatus] = useState<SearchModelStatus | null>(null);
  const [asked, setAsked] = useState(0);
  const busy = status !== null && (status.state === "downloading" || status.state === "opening"
    || (status.state === "ready" && (!status.read || status.read.done < status.read.total)));
  useEffect(() => {
    if (!model) { setStatus(null); return; }
    let live = true;
    const ask = () => void model.status().then((next) => { if (live) setStatus(next); }, () => undefined);
    ask();
    // Slowly at rest too: a note may change, or another window remove the model.
    const timer = window.setInterval(ask, busy ? 500 : 5_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [model, busy, asked]);
  const act = useCallback(async (action: "download" | "cancel" | "remove") => {
    try { await model?.[action](); } finally { setAsked((count) => count + 1); }
  }, [model]);
  return { status, act };
}
