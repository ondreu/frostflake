import { useEffect, useRef } from "react";

/**
 * A list that is edited faster than it is saved. `base` is the list last sent,
 * while its saves are in flight and until the file shows it: an edit builds on
 * that, not on `items`, which are stale during a held save. So quick removals compose.
 */
export function usePendingList(items: string[], onCommit: (items: string[]) => Promise<unknown>) {
  const pending = useRef<{ items: string[]; saves: number } | null>(null);
  const shownKey = JSON.stringify(items);
  useEffect(() => {
    // The file's value changed and no save is in flight: the props are current.
    if (pending.current?.saves === 0) pending.current = null;
  }, [shownKey]);
  const base = (): string[] => pending.current?.items ?? items;
  const send = (next: string[]): Promise<boolean> => {
    const flight = pending.current ?? { items: next, saves: 0 };
    flight.items = next;
    flight.saves += 1;
    pending.current = flight;
    const settle = (saved: unknown) => {
      flight.saves -= 1;
      // A save that failed leaves the file as it was: the props are right again.
      if (saved === false && flight.saves === 0 && pending.current === flight) pending.current = null;
    };
    return onCommit(next).then((saved) => { settle(saved); return saved !== false; }, () => { settle(false); return false; });
  };
  /** Removes the first occurrence of a value, if it is still in the list. */
  const remove = (item: string) => {
    const list = base();
    const at = list.indexOf(item);
    if (at >= 0) void send(list.filter((_, i) => i !== at));
  };
  /** False when the file refused them. */
  const add = async (values: string[]): Promise<boolean> => {
    const list = base();
    const next = [...list, ...values.filter((value, at) => !list.includes(value) && values.indexOf(value) === at)];
    return next.length === list.length || await send(next);
  };
  return { base, send, remove, add };
}
