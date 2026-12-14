// A readable sentence for a host failure, in words a person can act on.
// Self-contained (no host import) so `node --test` runs it directly;
// `host.ts` re-exports it as `errorMessage`.

export type Translate = (
  key: string,
  english: string,
  values?: Record<string, string | number>,
) => string;

/** A plain sentence for a failure nobody shaped into words. */
export const FALLBACK_ERROR = "Something went wrong. Try again.";

type Shaped = {
  kind?: string;
  code?: string;
  message?: string;
  step?: string;
};

/**
 * The codes a person can actually hit become sentences with the next
 * step; a typed conflict never shows its revision id; anything else
 * keeps its own message. Worker failures name no internal step.
 */
export function errorSentence(
  error: unknown,
  workerSentence: string,
): string {
  const result = error as Shaped | null;
  if (result?.kind === "worker_failed" || result?.code === "worker_failed") {
    return workerSentence;
  }
  if (result?.kind === "conflict") {
    return "This note changed somewhere else. Reload the latest version and try again.";
  }
  if (result?.kind === "failed" && typeof result.code === "string") {
    const message = typeof result.message === "string" ? result.message.trim() : "";
    switch (result.code) {
      case "cursor_expired":
      case "invalid_cursor":
        return "The results have changed. Search again.";
      case "storage_full":
        return "The disk is full. Nothing was changed. Free some space and try again.";
      case "too_large":
        return "That file is too large to save here. Nothing was changed.";
      case "sync_failed":
        return "The change was saved but could not be confirmed on disk, so it may not survive a crash. "
          + "Reopen the note to check it.";
      case "damaged_state":
        return "A saved recovery or batch file is damaged, so it was not used. Nothing was changed. "
          + "Restart the app; if it keeps happening, the damaged file needs a repair.";
      case "read_only":
        return "This vault is open read-only, so nothing was changed. "
          + "Allow editing in Settings → Vault to make changes here.";
      case "not_found":
        return message
          ? `${message} Reload the file list and try again.`
          : "That note is not in this vault. Reload the file list and try again.";
      case "exists":
        return message
          ? `${message} Choose a different name.`
          : "A note with this name already exists. Choose a different name.";
      case "equivalent_exists":
        return "A note whose name differs only by capitals or accents already exists. Choose a different name.";
      case "invalid_title":
      case "unsafe_path":
        return "That name cannot be used as a note name. Use letters, numbers and spaces, without / or \\.";
      case "already_pinned":
        return "This note is already pinned.";
      case "not_pinned":
        return "This note is not pinned.";
      default:
        return message || FALLBACK_ERROR;
    }
  }
  if (error instanceof Error) return error.message || FALLBACK_ERROR;
  if (typeof error === "string" && error) return error;
  return FALLBACK_ERROR;
}
