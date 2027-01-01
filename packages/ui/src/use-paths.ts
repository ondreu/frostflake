import { useEffect, useMemo, useState } from "react";
import { errorMessage, type NoteHost, type PathAsk, type PathsFound } from "./host";
import { findPaths, listAt, newList, PathFinder } from "./vault-paths.ts";

export type Paths = { paths: string[] | null; /** These are all there are. */ all: boolean; total: number; error: string; /** The words these are the answer to. */ words?: string };
const NOTHING: Paths = { paths: null, all: false, total: 0, error: "" };

/**
 * The paths a picker offers (see `PathFinder`), and more of them as `words`
 * are typed. `keep`: paths that are wanted first, if the vault has them.
 * `refresh`: looks again when it changes; without it once per opening.
 */
export function usePaths(host: NoteHost, ask: PathAsk | null, words = "", { keep, refresh }: { keep?: readonly string[]; refresh?: number } = {}): Paths {
  const key = ask && JSON.stringify(ask);
  const kept = keep?.join("\n");
  const finder = useMemo(() => key === null ? null
    : new PathFinder(host, JSON.parse(key), refresh === undefined ? newList() : listAt(host, refresh), kept?.split("\n").filter(Boolean)), [host, key, kept, refresh]);
  const [found, setFound] = useState(NOTHING);
  useEffect(() => {
    if (!finder) return;
    let live = true;
    finder.find(words).then(() => { if (live && finder.paths) setFound({ paths: finder.paths, all: finder.all, total: finder.total, error: "", words }); },
      (problem) => { if (live) setFound((now) => ({ paths: now.paths ?? [], all: false, total: 0, error: errorMessage(problem) })); });
    return () => { live = false; };
  }, [finder, words]);
  return found;
}

/** Answers to several questions about the names of files, asked again whenever `refresh` changes. */
export function useFound(host: NoteHost, asks: PathAsk[], refresh: number): { found: ((ask: PathAsk) => PathsFound) | null; /** This one was answered. */ knows: (ask: PathAsk) => boolean; error: string } {
  const key = JSON.stringify(asks);
  const [state, setState] = useState<{ answers: Map<string, PathsFound> | null; error: string }>({ answers: null, error: "" });
  useEffect(() => {
    let live = true;
    const asked: PathAsk[] = JSON.parse(key);
    findPaths(host, asked, listAt(host, refresh)).then(
      (found) => { if (live) setState({ answers: new Map(asked.map((ask, at) => [JSON.stringify(ask), found[at]])), error: "" }); },
      (problem) => { if (live) setState((now) => ({ answers: now.answers, error: errorMessage(problem) })); });
    return () => { live = false; };
  }, [host, key, refresh]);
  const { answers, error } = state;
  // A type that just came is not counted yet.
  return { found: answers && ((ask) => answers.get(JSON.stringify(ask)) ?? { paths: [], total: 0 }), knows: (ask) => !!answers?.has(JSON.stringify(ask)), error };
}
