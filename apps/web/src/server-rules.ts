// Web server mode's rules that need no browser: the design section 5 copy,
// the typed session states, the memory budget, and what a sync error means.
// server-session.ts applies them; tests import them directly.

/** Design section 5 copy, as plain strings for the redesign to place. */
export const COPY = {
  loginTitle: "Open a vault for one session",
  loginBody: "This computer will not keep a copy. The vault stays in this tab and is erased when you close it, " +
    "end the session, or after 8 hours. You need your phone to approve access. This mode protects a shared " +
    "browser profile, not a compromised computer, browser extension, or screenshot.",
  loginAction: "Start a session",
  enterCode: "Enter the 6-digit code shown on your phone.",
  waiting: (phone: string) => `Waiting for approval on ${phone}…`,
  loginHelp: "Use a private window if this computer is shared. Do not save the code in a password manager.",
  wrongCode: "That code is wrong or has expired. Ask your phone for a new one.",
  privateProblem: "This browser cannot open a private session. Close other tabs of this app and try again.",
  tooLarge: "This vault is too large for no-trace mode on this browser. Open it in the installed app on your own " +
    "computer, or use a machine with more memory.",
  warning15: "Your session ends in 15 minutes. Send your changes before then. After that, this tab locks and " +
    "you'll need your phone to open it again.",
  warning5: "Your session ends in 5 minutes. Any changes that are not sent will stay in this tab only until it closes.",
  expired: "Session ended. Nothing was left on this computer. Start again from your phone.",
  expiredPending: "Session ended — some changes were not sent. Copy them before closing this tab, or reconnect " +
    "from your phone. They are not saved on the server.",
  logoutTitle: "End this session?",
  logoutBody: "This tab will erase the vault and its key. Anything not sent to the server will be lost. You'll " +
    "need your phone to open it again.",
  logoutPending: "End this session and lose the changes? These changes have not reached the server. You can copy them first.",
  loggedOut: "Session ended. This tab no longer has your vault. You can close it.",
  disconnected: "Not connected. Your changes are still in this tab, but they are not saved to the server. Keep " +
    "this tab open and reconnect.",
  removed: "This session was ended from another device. The vault was erased from this tab. Start again from " +
    "your phone if you still need access.",
  extendAction: "Extend session",
  extendBody: "Approve a new session on your phone. Changes not yet sent stay in this tab and are sent once it is approved.",
  saving: "Saving…",
  saved: "Saved",
  notSaved: "Not saved",
} as const;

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

