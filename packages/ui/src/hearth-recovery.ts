import type { ArtifactRecord } from "./artifact-types";
import type { HearthCard, HearthLayout } from "./hearth-types";
import { artifactStateSnapshot } from "./hearth-state.ts";

/**
 * Restore-default-layout recovery (Hearth slice 3). Before the layout is
 * replaced, every card that disappears is parked in a device-local,
 * vault-scoped recovery snapshot: its layout entry, its exact source bytes
 * and its state records. The card files in the vault are never touched by a
 * restore, so this copy is the user's way back even if the files are later
 * cleaned up or moved. Grants are never stored here.
 */

const PREFIX = "frostflake-hearth-recovery:v1:";
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const MAX_STATE_BYTES = 256 * 1024;
const MAX_CARDS = 200;
const MAX_SNAPSHOTS = 5;

export type HearthRecoveryCard = {
  card: HearthCard;
  source: string;
  stateSnapshot?: ArtifactRecord[];
};

export type HearthRecovery = {
  id: string;
  savedAt: number;
  scrollable: boolean;
  cards: HearthRecoveryCard[];
};

export type HearthRestorePlan = {
  removed: { id: string; title: string; recoverable: boolean; source?: string; card: HearthCard }[];
  added: { id: string; title: string }[];
  keepsScrollable: boolean;
};

function keyFor(vaultKey: string): string { return PREFIX + encodeURIComponent(vaultKey); }

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function validRecords(value: unknown): value is ArtifactRecord[] {
  if (!Array.isArray(value) || value.length > 1000) return false;
  let total = 0;
  return value.every((record) => {
    if (!isRecord(record) || typeof record.id !== "string") return false;
    if (!((typeof record.ts === "string" && typeof record.d === "string" && "v" in record) || typeof record.del === "string")) return false;
    try {
      const size = new TextEncoder().encode(JSON.stringify(record)).length;
      total += size + 1;
      return size <= 16 * 1024 && total <= MAX_STATE_BYTES;
    } catch { return false; }
  });
}

function validCard(value: unknown): value is HearthRecoveryCard {
  if (!isRecord(value) || !isRecord(value.card) || typeof value.source !== "string") return false;
  const card = value.card as unknown as Record<string, unknown>;
  const grid = isRecord(card.grid) ? card.grid : null;
  const wide = grid && isRecord(grid.wide) ? grid.wide : null;
  return typeof card.id === "string" && !!card.id && typeof card.title === "string"
    && wide !== null && typeof card.phoneOrder === "number"
    && new TextEncoder().encode(value.source).length <= MAX_SOURCE_BYTES
    && (value.stateSnapshot === undefined || validRecords(value.stateSnapshot));
}

function validRecovery(value: unknown): value is HearthRecovery {
  return isRecord(value) && typeof value.id === "string" && !!value.id
    && typeof value.savedAt === "number" && typeof value.scrollable === "boolean"
    && Array.isArray(value.cards) && value.cards.length <= MAX_CARDS
    && value.cards.every(validCard);
}

/** Preview of a restore-default change: what leaves, what arrives, and what stays. */
export function planDefaultRestore(
  previous: HearthLayout, next: HearthLayout, sources: Map<string, string>,
): HearthRestorePlan {
  const nextIds = new Set(next.cards.map((card) => card.id));
  const removed = previous.cards.filter((card) => !nextIds.has(card.id)).map((card) => {
    const source = sources.get(card.id);
    const recoverable = source !== undefined && new TextEncoder().encode(source).length <= MAX_SOURCE_BYTES;
    return { id: card.id, title: card.title, recoverable, ...(recoverable ? { source } : {}), card };
  });
  const previousIds = new Set(previous.cards.map((card) => card.id));
  const added = next.cards.filter((card) => !previousIds.has(card.id)).map((card) => ({ id: card.id, title: card.title }));
  return { removed, added, keepsScrollable: Boolean(next.scrollable) };
}

function readSnapshots(vaultKey: string): HearthRecovery[] {
  if (!vaultKey || typeof localStorage === "undefined") return [];
  try {
    const data: unknown = JSON.parse(localStorage.getItem(keyFor(vaultKey)) ?? "[]");
    return Array.isArray(data) ? data.filter(validRecovery) : [];
  } catch { return []; }
}

/** Store the cards a restore is about to remove. Returns null when nothing can be parked. */
export function saveHearthRecovery(
  vaultKey: string,
  previous: HearthLayout,
  sources: Map<string, string>,
  now: number,
): HearthRecovery | null {
  const cards: HearthRecoveryCard[] = [];
  for (const card of previous.cards) {
    const source = sources.get(card.id);
    if (source === undefined) continue;
    if (new TextEncoder().encode(source).length > MAX_SOURCE_BYTES) return null;
    const stateSnapshot = artifactStateSnapshot(source);
    cards.push({ card, source, ...(stateSnapshot?.length ? { stateSnapshot } : {}) });
  }
  if (!cards.length || cards.length > MAX_CARDS) return null;
  const recovery: HearthRecovery = {
    id: String(now), savedAt: now, scrollable: Boolean(previous.scrollable), cards,
  };
  if (typeof localStorage === "undefined" || !vaultKey) return null;
  try {
    const existing = readSnapshots(vaultKey).filter((entry) => entry.id !== recovery.id);
    localStorage.setItem(keyFor(vaultKey), JSON.stringify([recovery, ...existing].slice(0, MAX_SNAPSHOTS)));
    return recovery;
  } catch { return null; }
}

/** The newest recovery snapshot for this vault, if one was parked. */
export function loadHearthRecovery(vaultKey: string): HearthRecovery | null {
  const snapshots = readSnapshots(vaultKey);
  return snapshots[0] ?? null;
}

export function clearHearthRecovery(vaultKey: string, id?: string): void {
  if (!vaultKey || typeof localStorage === "undefined") return;
  try {
    const next = readSnapshots(vaultKey).filter((entry) => id !== undefined && entry.id !== id);
    if (id === undefined || next.length) localStorage.setItem(keyFor(vaultKey), JSON.stringify(next));
    else localStorage.removeItem(keyFor(vaultKey));
  } catch { /* The in-memory eligibility has already been consumed. */ }
}
