// The non-secret part of server sync settings lives in localStorage; the
// bearer token and content key live only in the wrapped IndexedDB store.
// There is deliberately no plaintext fallback: a missing or cleared wrapped
// value means the user must claim or join again.

import { clearServerSecrets, sealSecret, useSecret } from "./server-keys.ts";

export type StoredSyncConfig = {
  server: string;
  vault_id: string;
  device: string;
  token: string;
  key: string;
  /** Present after server setup; older manual settings may omit it. */
  wrapping?: string;
  /** The device Ed25519 signing secret (docs 4.9), after setup/pairing. */
  signing?: string;
  /** This device's server device id, after setup/pairing. */
  device_id?: string;
  /** The pinned key-chain trust JSON, after setup/pairing. */
  trust?: string;
  /** Older epochs' keys, sealed for this browser when it restored the vault. */
  wraps?: string;
};

type PublicConfig = Pick<StoredSyncConfig, "server" | "vault_id" | "device">;

function publicKey(key: string): string {
  return `rust-pkm-sync-config:${key}`;
}

/** Saves the public fields and wraps both secrets; call only after validation. */
export async function saveSyncConfig(key: string, settings: StoredSyncConfig): Promise<void> {
  const publicPart: PublicConfig = {
    server: settings.server.trim(),
    vault_id: settings.vault_id.trim(),
    device: settings.device.trim(),
  };
  await sealSecret(key, "token", new TextEncoder().encode(settings.token.trim()));
  await sealSecret(key, "key", new TextEncoder().encode(settings.key.trim()));
  if (settings.wrapping) {
    await sealSecret(key, "wrapping", new TextEncoder().encode(settings.wrapping.trim()));
  }
  if (settings.signing) {
    await sealSecret(key, "signing", new TextEncoder().encode(settings.signing.trim()));
  }
  if (settings.device_id) {
    await sealSecret(key, "deviceId", new TextEncoder().encode(settings.device_id.trim()));
  }
  if (settings.trust) {
    await sealSecret(key, "trust", new TextEncoder().encode(settings.trust.trim()));
  }
  if (settings.wraps) {
    await sealSecret(key, "wraps", new TextEncoder().encode(settings.wraps));
  }
  localStorage.setItem(publicKey(key), JSON.stringify(publicPart));
}

/** Loads a saved config, unwrapping both secrets only in memory. */
export async function loadSyncConfig(key: string): Promise<StoredSyncConfig | null> {
  let publicPart: PublicConfig;
  try {
    const raw = localStorage.getItem(publicKey(key));
    if (!raw) return null;
    publicPart = JSON.parse(raw) as PublicConfig;
  } catch {
    return null;
  }
  const token = await useSecret(key, "token", (value) => new TextDecoder().decode(value));
  const contentKey = await useSecret(key, "key", (value) => new TextDecoder().decode(value));
  if (token === null || contentKey === null) return null;
  const wrapping = await useSecret(key, "wrapping", (value) => new TextDecoder().decode(value));
  const signing = await useSecret(key, "signing", (value) => new TextDecoder().decode(value));
  const deviceId = await useSecret(key, "deviceId", (value) => new TextDecoder().decode(value));
  const trust = await useSecret(key, "trust", (value) => new TextDecoder().decode(value));
  const wraps = await useSecret(key, "wraps", (value) => new TextDecoder().decode(value));
  return {
    ...publicPart, token, key: contentKey,
    ...(wrapping === null ? {} : { wrapping }),
    ...(signing === null ? {} : { signing }),
    ...(deviceId === null ? {} : { device_id: deviceId }),
    ...(trust === null ? {} : { trust }),
    ...(wraps === null ? {} : { wraps }),
  };
}

/** Removes the public settings and both wrapped secrets. */
export async function clearSyncConfig(key: string): Promise<void> {
  localStorage.removeItem(publicKey(key));
  await clearServerSecrets(key);
}


/** Saves only the public fields; the setup worker owns the secrets. */
export function saveSyncPublicConfig(
  key: string,
  settings: Pick<StoredSyncConfig, "server" | "vault_id" | "device">,
): void {
  const publicPart: PublicConfig = {
    server: settings.server.trim(),
    vault_id: settings.vault_id.trim(),
    device: settings.device.trim(),
  };
  localStorage.setItem(publicKey(key), JSON.stringify(publicPart));
}

/** Reads the public fields without touching the wrapped secrets. */
export function loadSyncPublicConfig(key: string): PublicConfig | null {
  try {
    const raw = localStorage.getItem(publicKey(key));
    return raw ? JSON.parse(raw) as PublicConfig : null;
  } catch {
    return null;
  }
}
