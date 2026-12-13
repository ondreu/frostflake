/** Device-local, per-vault and per-artifact grants for sandboxed artifacts. */

export type ArtifactQuery =
  | "tasks" | "search" | "recent-notes" | "frequent-notes" | "pinned-notes" | "selected-note"
  | "daily-note" | "frontmatter" | "base";
export type ArtifactAction =
  | "append-daily" | "toggle-task" | "create-from-template" | "open-note" | "open-daily"
  | "create-daily" | "capture-inbox" | "open-tasks";
export type ArtifactCapability = "run" | `network:${string}` | `vault:query:${ArtifactQuery}` | `vault:action:${ArtifactAction}`;

export type ArtifactPermissionGrant = {
  artifactId: string;
  capability: ArtifactCapability;
  /** SHA-256 of canonical executable content (the host excludes the data section). */
  contentHash: string;
  grantedAt: number;
};

type PermissionData = { version: 1; askAgainOnChange: boolean; grants: ArtifactPermissionGrant[] };
const PREFIX = "frostflake-artifact-permissions:v1:";
const EMPTY: PermissionData = { version: 1, askAgainOnChange: false, grants: [] };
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
      validCapability(grant.capability) && typeof grant.contentHash === "string" && validContentHash(grant.contentHash) && typeof grant.grantedAt === "number");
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
  if (capability === "run") return true;
  if (capability.startsWith("network:")) {
    const host = capability.slice("network:".length);
    // Permission names are normalized hostnames, never URL patterns or wildcards.
    if (!host || host !== host.toLowerCase() || /[\s/*?#@]/.test(host) || host.length > 260) return false;
    try {
      const parsed = new URL(`https://${host}`);
      return !parsed.username && !parsed.password && parsed.host === host && parsed.pathname === "/" && !parsed.search && !parsed.hash;
    } catch { return false; }
  }
  return /^vault:query:(tasks|search|recent-notes|frequent-notes|pinned-notes|selected-note|daily-note|frontmatter|base)$/.test(capability) ||
    /^vault:action:(append-daily|toggle-task|create-from-template|open-note|open-daily|create-daily|capture-inbox|open-tasks)$/.test(capability);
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
  return !!grant && (!data.askAgainOnChange || (!!contentHash && !!grant.contentHash && grant.contentHash === contentHash));
}

/** Store only normalized named capabilities; callers must supply the host-computed trust hash. */
export function grantArtifactPermission(vaultKey: string, artifactId: string, capability: ArtifactCapability, contentHash: string): boolean {
  if (!artifactId || !validCapability(capability) || !validContentHash(contentHash)) return false;
  const data = read(vaultKey);
  const grants = data.grants.filter((item) => !(item.artifactId === artifactId && item.capability === capability));
  grants.push({ artifactId, capability, contentHash, grantedAt: Date.now() });
  return write(vaultKey, { ...data, grants });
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
