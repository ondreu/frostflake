/** Stable key and English default for a worker that panicked behind a Tauri command. */
export const WORKER_FAILED_KEY = "error.workerFailed";
export const WORKER_FAILED_ENGLISH =
  "The app could not finish that step. A log was written.";

type Translate = (
  key: string,
  english: string,
  values?: Record<string, string | number>,
) => string;

/** The generic sentence shown for every `worker_failed` code. The internal step name is not shown: it is vocabulary the user never chose. */
export function workerFailedMessage(t: Translate, _step?: string): string {
  return t(WORKER_FAILED_KEY, WORKER_FAILED_ENGLISH);
}
