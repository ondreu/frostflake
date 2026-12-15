/**
 * A heartbeat subscription whose callback may change on every render without
 * restarting the timer. Hearth re-renders often; an effect that lists an inline
 * callback in its dependencies would clear and re-arm the 2 s tick each time,
 * so a healthy card would never signal and the 5 s watchdog would stop it.
 */
export type StableHeartbeat = {
  update(onTick: () => void): void;
  start(): void;
  stop(): void;
};

export function createStableHeartbeat(onTick: () => void, intervalMs = 2_000): StableHeartbeat {
  let latest = onTick;
  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    update(next) { latest = next; },
    start() {
      if (timer !== undefined) return;
      timer = setInterval(() => latest(), intervalMs);
    },
    stop() {
      if (timer === undefined) return;
      clearInterval(timer);
      timer = undefined;
    },
  };
}
