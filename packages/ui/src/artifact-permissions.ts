/** Device-local, per-vault and per-artifact grants for sandboxed artifacts. */
import { VAULT_CHANGE, VAULT_READ, type VaultAccess } from "./artifact-vault-names.ts";

export type ArtifactQuery =
  | "tasks" | "search" | "recent-notes" | "frequent-notes" | "pinned-notes" | "selected-note"
  | "daily-note" | "daily-notes" | "due-days" | "done-days" | "note-links" | "checkboxes" | "note-preview" | "resurface-note" | "frontmatter" | "base" | "daily-properties" | "csv-rows";
export type ArtifactAction =
  | "append-daily" | "append-note" | "toggle-task" | "create-from-template" | "open-note" | "open-daily"
  | "create-daily" | "capture-inbox" | "open-tasks" | "set-daily-property" | "upsert-csv-row";
export type VaultCapability = "vault:query:daily-properties" | "vault:action:set-daily-property"
  | "vault:query:csv-rows" | "vault:action:upsert-csv-row";
export type ArtifactCapability = "run" | `network:${string}` | `vault:query:${ArtifactQuery}` | `vault:action:${ArtifactAction}`
  /** One note each: `append-note` alone allows nothing. */
  | `vault:action:append-note:${string}`
  | VaultCapability
  /** The whole vault, with the AI's own tools: always bound to the code it was allowed for. */
  | VaultAccess;

export type ArtifactPermissionGrant = {
  artifactId: string;
  capability: ArtifactCapability;
  /** SHA-256 of canonical executable content (the host excludes the data section). */
  contentHash: string;
  /** For vault capabilities: SHA-256 of the declared scopes. Never optional on a new vault grant. */
  scopeDigest?: string;
  /** Plain-language scope shown in Settings; host-computed from the manifest. */
  scopeLabel?: string;
  /** With "run": what the code asked for when the user let it run (see artifact-asks.ts). A later version that asks for more waits. */
  asks?: string[];
  grantedAt: number;
};

type PermissionData = { version: 1; askAgainOnChange: boolean; grants: ArtifactPermissionGrant[] };
const PREFIX = "frostflake-artifact-permissions:v1:";
const EMPTY: PermissionData = { version: 1, askAgainOnChange: false, grants: [] };
const MAX_ASKS = 200;
/** Before the path of the one note it is for. */
export const APPEND_NOTE = "vault:action:append-note:";
const listeners = new Set<() => void>();

