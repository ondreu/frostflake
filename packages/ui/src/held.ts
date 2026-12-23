import { useSyncExternalStore } from "react";

/** State that outlives the page showing it: what is still being saved finishes even when nobody looks. */
export class Held<T extends object> {
  now: T;
  private listeners = new Set<() => void>();
  constructor(first: T, private readonly told: (now: T) => void = () => {}) { this.now = first; }
  set(change: Partial<T>): void {
    this.now = { ...this.now, ...change };
    this.told(this.now);
    for (const listener of [...this.listeners]) listener();
  }
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
}

export const useHeld = <T extends object>(held: Held<T>): T => useSyncExternalStore(held.subscribe, () => held.now);
