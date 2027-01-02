// What was changed in a base, the latest last, so Undo goes back one step at a
// time. Kept while the app runs: a base that is left and opened again can
// still take back what was done in it.

import type { UndoStep } from "./base-write.ts";

/** What an undo could not take back, and what is to be said beside "Undone." */
export type Reverted = { problem?: unknown; doubt?: string };
/** One change as the person made it, however many files it wrote. */
export type Act = { undo?: UndoStep[]; /** An undo of more than values. */ revert?: () => Promise<Reverted | void>;
  /** It changed only a draft of the view. */ draft?: true;
  /** What the screen does once it is taken back: shows the view that was open. */ back?: () => void };

/** Changes that are kept for one base. */
export const MOST_ACTS = 200;

const kept = new WeakMap<object, Map<string, Act[]>>();

/** The changes made in what is open under this name, for this vault. */
export function actsOf(host: object, opened: string): Act[] {
  let all = kept.get(host);
  if (!all) kept.set(host, all = new Map());
  let acts = all.get(opened);
  if (!acts) all.set(opened, acts = []);
  return acts;
}

/** Adds a change that can be taken back; the oldest goes when there are too many. */
export function addAct(acts: Act[], { undo, revert, draft, back }: Act): void {
  if (!undo?.length && !revert) return;
  acts.push({ ...(undo ? { undo } : {}), ...(revert ? { revert } : {}), ...(draft ? { draft } : {}), ...(back ? { back } : {}) });
  if (acts.length > MOST_ACTS) acts.splice(0, acts.length - MOST_ACTS);
}

/** Forgets the steps of a draft that is gone. */
export function dropDrafts(acts: Act[]): void {
  for (let at = acts.length - 1; at >= 0; at -= 1) if (acts[at].draft) acts.splice(at, 1);
}
