// Web server mode in a dedicated worker. It pairs the tab as a web session,
// holds the session's token, vault key, and wrapping key, keeps the vault
// and the sync state in memory (memory-store.ts), and runs the same sync
// engine as every other device. The secrets never leave this worker: the
// page sees notes, typed results, and errors with the token removed.
// Nothing here touches OPFS, IndexedDB, localStorage, or the Cache API.

import init, {
  SetupSession, deleteLazyOnce, estimateVault, materializeOnce, newDeviceId, newSigningKey, newWrappingKey, renameLazyOnce, signingPublic, wrappingPublic,
} from "./generated/pkm_sync_web.js";
import { MemoryStore, MemorySyncState } from "./memory-store.ts";
import { localRunner, syncHost, type SyncRunner } from "./sync.ts";

export type SessionGrant = {
  server: string;
  vault_id: string;
  device_id: string;
  expires_at: number;
  read_only: boolean;
  bootstrap: string | null;
};

export type ServerWorkerRequest =
  | { id: number; op: "pair"; address: string; code: string; name: string }
  | { id: number; op: "extend"; address: string; code: string; name: string }
  | { id: number; op: "estimate" }
  | { id: number; op: "round"; nowMs: number }
  | { id: number; op: "wait"; after: number; seconds: number }
  | { id: number; op: "list" }
  | { id: number; op: "files" }
  | { id: number; op: "read"; path: string }
  | { id: number; op: "readBytes"; path: string }
  | { id: number; op: "put"; path: string; bytes: Uint8Array }
  | { id: number; op: "remove"; path: string }
  | { id: number; op: "writeIf"; path: string; bytes: Uint8Array; expected: string | null }
  | { id: number; op: "renameIf"; from: string; to: string; expected: string }
  | { id: number; op: "removeIf"; path: string; expected: string }
  | { id: number; op: "usage" }
  | { id: number; op: "materialize"; path: string }
  | { id: number; op: "lazyPaths" }
  | { id: number; op: "lazySize"; path: string }
  | { id: number; op: "renameLazy"; from: string; to: string }
  | { id: number; op: "deleteLazy"; path: string }
  | { id: number; op: "logout" }
  | { id: number; op: "wipe" };

export type ServerWorkerMessage =
  | { id: number; value: unknown }
  | { id: number; error: string }
  | { event: "change"; path: string; kind: "write" | "remove" };

type Secrets = { server: string; vault_id: string; device: string; token: string; key: string; wrapping: string; signing?: string; device_id?: string; trust?: string; lazy: true };

let ready: Promise<unknown> | null = null;
let secrets: Secrets | null = null;
let settingsJson: string | null = null;
let vault: MemoryStore | null = null;
let state: MemorySyncState | null = null;
let runner: SyncRunner | null = null;
/** Every token and key this worker has ever held; errors are redacted against all of them. */
const held = new Set<string>();
/** Sync rounds and waits in progress; an extension waits for them to finish. */
const inflight = new Set<Promise<unknown>>();

const DEVICE = "Web session";

function post(message: ServerWorkerMessage) {
  self.postMessage(message);
}

function remember(...values: string[]) {
  for (const value of values) if (value) held.add(value);
}

function redact(message: string): string {
  let text = message;
  for (const value of held) text = text.split(value).join("[redacted]");
  return text;
}

function track<T>(work: Promise<T>): Promise<T> {
  inflight.add(work);
  const done = () => inflight.delete(work);
  work.then(done, done);
  return work;
}

function engine(): [MemoryStore, MemorySyncState] {
  if (!vault || !state) throw new Error("No session is open.");
  return [vault, state];
}

function errorMessage(error: unknown): string {
  return redact(error instanceof Error ? error.message : String(error));
}

