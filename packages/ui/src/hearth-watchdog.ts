/**
 * Per-card lifecycle watchdog (Hearth slice 3). Each card owns its state;
 * a hang, a revocation, leaving the viewport or leaving Hearth stops only
 * that card (or, for teardown, every card). The runner maps these states to
 * worker start/stop, so a busy loop in one card never freezes Hearth or the
 * other cards: each card runs in its own worker with its own watchdog.
 */

export type CardLifecycleState = "running" | "paused" | "stopped";
export type CardStopReason = "watchdog" | "teardown" | "revoked";

export type CardWatchdog = {
  register(id: string, initial?: CardLifecycleState): CardLifecycleState;
  heartbeat(id: string): void;
  /** The card does not run now (it waits for Run, or is off screen); its silence means nothing. */
  rest(id: string): void;
  setVisible(id: string, visible: boolean): CardLifecycleState;
  revoke(id: string): CardLifecycleState;
  restart(id: string): CardLifecycleState;
  teardownAll(): void;
  state(id: string): CardLifecycleState;
  isAlive(id: string): boolean;
  dispose(): void;
};

export const CARD_WATCHDOG_MS = 5_000;

export function createCardWatchdog(options: {
  timeoutMs?: number;
  onStop?: (id: string, reason: CardStopReason) => void;
} = {}): CardWatchdog {
  const timeoutMs = options.timeoutMs ?? CARD_WATCHDOG_MS;
  const cards = new Map<string, { state: CardLifecycleState; timer?: ReturnType<typeof setTimeout> }>();

  function arm(id: string, entry: { state: CardLifecycleState; timer?: ReturnType<typeof setTimeout> }) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (entry.state !== "running") return;
      entry.state = "stopped";
      options.onStop?.(id, "watchdog");
    }, timeoutMs);
  }

  function disarm(entry: { timer?: ReturnType<typeof setTimeout> }) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = undefined;
  }

  return {
    register(id, initial = "running") {
      const existing = cards.get(id);
      if (existing) return existing.state;
      const entry = { state: initial };
      cards.set(id, entry);
      if (initial === "running") arm(id, entry);
      return entry.state;
    },
    heartbeat(id) {
      const entry = cards.get(id);
      if (entry?.state === "running") arm(id, entry);
    },
    rest(id) {
      const entry = cards.get(id);
      if (entry) disarm(entry);
    },
    setVisible(id, visible) {
      let entry = cards.get(id);
      if (!entry) {
        // Timed only from its first sign of life: a card that still loads, or
        // waits for Run, has not stopped responding.
        entry = { state: visible ? "running" : "paused" };
        cards.set(id, entry);
        return entry.state;
      }
      if (entry.state === "stopped") return entry.state;
      if (visible && entry.state === "paused") {
        entry.state = "running";
      } else if (!visible && entry.state === "running") {
        entry.state = "paused";
        disarm(entry);
      }
      return entry.state;
    },
    revoke(id) {
      const entry = cards.get(id);
      if (!entry) return "stopped";
      if (entry.state !== "stopped") {
        entry.state = "stopped";
        disarm(entry);
        options.onStop?.(id, "revoked");
      }
      return entry.state;
    },
    restart(id) {
      let entry = cards.get(id);
      if (!entry) {
        entry = { state: "running" };
        cards.set(id, entry);
      }
      entry.state = "running";
      return entry.state;
    },
    teardownAll() {
      for (const [id, entry] of cards) {
        disarm(entry);
        if (entry.state !== "stopped") {
          entry.state = "stopped";
          options.onStop?.(id, "teardown");
        }
      }
    },
    state(id) {
      return cards.get(id)?.state ?? "stopped";
    },
    isAlive(id) {
      return cards.get(id)?.state === "running";
    },
    dispose() {
      for (const entry of cards.values()) disarm(entry);
      cards.clear();
    },
  };
}
