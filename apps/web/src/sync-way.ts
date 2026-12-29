// Which way a vault syncs in this browser: between the devices, through a
// server, or not at all. All its tabs follow one choice, and only one way
// runs at a time: whoever syncs the vault, or sets that up, holds a lock.
// Changing the way keeps everything that is set up.

import type { SyncWay } from "../../../packages/ui/src/sync-page.tsx";
import { loadSyncPublicConfig } from "./server-config.ts";

export type Way = SyncWay | "off";

const choice = (vault: string) => `rust-pkm-sync-way:${vault}`;
const lock = (vault: string) => `rust-pkm-way:${vault}`;

/** What the vault does now. Before anyone chose, whatever is set up runs. */
export function wayOf(vault: string): Way {
  const chosen = localStorage.getItem(choice(vault));
  return chosen === "mesh" || chosen === "server" || chosen === "off" ? chosen
    : loadSyncPublicConfig(vault) ? "server" : "mesh";
}

/** Keeps the choice. The other tabs follow at once, this one when `WayStore.choose` says so. */
export const saveWay = (vault: string, way: Way) => localStorage.setItem(choice(vault), way);

export const forgetWay = (vault: string) => localStorage.removeItem(choice(vault));

/**
 * Waits until nothing else syncs the vault, and keeps it that way until the
 * returned function is called. Null when the vault goes another `way` by
 * then, or when `signal` ends the wait.
 */
export function holdWay(vault: string, way: SyncWay | null, signal?: AbortSignal): Promise<(() => void) | null> {
  const mine = () => way === null || wayOf(vault) === way;
  if (!navigator.locks) return Promise.resolve(mine() ? () => {} : null);
  return new Promise((resolve) => {
    navigator.locks.request(lock(vault), { signal }, () => {
      if (!mine()) return resolve(null);
      return new Promise<void>((release) => resolve(() => release()));
    }).catch(() => resolve(null));
  });
}

export type WayStore = ReturnType<typeof wayStore>;

/** The open vault's way, which another tab can change too. */
export function wayStore(vault: string) {
  const listeners = new Set<() => void>();
  const tell = () => listeners.forEach((listener) => listener());
  addEventListener("storage", (event) => {
    if (event.key === choice(vault) || event.key === null) tell();
  });
  return {
    get: () => wayOf(vault),
    choose(way: Way) {
      saveWay(vault, way);
      tell();
    },
    hold: (way: SyncWay | null, signal?: AbortSignal) => holdWay(vault, way, signal),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