function decode(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function perform(session: SetupSession, server: string): Promise<Record<string, unknown>> {
  const request = JSON.parse(session.next()) as Record<string, unknown>;
  if (request.kind !== "request") return request;
  const body = typeof request.body === "string" ? decode(request.body) : null;
  const headers: [string, string][] = [...(request.headers as [string, string][])];
  if (body) headers.push(["Content-Type", "application/json"]);
  const response = await fetch(`${server.replace(/\/$/, "")}${String(request.path)}`, {
    method: String(request.method), headers, body, cache: "no-store", credentials: "omit", redirect: "error",
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  return JSON.parse(session.handleResponse(response.status, bytes)) as Record<string, unknown>;
}

/** Drives a setup session to its end with fetch, as setup-worker.ts does. */
async function finish(session: SetupSession, server: string): Promise<Record<string, unknown>> {
  for (;;) {
    const event = await perform(session, server);
    if (event.kind === "request") continue;
    if (event.kind === "wait") {
      await new Promise((done) => setTimeout(done, Number(event.after_ms) || 50));
      continue;
    }
    return event;
  }
}

function requireVault(): MemoryStore {
  if (!vault) throw new Error("No session is open.");
  return vault;
}

/** Pairs a new web-session device and returns its credentials; installs nothing. */
async function pairing(address: string, code: string, name: string): Promise<{ secrets: Secrets; grant: SessionGrant }> {
  const wrapping = newWrappingKey();
  const signing = newSigningKey();
  remember(wrapping, signing);
  const session = SetupSession.joinSession(address, code, name, wrappingPublic(wrapping), signingPublic(signing));
  const server = address.includes("/v1/pairing/") ? address.slice(0, address.indexOf("/v1/pairing/")) : address;
  let done: Record<string, unknown>;
  try {
    done = await finish(session, server);
  } finally {
    session.free();
  }
  if (done.kind === "failed") {
    const wrong = String(done.code) === "WrongCode" || String(done.code) === "PairingExpired";
    throw new Error(wrong ? `wrong_code ${String(done.code)}` : String(done.message));
  }
  const grant = done.session as { device_id: string; expires_at: number; read_only: boolean; bootstrap: string | null } | null;
  if (done.kind !== "done" || !grant) throw new Error("The pairing did not finish.");
  const rootPublic = typeof done.root_signing_public === "string" ? String(done.root_signing_public) : null;
  const credentials: Secrets = {
    server: String(done.server), vault_id: String(done.vault_id), device: DEVICE,
    token: String(done.token), key: String(done.key), wrapping, signing,
    device_id: grant.device_id,
    ...(typeof done.trust === "string" ? { trust: done.trust } : rootPublic ? { trust: JSON.stringify({ root_public: rootPublic, op_ids: [], members: {} }) } : {}),
    lazy: true,
  };
  remember(credentials.token, credentials.key);
  return {
    secrets: credentials,
    grant: {
      server: credentials.server, vault_id: credentials.vault_id, device_id: grant.device_id,
      expires_at: grant.expires_at, read_only: grant.read_only, bootstrap: grant.bootstrap ?? null,
    },
  };
}

/** Makes these credentials the session's. The vault and the sync state are not touched. */
function install(next: Secrets) {
  const [store, sync] = engine();
  remember(next.token, next.key, next.wrapping, ...(next.signing ? [next.signing] : []));
  secrets = next;
  settingsJson = JSON.stringify(next);
  // A web session never rotates keys: only durable browser devices may (they
  // hold the wrapping key). The host refuses the checkpoint as well, so no
  // rotation state can be written from this session.
  const host = syncHost(store, sync, null);
  runner = localRunner({
    ...host,
    loadRotation: async () => null,
    saveRotation: async () => {
      throw new Error("A web session never rotates.");
    },
  });
}

async function pair(address: string, code: string, name: string): Promise<SessionGrant> {
  if (secrets) throw new Error("A session is already open in this tab.");
  const paired = await pairing(address, code, name);
  vault = new MemoryStore("server-session");
  state = new MemorySyncState();
  vault.onChange((event) => post({ event: "change", ...event }));
  install(paired.secrets);
  return paired.grant;
}

/**
 * Pairs a new device for the open session, keeps the vault and the sync state,
 * and revokes the old device. Unsent edits stay in the sync state and push
 * under the new token as ordinary successors of their base.
 */
async function extend(address: string, code: string, name: string): Promise<{ grant: SessionGrant; revokedOld: boolean }> {
  engine();
  const current = secrets;
  if (!current) throw new Error("No session is open.");
  // The page has stopped its sync; a round already in a long poll finishes on the old token first.
  while (inflight.size > 0) await Promise.allSettled([...inflight]);
  const paired = await pairing(address, code, name);
  if (paired.grant.vault_id !== current.vault_id) {
    await revoke(paired.secrets);
    throw new Error("The approval is for a different vault.");
  }
  if (!secrets) {
    // The tab was wiped while the approval was pending.
    await revoke(paired.secrets);
    throw new Error("The session ended.");
  }
  install(paired.secrets);
  const revokedOld = await revoke(current);
  return { grant: paired.grant, revokedOld };
}

/** Ends one device on the server with its own token. False when the server did not confirm. */
async function revoke(credentials: Secrets): Promise<boolean> {
  try {
    const response = await fetch(`${credentials.server.replace(/\/$/, "")}/v1/vaults/${credentials.vault_id}/devices/self`, {
      method: "DELETE", headers: { Authorization: `Bearer ${credentials.token}` },
      cache: "no-store", credentials: "omit", redirect: "error",
    });
    return response.status === 204 || response.status === 404 || response.status === 401;
  } catch {
    return false;
  }
}

/** Revokes this session on the server. A failure still lets the page wipe. */
async function logout(): Promise<{ revoked: boolean }> {
  if (!secrets) return { revoked: false };
  return { revoked: await revoke(secrets) };
}

function wipe() {
  vault?.wipe();
  state?.wipe();
  vault = null;
  state = null;
  runner = null;
  secrets = null;
  settingsJson = null;
}

async function handle(request: ServerWorkerRequest): Promise<unknown> {
  ready ??= init();
  await ready;
  switch (request.op) {
    case "pair": return pair(request.address, request.code, request.name);
    case "extend": return extend(request.address, request.code, request.name);
    case "estimate": {
      if (!settingsJson || !vault || !state) throw new Error("No session is open.");
      return JSON.parse(await estimateVault(settingsJson, syncHost(vault, state, null)));
    }
    case "round": {
      if (!runner || !settingsJson) throw new Error("No session is open.");
      return track(runner.round(settingsJson, request.nowMs));
    }
    case "wait": {
      if (!runner || !settingsJson) throw new Error("No session is open.");
      return track(runner.wait(settingsJson, request.after, request.seconds));
    }
    case "list": return requireVault().list();
    case "files": return requireVault().files();
    case "read": return requireVault().read(request.path);
    case "readBytes": return requireVault().readBytes(request.path);
    case "put": return requireVault().put(request.path, request.bytes);
    case "remove": return requireVault().remove(request.path);
    case "writeIf": return requireVault().writeIf(request.path, request.bytes, request.expected);
    case "renameIf": return requireVault().renameIf(request.from, request.to, request.expected);
    case "removeIf": return requireVault().removeIf(request.path, request.expected);
    case "usage": return { vault: vault?.bytesTotal() ?? 0, state: state?.bytesTotal() ?? 0 };
    case "materialize": {
      if (!settingsJson || !vault || !state) throw new Error("No session is open.");
      try {
        return JSON.parse(await materializeOnce(settingsJson, syncHost(vault, state, null), request.path));
      } catch (error) {
        console.error("materialize failed", errorMessage(error));
        throw error;
      }
    }
    case "renameLazy": {
      if (!settingsJson || !vault || !state) throw new Error("No session is open.");
      return JSON.parse(await renameLazyOnce(settingsJson, syncHost(vault, state, null), request.from, request.to));
    }
    case "deleteLazy": {
      if (!settingsJson || !vault || !state) throw new Error("No session is open.");
      return JSON.parse(await deleteLazyOnce(settingsJson, syncHost(vault, state, null), request.path));
    }
    case "lazySize": {
      if (!state) return null;
      const bytes = await state.read(null, "state.json");
      if (!bytes) return null;
      const saved = JSON.parse(new TextDecoder().decode(bytes)) as {
        files?: Record<string, { path?: string; deleted?: boolean; materialized?: boolean; size?: number }>;
      };
      const file = Object.values(saved.files ?? {}).find((item) => item.path === request.path);
      return file && !file.deleted && !file.materialized ? file.size ?? null : null;
    }
    case "lazyPaths": {
      if (!state) return [];
      const bytes = await state.read(null, "state.json");
      if (!bytes) return [];
      const saved = JSON.parse(new TextDecoder().decode(bytes)) as {
        files?: Record<string, { path?: string; deleted?: boolean; materialized?: boolean }>;
      };
      return Object.values(saved.files ?? {})
        .filter((file) => file.path && !file.deleted && !file.materialized)
        .map((file) => file.path!);
    }
    case "logout": return logout();
    case "wipe": {
      wipe();
      return null;
    }
  }
}

self.onmessage = async (event: MessageEvent<ServerWorkerRequest>) => {
  const request = event.data;
  try {
    post({ id: request.id, value: await handle(request) });
  } catch (error) {
    post({ id: request.id, error: errorMessage(error) });
  }
};
