import { useSyncExternalStore } from "react";

/** Whether the app checks spelling itself now; the browser's own check then stays off, or every word would be underlined twice. */
let own = false;
const heard = new Set<() => void>();
export const useOwnSpelling = () => useSyncExternalStore((change) => { heard.add(change); return () => { heard.delete(change); }; }, () => own);
export function setOwnSpelling(next: boolean): void {
  if (own === next) return;
  own = next;
  heard.forEach((each) => each());
}
