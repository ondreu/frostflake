/** Stable key and English default for a worker that panicked behind a Tauri command. */
export const WORKER_FAILED_KEY = "error.workerFailed";
export const WORKER_FAILED_ENGLISH =
  "The app could not finish that step ({step}). A log was written.";

type Translate = (
  key: string,
  english: string,
  values?: Record<string, string | number>,
) => string;

/** The generic, step-aware sentence shown for every `worker_failed` code. */
export function workerFailedMessage(t: Translate, step?: string): string {
  return t(WORKER_FAILED_KEY, WORKER_FAILED_ENGLISH, { step: step || "unknown" });
}
