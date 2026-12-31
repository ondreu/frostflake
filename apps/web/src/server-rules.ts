// Web server mode's rules that need no browser: the design section 5 copy,
// the typed session states, the memory budget, and what a sync error means.
// server-session.ts applies them; tests import them directly.

import { t } from "../../../packages/ui/src/i18n.ts";

/** The words of a session through the user's own server, for `server-pages.tsx`. They are read when shown, so they follow the language. */
export const COPY = {
  get title() { return t("server.title", "Private session"); },
  get lead() { return t("private.lead", "Work with your notes on a computer that is not yours: they stay in this tab, and are gone when you close it."); },
  get stepAllow() { return t("server.step.allow", "On a device that already syncs with your server, allow a new web session. It shows a link and a 6-digit code."); },
  get stepEnter() { return t("server.step.enter", "Enter both here."); },
  get start() { return t("server.start", "Start a session"); },
  get honest() { return t("server.honest", "A session lasts up to 8 hours and keeps nothing in this browser. It cannot help against a computer that is spied on, or against someone who looks at the screen."); },
  get waiting() { return t("server.waiting", "Waiting for your other device…"); },
  get waitingHint() { return t("server.waitingHint", "If it asks, allow this browser there."); },
  get wrongCode() { return t("server.wrongCode", "This code is wrong or has expired. Ask your other device for a new link and code."); },
  get badLink() { return t("server.badLink", "This link is not complete. Copy all of it from your other device."); },
  get unreachable() { return t("server.unreachable", "Your server cannot be reached. Check the link and this computer's connection, then try again."); },
  get declined() { return t("server.declined", "Your other device did not let this browser in."); },
  get busy() { return t("server.busy", "Too many tries, or another device is being added right now. Wait a moment, then ask for a new link and code."); },
  get failed() { return t("server.failed", "The session could not be opened. Ask your other device for a new link and code."); },
  get otherVault() { return t("server.otherVault", "This link opens another notebook. Ask for a link to the one that is open here."); },
  get privateProblem() { return t("server.otherTab", "This browser cannot open a private session. Close other tabs of this app and try again."); },
  get tooLargeTitle() { return t("server.tooLargeTitle", "This notebook is too large to open here"); },
  get tooLarge() { return t("server.tooLarge", "This browser does not have enough memory for it. Open it in the app on your own computer, or use a computer with more memory."); },
  get warning15() { return t("server.last15", "This session ends in less than 15 minutes. You can stay longer if one of your devices allows it."); },
  get warning5() { return t("server.last5", "This session ends in a few minutes. Changes that are not saved by then stay only in this tab, until you close it."); },
  get over() { return t("private.over", "The session has ended"); },
  get expired() { return t("private.over.expired", "Its time is up."); },
  get removed() { return t("server.over.removed", "It was ended on one of your devices."); },
  get clean() { return t("private.over.clean", "Nothing of your notes is in this browser. You can close this tab."); },
  get unsent() { return t("server.over.unsent", "Some changes did not reach your server. They are only in this tab, and go when you close it."); },
  get unsentReconnect() { return t("server.over.reconnect", "Start the session again to send them, or copy them first."); },
  get endAsk() { return t("private.endAsk", "End this session?"); },
  get endHint() { return t("server.endHint", "Everything you changed is on your server. Your notes are removed from this tab, and your server lets this browser in no more."); },
  get disconnected() { return t("server.disconnected", "Your server cannot be reached. What you change stays in this tab until it is back, so keep the tab open."); },
  get extend() { return t("server.extend", "Stay longer"); },
  get extendBody() { return t("server.extendBody", "Allow a new web session on your other device, then enter its link and code here. Your notes stay open, and what is not saved yet is sent afterwards."); },
  get readOnly() { return t("private.readOnly", "Read only"); },
  get saving() { return t("private.saving", "Saving…"); },
  get saved() { return t("server.saved", "Saved on your server"); },
  get notSaved() { return t("private.unsent", "Not saved"); },
};

/** What went wrong with a link and a code, in words of the person; the worker's own words are for its log. */
export function startProblem(message: string): string {
  if (message.startsWith("wrong_code") || /No device is waiting to pair/.test(message)) return COPY.wrongCode;
  if (/address or join link/.test(message)) return COPY.badLink;
  if (/could not be reached|Failed to fetch|NetworkError|Load failed/i.test(message)) return COPY.unreachable;
  if (/declined/.test(message)) return COPY.declined;
  if (/Too many pairing|already has a pairing/.test(message)) return COPY.busy;
  if (/different vault/.test(message)) return COPY.otherVault;
  return COPY.failed;
}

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
  | { kind: "bootstrapping"; received: number; expected: number; error?: string | null }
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

