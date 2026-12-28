import { createArtifactBridge, type ArtifactBridgeContext, type ArtifactBridgeReply } from "./artifact-bridge.ts";
import type { ArtifactCapability } from "./artifact-permissions.ts";
import type { NoteHost } from "./host.ts";
import type { VaultBridgeBinding } from "./artifact-bridge.ts";

/**
 * Per-card bridge guard (Hearth slice 3). Wraps the real artifact bridge and
 * re-checks the card's grants before every request, so revoking a grant in
 * Settings stops a running card's access at once instead of at reload. The
 * guard also enforces a per-card request budget: a card that floods the
 * bridge is refused for the rest of the window while other cards keep
 * working. Reasons are machine-readable so the shell can show a clear state.
 */

export type BridgeGuardReason = "revoked" | "flooded";

export type BridgeGuardCheck =
  | { ok: true }
  | { ok: false; error: string; reason: BridgeGuardReason };

export type BridgeGuard = {
  /** Per-request check the runner calls before dispatching to the bridge. */
  beforeRequest(method: string, gesture: boolean): Promise<BridgeGuardCheck>;
  /** Guarded dispatch: recheck, budget, then the real bridge. */
  dispatch(input: unknown, context: ArtifactBridgeContext): Promise<ArtifactBridgeReply>;
  /** Why the guard last refused (also what the card shows), or null. */
  reason(): BridgeGuardReason | null;
  /** True while the card still holds its run grant. */
  allowed(): boolean;
  clearTokens(): void;
};

export const BRIDGE_FLOOD_LIMIT = 120;
export const BRIDGE_FLOOD_WINDOW_MS = 60_000;

export function createArtifactBridgeGuard(options: {
  host: NoteHost;
  vaultKey: string;
  artifactId: string;
  contentHash: () => string;
  hasPermission: (capability: ArtifactCapability) => boolean;
  approveAction?: (capability: ArtifactCapability, summary: string) => Promise<boolean>;
  vaultApi?: VaultBridgeBinding | (() => VaultBridgeBinding | undefined);
  maxRequests?: number;
  windowMs?: number;
  now?: () => number;
  recentNotes?: () => Promise<{ path: string; title: string }[]>;
  frequentNotes?: readonly string[];
  selectedNotePath?: string;
  openNote?: (path: string) => Promise<void> | void;
  onOpenTasks?: () => Promise<void> | void;
  onVaultChanged?: () => void;
  dailySettings?: () => import("./host.ts").DailySettings;
  onUndoAvailable?: (undo: () => Promise<unknown>, action: import("./artifact-permissions.ts").ArtifactAction) => void;
}): BridgeGuard {
  const maxRequests = options.maxRequests ?? BRIDGE_FLOOD_LIMIT;
  const windowMs = options.windowMs ?? BRIDGE_FLOOD_WINDOW_MS;
  const now = options.now ?? Date.now;
  const bridge = createArtifactBridge({
    host: options.host,
    artifactId: options.artifactId,
    contentHash: options.contentHash(),
    vaultKey: options.vaultKey,
    canWrite: () => true,
    hasPermission: options.hasPermission,
    approveAction: options.approveAction ?? (async () => false),
    vaultApi: options.vaultApi,
    recentNotes: options.recentNotes,
    // Read at each request: both change while the card is open.
    get frequentNotes() { return options.frequentNotes; },
    get selectedNotePath() { return options.selectedNotePath; },
    openNote: options.openNote,
    onOpenTasks: options.onOpenTasks,
    onVaultChanged: options.onVaultChanged,
    dailySettings: options.dailySettings,
    onUndoAvailable: options.onUndoAvailable,
  });

  let stamps: number[] = [], vaultStamps: number[] = [];
  let currentReason: BridgeGuardReason | null = null;

  function allowed(): boolean {
    return options.hasPermission("run");
  }

  async function beforeRequest(method: string, _gesture: boolean): Promise<BridgeGuardCheck> {
    if (!allowed()) {
      currentReason = "revoked";
      return { ok: false, error: "Permission denied: this card's permission was revoked.", reason: "revoked" };
    }
    const at = now();
    // A page that has the vault may read many notes one by one.
    const vault = method.startsWith("vault."), most = vault ? maxRequests * 10 : maxRequests;
    const recent = (vault ? vaultStamps : stamps).filter((stamp) => at - stamp < windowMs);
    if (vault) vaultStamps = recent; else stamps = recent;
    if (recent.length >= most) {
      currentReason = "flooded";
      return { ok: false, error: "Too many bridge requests: this card was paused for flooding the bridge.", reason: "flooded" };
    }
    recent.push(at);
    currentReason = null;
    return { ok: true };
  }

  return {
    beforeRequest,
    allowed,
    reason: () => currentReason,
    clearTokens: () => bridge.clearTokens(),
    async dispatch(input, context) {
      const method = input && typeof input === "object" && "type" in input && "name" in input
        ? `${String((input as { type: unknown }).type)}.${String((input as { name: unknown }).name)}`
        : "bridge";
      const check = await beforeRequest(method, context.trustedGesture);
      if (!check.ok) return { ok: false, error: check.error };
      return bridge.dispatch(input, context);
    },
  };
}
