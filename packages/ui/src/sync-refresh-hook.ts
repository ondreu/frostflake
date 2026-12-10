import { useEffect, useRef } from "react";
import { createSyncFileRefresh, type FileRefreshTracker } from "./sync-refresh";

/**
 * The shared editor hook: every host passes the marker from its sync status,
 * and the same debounced reload follows on desktop, Android and web.
 */
export function useSyncFileRefresh(marker: number | undefined, refresh: () => void) {
  const latest = useRef(refresh);
  latest.current = refresh;
  const tracker = useRef<FileRefreshTracker | null>(null);
  if (!tracker.current) tracker.current = createSyncFileRefresh(() => latest.current());
  useEffect(() => {
    tracker.current?.report(marker);
  }, [marker]);
  useEffect(() => () => tracker.current?.dispose(), []);
}
