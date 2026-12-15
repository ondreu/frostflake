// Key rotation scheduling for the web sync. Pure functions with no wasm
// import, so the node tests run them. They follow the native service
// (`request_due_rotation` and `run_rotations` in pkm-sync-native): one
// rotation in flight, a saved checkpoint resumes first, a fresh rotation
// starts only when the server reports `rotation_due` and the spacing and
// daily policy allows it, and failures retry with backoff.

export type RotationPlanInput = {
  /** The settings hold a wrapping key; only durable browser devices have one. */
  wrapping: boolean;
  /** A rotation is running now. */
  inFlight: boolean;
  /** The last round reported `rotation_due`. */
  due: boolean;
  /** The last round reported `rotation_pending`, or an attempt is still owed. */
  pending: boolean;
  /** The earliest time of the next attempt after a failure (device clock, ms), or null. */
  retryAt: number | null;
  /** The device clock, ms. */
  now: number;
};

/** What to run: `fresh` starts a new epoch; otherwise the saved checkpoint resumes. */
export type RotationStep = { fresh: boolean };

/**
 * The rotation to run now, or null. `startFresh` is asked only when a fresh
 * rotation would otherwise run, and records the start when it answers true
 * (the spacing and daily policy).
 */
export function planRotation(input: RotationPlanInput, startFresh: () => boolean): RotationStep | null {
  if (!input.wrapping || input.inFlight) return null;
  if (input.retryAt !== null && input.now < input.retryAt) return null;
  if (input.pending) return { fresh: false };
  if (input.due && startFresh()) return { fresh: true };
  return null;
}

/** The wait before the next attempt: the backoff, or the server's Retry-After when that is longer. */
export function retryDelayMs(backoffMs: number, retryAfterSeconds: number | null): number {
  return Math.max(backoffMs, retryAfterSeconds === null ? 0 : Math.max(0, retryAfterSeconds) * 1000);
}

/** The backoff after this one, doubled up to the maximum. */
export function nextBackoffMs(backoffMs: number, maxBackoffMs: number): number {
  return Math.min(backoffMs * 2, maxBackoffMs);
}

/** The `Retry-After` header as whole seconds, or null when it is absent or not a number of seconds. */
export function parseRetryAfter(value: string | null): number | null {
  if (value === null) return null;
  const text = value.trim();
  return /^\d+$/.test(text) ? Number(text) : null;
}
