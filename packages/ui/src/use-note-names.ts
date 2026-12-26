import { useEffect, useSyncExternalStore } from "react";
import type { NoteHost, Snapshot } from "./host";
import { forgetTitles, hasCaptureName, learnTitles, namesVersion, readTitles, watchNames } from "./note-names.ts";
import { findPaths, listAt, MOST } from "./vault-paths.ts";

/** Draws the caller again when a note's title becomes known or changes. */
export const useNames = (): number => useSyncExternalStore(watchNames, namesVersion);

/** Keeps the titles of the open vault: once for the whole app. */
export function useNoteTitles(host: NoteHost, refresh: number, note: Snapshot | undefined): void {
  useEffect(() => forgetTitles, [host]);
  useEffect(() => {
    let live = true;
    void findPaths(host, [{ captured: true, limit: MOST }], listAt(host, refresh)).then(([{ paths }]) => readTitles(host, paths, () => live)).catch(() => undefined);
    return () => { live = false; };
  }, [host, refresh]);
  // The open note says it itself, also when its title was just typed.
  const path = note && hasCaptureName(note.path) ? note.path : null;
  const source = path === null ? "" : note!.source;
  useEffect(() => {
    if (path === null) return;
    let live = true;
    void host.properties(source).then(({ error, properties }) => {
      // Half-typed properties are no reason to show the number.
      if (live && !error) learnTitles([{ path, properties: properties ?? [] }]);
    }, () => undefined);
    return () => { live = false; };
  }, [host, path, source]);
}

const MOVED = "frostflake-note-moved";

/** Says that finishing a capture, or taking that back, gave a note another path. */
export function noteMoved(from: string, to: string): void {
  if (from !== to) window.dispatchEvent(new CustomEvent(MOVED, { detail: { from, to } }));
}
export function onNoteMoved(listener: (from: string, to: string) => void): () => void {
  const heard = (event: Event) => { const { from, to } = (event as CustomEvent<{ from: string; to: string }>).detail; listener(from, to); };
  window.addEventListener(MOVED, heard);
  return () => window.removeEventListener(MOVED, heard);
}
