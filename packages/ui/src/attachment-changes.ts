import { useSyncExternalStore } from "react";

// Files whose bytes this window replaced: every view of one reads it again.

const versions = new Map<string, number>();
const listeners = new Set<() => void>();

/** The bytes of the file at `path` were replaced. */
export function fileChanged(path: string): void {
  versions.set(path, (versions.get(path) ?? 0) + 1);
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Counts the replacements of the file at `path`. */
export const useFileVersion = (path: string): number => useSyncExternalStore(subscribe, () => versions.get(path) ?? 0);
/** The same, asked once. */
export const fileVersion = (path: string): number => versions.get(path) ?? 0;