function storageKey(vaultKey: string): string { return PREFIX + encodeURIComponent(vaultKey); }
function read(vaultKey: string): PermissionData {
  if (!vaultKey || typeof localStorage === "undefined") return EMPTY;
  try {
    const raw = localStorage.getItem(storageKey(vaultKey));
    if (!raw) return EMPTY;
    const value = JSON.parse(raw) as Partial<PermissionData>;
    if (value.version !== 1 || typeof value.askAgainOnChange !== "boolean" || !Array.isArray(value.grants)) return EMPTY;
    const grants = value.grants.filter((grant): grant is ArtifactPermissionGrant =>
      !!grant && typeof grant.artifactId === "string" && typeof grant.capability === "string" &&
      validCapability(grant.capability) && typeof grant.contentHash === "string" && validContentHash(grant.contentHash) &&
      (grant.scopeDigest === undefined || validContentHash(grant.scopeDigest)) &&
      (grant.scopeLabel === undefined || typeof grant.scopeLabel === "string" && grant.scopeLabel.length <= 400) &&
      (grant.asks === undefined || Array.isArray(grant.asks) && grant.asks.length <= MAX_ASKS && grant.asks.every((ask) => typeof ask === "string")) &&
      typeof grant.grantedAt === "number");
    return { version: 1, askAgainOnChange: value.askAgainOnChange, grants };
  } catch { return EMPTY; }
}
function write(vaultKey: string, value: PermissionData): boolean {
  if (!vaultKey || typeof localStorage === "undefined") return false;
  try { localStorage.setItem(storageKey(vaultKey), JSON.stringify(value)); emit(); return true; }
  catch { return false; }
}
function emit() { for (const listener of [...listeners]) listener(); }
function validCapability(capability: string): capability is ArtifactCapability {
  if (capability === "run" || capability === VAULT_READ || capability === VAULT_CHANGE) return true;
  if (capability.startsWith("network:")) {
    const host = capability.slice("network:".length);
    // Permission names are normalized hostnames, never URL patterns or wildcards.
    if (!host || host !== host.toLowerCase() || /[\s/*?#@]/.test(host) || host.length > 260) return false;
    try {
      const parsed = new URL(`https://${host}`);
      return !parsed.username && !parsed.password && parsed.host === host && parsed.pathname === "/" && !parsed.search && !parsed.hash;
    } catch { return false; }
  }
  if (capability.startsWith(APPEND_NOTE)) {
    const path = capability.slice(APPEND_NOTE.length);
    return path.length <= 1_000 && /\.md$/i.test(path) && !/[\p{Cc}\\]/u.test(path) && path.split("/").every((part) => part !== "" && !part.startsWith("."));
  }
  return /^vault:query:(tasks|search|recent-notes|frequent-notes|pinned-notes|selected-note|daily-note|daily-notes|due-days|done-days|note-links|checkboxes|note-preview|resurface-note|frontmatter|base|daily-properties|csv-rows)$/.test(capability) ||
    /^vault:action:(append-daily|toggle-task|create-from-template|open-note|open-daily|create-daily|capture-inbox|open-tasks|set-daily-property|upsert-csv-row)$/.test(capability);
}
function validContentHash(contentHash: string): boolean { return /^[0-9a-f]{64}$/i.test(contentHash); }

/** Read the grants for an artifact instance. Storage errors yield no grants. */
export function getArtifactPermissions(vaultKey: string, artifactId: string): ArtifactPermissionGrant[] {
  return read(vaultKey).grants.filter((grant) => grant.artifactId === artifactId).map((grant) => ({ ...grant }));
}
export function listArtifactPermissions(vaultKey: string): ArtifactPermissionGrant[] {
  return read(vaultKey).grants.map((grant) => ({ ...grant }));
}
export function isArtifactAskAgainOnChange(vaultKey: string): boolean { return read(vaultKey).askAgainOnChange; }
export function setArtifactAskAgainOnChange(vaultKey: string, enabled: boolean): boolean {
  const data = read(vaultKey);
  return write(vaultKey, { ...data, askAgainOnChange: enabled });
}

/** A missing hash is never sufficient when content-change checks are enabled. */
export function hasArtifactPermission(vaultKey: string, artifactId: string, capability: ArtifactCapability, contentHash?: string): boolean {
  if (!validCapability(capability)) return false;
  if (contentHash !== undefined && !validContentHash(contentHash)) return false;
  const data = read(vaultKey);
  const grant = data.grants.find((item) => item.artifactId === artifactId && item.capability === capability);
  if (capability === VAULT_READ || capability === VAULT_CHANGE) {
    // Changed code never keeps the vault, whatever the setting says. Who may change it may read it.
    return data.grants.some((item) => item.artifactId === artifactId && (item.capability === capability || item.capability === VAULT_CHANGE)
      && !!contentHash && item.contentHash === contentHash);
  }
  return !!grant && (!data.askAgainOnChange || (!!contentHash && !!grant.contentHash && grant.contentHash === contentHash));
}

/** Store only normalized named capabilities; callers must supply the host-computed trust hash. */
export function grantArtifactPermission(vaultKey: string, artifactId: string, capability: ArtifactCapability, contentHash: string, scopeDigest?: string, scopeLabel?: string, asks?: readonly string[]): boolean {
  if (!artifactId || !validCapability(capability) || !validContentHash(contentHash)) return false;
  if (scopeDigest !== undefined && !validContentHash(scopeDigest)) return false;
  if (scopeLabel !== undefined && (scopeLabel.length > 400 || /[\r\n]/.test(scopeLabel))) return false;
  const data = read(vaultKey);
  const grants = data.grants.filter((item) => !(item.artifactId === artifactId && item.capability === capability));
  grants.push({ artifactId, capability, contentHash, ...(scopeDigest === undefined ? {} : { scopeDigest }),
    ...(scopeLabel === undefined ? {} : { scopeLabel }), ...(asks === undefined ? {} : { asks: asks.slice(0, MAX_ASKS) }), grantedAt: Date.now() });
  return write(vaultKey, { ...data, grants });
}

/** What this artifact was allowed so far: what it asked for when it was let run, and each thing granted since. Null: it was never let run. */
export function allowedAsks(vaultKey: string, artifactId: string): { asks: string[]; contentHash: string; known: boolean } | null {
  const grants = getArtifactPermissions(vaultKey, artifactId), run = grants.find((grant) => grant.capability === "run");
  if (!run) return null;
  const granted = grants.flatMap(({ capability }) => capability === "run" ? [] : [capability.startsWith(APPEND_NOTE) ? "action.append-note" : capability.replace(/^vault:(query|action):/, "$1.")]);
  return { asks: [...(run.asks ?? []), ...granted], contentHash: run.contentHash, known: run.asks !== undefined };
}

/** Vault capabilities are always bound to both the code hash and the declared scope. */
export function hasVaultArtifactPermission(vaultKey: string, artifactId: string, capability: string, contentHash: string, scopeDigest: string): boolean {
  if (!isVaultCapability(capability) || !validContentHash(contentHash) || !validContentHash(scopeDigest)) return false;
  const grant = read(vaultKey).grants.find((item) => item.artifactId === artifactId && item.capability === capability);
  return !!grant && grant.contentHash === contentHash && grant.scopeDigest === scopeDigest;
}
function isVaultCapability(capability: string): capability is VaultCapability {
  return capability === "vault:query:daily-properties" || capability === "vault:action:set-daily-property"
    || capability === "vault:query:csv-rows" || capability === "vault:action:upsert-csv-row";
}
export function revokeArtifactPermission(vaultKey: string, artifactId: string, capability: ArtifactCapability): boolean {
  const data = read(vaultKey);
  const grants = data.grants.filter((item) => !(item.artifactId === artifactId && item.capability === capability));
  return grants.length === data.grants.length || write(vaultKey, { ...data, grants });
}
export function revokeAllArtifactPermissions(vaultKey: string, artifactId: string): boolean {
  const data = read(vaultKey);
  const grants = data.grants.filter((item) => item.artifactId !== artifactId);
  return grants.length === data.grants.length || write(vaultKey, { ...data, grants });
}

/** Subscribe runners to revocation/settings changes and re-check before every privileged call. */
export function subscribeArtifactPermissions(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window !== "undefined") window.addEventListener("storage", listener);
  return () => { listeners.delete(listener); if (typeof window !== "undefined") window.removeEventListener("storage", listener); };
}
