// Web server mode's rules that need no browser: the design section 5 copy,
// the typed session states, the memory budget, and what a sync error means.
// server-session.ts applies them; tests import them directly.

import { t } from "../../../packages/ui/src/i18n.ts";

/** Design section 5 copy, routed through the i18n catalogue (packages/ui/src/i18n.ts).
 * Getters so a locale registered after import still applies at render time. */
export const COPY = {
  get loginTitle() { return t("server.copy.loginTitle"); },
  get loginBody() { return t("server.copy.loginBody"); },
  get loginAction() { return t("server.copy.loginAction"); },
  get enterCode() { return t("server.copy.enterCode"); },
  waiting: (phone: string) => t("server.copy.waiting", { phone }),
  get loginHelp() { return t("server.copy.loginHelp"); },
  get wrongCode() { return t("server.copy.wrongCode"); },
  get privateProblem() { return t("server.copy.privateProblem"); },
  get tooLarge() { return t("server.copy.tooLarge"); },
  get warning15() { return t("server.copy.warning15"); },
  get warning5() { return t("server.copy.warning5"); },
  get expired() { return t("server.copy.expired"); },
  get expiredPending() { return t("server.copy.expiredPending"); },
  get logoutTitle() { return t("server.copy.logoutTitle"); },
  get logoutBody() { return t("server.copy.logoutBody"); },
  get logoutPending() { return t("server.copy.logoutPending"); },
  get loggedOut() { return t("server.copy.loggedOut"); },
  get disconnected() { return t("server.copy.disconnected"); },
  get removed() { return t("server.copy.removed"); },
  get extendAction() { return t("server.copy.extendAction"); },
  get extendBody() { return t("server.copy.extendBody"); },
  get saving() { return t("server.copy.saving"); },
  get saved() { return t("server.copy.saved"); },
  get notSaved() { return t("server.copy.notSaved"); },
};

export type VaultEstimate = {
  files: number; notes: number; note_bytes: number; attachments: number; attachment_bytes: number; largest: number;
};

export type SaveState = "saved" | "saving" | "not_saved";

/** Every state the host renders. `pending` lists the paths with unsent edits. */
export type ServerState =
  | { kind: "login"; problem: string | null }
  | { kind: "pairing" }
  | { kind: "estimating" }
  | { kind: "too_large"; estimate: VaultEstimate; peak: number; budget: number }
  | { kind: "bootstrapping"; received: number; expected: number }
  | {
    kind: "ready"; expiresAt: number; secondsLeft: number; warning: 15 | 5 | null; save: SaveState;
    connection: "online" | "disconnected"; readOnly: boolean; searchReady: boolean; lastError: string | null;
  }
  | { kind: "extending"; pending: string[] }
  | { kind: "expired"; pending: string[] }
  | { kind: "removed"; pending: string[] }
  | { kind: "logged_out"; revoked: boolean };

/**
 * Whether a session may be extended from this state. A ready session can be
 * extended; an expired one only while its unsent edits are still held in the
 * worker (`workerAlive`). Removed and ended sessions cannot.
 */
export function canExtend(state: ServerState, workerAlive: boolean): boolean {
  if (state.kind === "ready") return workerAlive;
  return state.kind === "expired" && workerAlive && state.pending.length > 0;
}

export const GIB = 1024 ** 3;
export const DEFAULT_BUDGET = 1.5 * GIB;
export const HARD_CEILING = 2 * GIB;
/** Fixed overhead: the module, the editor, and the workers. */
const BASE_BYTES = 64 * 1024 ** 2;
/** Per note: parsed objects, link structures, and postings. */
const PER_NOTE_BYTES = 16 * 1024;

/** The peak estimate of design section 3, from heads metadata alone. */
export function estimatePeak(estimate: VaultEstimate): number {
  // Plaintext in the vault plus a transient copy in the engine, the index's
  // own copy of note text, and the per-note structures.
  return BASE_BYTES + 2 * (estimate.note_bytes + estimate.attachment_bytes) + estimate.note_bytes +
    estimate.notes * PER_NOTE_BYTES;
}

/**
 * The budget: 1.5 GiB or half the reported device memory, whichever is
 * lower, never above 2 GiB. `lower` (a test hook) can only lower it.
 */
export function memoryBudget(deviceMemoryGiB: number | undefined, lower: number | null = null): number {
  let budget = DEFAULT_BUDGET;
  if (deviceMemoryGiB && deviceMemoryGiB > 0) budget = Math.min(budget, (deviceMemoryGiB * GIB) / 2);
  if (lower !== null && lower > 0) budget = Math.min(budget, lower);
  return Math.min(budget, HARD_CEILING);
}

/** What a sync error means for the session. */
export function classifyError(message: string | null): "expired" | "removed" | "disconnected" | null {
  if (!message) return null;
  if (message.includes("HTTP 401 session_expired")) return "expired";
  if (message.includes("HTTP 404 not_found") || message.includes("HTTP 401")) return "removed";
  return "disconnected";
}

