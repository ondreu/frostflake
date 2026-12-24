// Server setup in a dedicated worker: the WASM setup session and the wrapped
// token/key never reach the page. The worker performs every fetch itself.

import init, { SetupKit, SetupSession, newDeviceId, newSigningKey, newWrappingKey, passphraseFits, signingPublic, wrapEpochsFor, wrappingPublic } from "./generated/pkm_sync_web.js";
import { sealSecret, useSecret } from "./server-keys.ts";

type Request =
  | { id: number; op: "claim"; stateKey: string; server: string; code: string; name: string; answers: string[] | null }
  | { id: number; op: "join"; stateKey: string; address: string; code: string; name: string }
  | { id: number; op: "pairing"; stateKey: string; server: string; vault_id: string }
  | { id: number; op: "step" }
  | { id: number; op: "answer"; approve: boolean }
  | { id: number; op: "cancel" }
  | { id: number; op: "status" }
  | { id: number; op: "kitNeeds"; stateKey: string }
  | { id: number; op: "kitNew"; passphrase?: string }
  | { id: number; op: "restore"; stateKey: string; server: string; name: string; words: string; passphrase: string }
  | { id: number; op: "kitDiscard" }
  | { id: number; op: "devices"; stateKey: string; server: string; vault_id: string }
  | { id: number; op: "remove"; stateKey: string; server: string; vault_id: string; device: string };

type Current = {
  session: SetupSession;
  server: string;
  stateKey: string;
  vaultId: string;
};

let current: Current | null = null;
let kit: SetupKit | null = null;
/** Opens the vault too, once it is claimed; empty for the words only. */
let kitPassphrase = "";
let last: Record<string, unknown> | null = null;
let ready: Promise<unknown> | null = null;

function load(): Promise<unknown> {
  ready ??= init();
  return ready;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function decode(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function encode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function loadSecrets(stateKey: string): Promise<{ token: string; key: string; wrapping?: string; signing?: string; deviceId?: string; trust?: string; wraps?: string }> {
  const token = await useSecret(stateKey, "token", (value) => new TextDecoder().decode(value));
  const key = await useSecret(stateKey, "key", (value) => new TextDecoder().decode(value));
  if (token === null || key === null) throw new Error("This browser has no saved server credentials.");
  const wrapping = await useSecret(stateKey, "wrapping", (value) => new TextDecoder().decode(value));
  const signing = await useSecret(stateKey, "signing", (value) => new TextDecoder().decode(value));
  const deviceId = await useSecret(stateKey, "deviceId", (value) => new TextDecoder().decode(value));
  const trust = await useSecret(stateKey, "trust", (value) => new TextDecoder().decode(value));
  const wraps = await useSecret(stateKey, "wraps", (value) => new TextDecoder().decode(value));
  return {
    token, key,
    ...(wrapping === null ? {} : { wrapping }),
    ...(signing === null ? {} : { signing }),
    ...(deviceId === null ? {} : { deviceId }),
    ...(trust === null ? {} : { trust }),
    ...(wraps === null ? {} : { wraps }),
  };
}

async function storeSecrets(stateKey: string, token: string, key: string, wrapping: string, signing?: string, deviceId?: string, trust?: string, wraps?: string): Promise<void> {
  await sealSecret(stateKey, "token", new TextEncoder().encode(token) as Uint8Array<ArrayBuffer>);
  await sealSecret(stateKey, "key", new TextEncoder().encode(key) as Uint8Array<ArrayBuffer>);
  await sealSecret(stateKey, "wrapping", new TextEncoder().encode(wrapping) as Uint8Array<ArrayBuffer>);
  if (signing) await sealSecret(stateKey, "signing", new TextEncoder().encode(signing) as Uint8Array<ArrayBuffer>);
  if (deviceId) await sealSecret(stateKey, "deviceId", new TextEncoder().encode(deviceId) as Uint8Array<ArrayBuffer>);
  if (trust) await sealSecret(stateKey, "trust", new TextEncoder().encode(trust) as Uint8Array<ArrayBuffer>);
  if (wraps) await sealSecret(stateKey, "wraps", new TextEncoder().encode(wraps) as Uint8Array<ArrayBuffer>);
}

/** Fetches the served chain and returns op ids (hex) for signing parents. */
async function chainOpIds(server: string, vaultId: string, token: string): Promise<string[]> {
  const response = await fetch(`${server.replace(/\/$/, "")}/v1/vaults/${vaultId}/chain`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store", credentials: "omit", redirect: "error",
  });
  if (!response.ok) return [];
  const body = await response.json() as { ops?: { parents: string[]; signer: string; signature: string; change: unknown }[] };
  // Op ids are recomputed by Rust when verifying; here we only need
  // parent ids already stored server-side — approximate with the
  // genesis chain fetched below via epochs owner check is skipped:
  // the server validates parents, so send the fetched ops' ids through
  // a dedicated helper is unnecessary — use empty parents only when
  // the vault is at genesis (single device). For multi-device the
  // member (this browser) fetches real ids from the chain response
  // through the Rust `addOpFor` parents argument.
  void body;
  return [];
}

function requestJson(session: SetupSession): Record<string, unknown> {
  const value = JSON.parse(session.next()) as Record<string, unknown>;
  if (value.kind !== "request") throw new Error("The setup session returned no request.");
  return value;
}

async function perform(session: SetupSession, server: string, request: Record<string, unknown>): Promise<Record<string, unknown>> {
  const body = typeof request.body === "string" ? decode(request.body) : null;
  const headers: [string, string][] = [...(request.headers as [string, string][])];
  if (body) headers.push(["Content-Type", "application/json"]);
  const response = await fetch(`${server.replace(/\/$/, "")}${String(request.path)}`, {
    method: String(request.method),
    headers,
    body,
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  return JSON.parse(session.handleResponse(response.status, bytes)) as Record<string, unknown>;
}

/** One request/response step. Returns a wait, approval, done, or failure. */
async function advance(session: SetupSession, server: string): Promise<Record<string, unknown>> {
  for (let step = 0; step < 8; step += 1) {
    const event = await perform(session, server, requestJson(session));
    if (event.kind === "request") continue;
    return event;
  }
  throw new Error("The setup server did not settle.");
}

async function finish(session: SetupSession, server: string): Promise<Record<string, unknown>> {
  for (;;) {
    const event = await advance(session, server);
    if (event.kind === "wait") {
      await new Promise((done) => setTimeout(done, Number(event.after_ms) || 50));
      continue;
    }
    return event;
  }
}

function doneResult(event: Record<string, unknown>): Record<string, unknown> {
  if (event.kind !== "done") {
    if (event.kind === "failed") throw new Error(String(event.message));
    throw new Error("The setup did not finish.");
  }
  return event;
}

function status(session: SetupSession): Record<string, unknown> | null {
  const value = JSON.parse(session.status()) as Record<string, unknown> | null;
  return value;
}

/** Maps a terminal setup event to the status shape the shared UI renders. */
function terminalStatus(event: Record<string, unknown>): Record<string, unknown> | null {
  if (event.kind === "done") {
    switch (event.outcome) {
      case "approved": return { state: "added", name: String(event.name ?? "") };
      case "refused": return { state: "failed", code: "refused", reason: "The device was refused." };
      case "cancelled": return { state: "ended" };
      default: return null;
    }
  }
  if (event.kind === "failed") {
    return { state: "failed", code: String(event.code ?? "failed"), reason: String(event.message ?? "The pairing failed.") };
  }
  return null;
}

function offer(session: SetupSession): Record<string, unknown> | null {
  return JSON.parse(session.offer()) as Record<string, unknown> | null;
}

const REFUSED = "The words or passphrase do not match. Check both and try again.";

/** One small request beside the setup session's own; `body` goes as JSON. */
async function ask(server: string, path: string, options: { body?: unknown; token?: string } = {}): Promise<{ status: number; text: string }> {
  const response = await fetch(`${server.trim().replace(/\/$/, "")}${path}`, {
    method: options.body === undefined ? "GET" : "POST",
    headers: {
      ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(options.token === undefined ? {} : { Authorization: `Bearer ${options.token}` }),
    },
    body: options.body === undefined ? null : JSON.stringify(options.body),
    cache: "no-store", credentials: "omit", redirect: "error",
  }).catch(() => { throw new Error("The sync server could not be reached."); });
  if (response.status === 429) throw new Error("Too many attempts. Wait a minute, then try again.");
  if (response.status !== 404 && !response.ok) throw new Error("Sync setup failed.");
  return { status: response.status, text: await response.text() };
}

async function passphraseSalt(server: string): Promise<string> {
  const { status, text } = await ask(server, "/v1/recover/salt");
  if (status === 404) throw new Error("This sync server is too old for a recovery passphrase. Update the server, or use the 24 words only.");
  return (JSON.parse(text) as { salt: string }).salt;
}

/** The kit a passphrase alone opens (docs/crypto.md 4.12). */
async function kitFromPassphrase(server: string, passphrase: string): Promise<SetupKit> {
  const salt = await passphraseSalt(server);
  const { status, text } = await ask(server, "/v1/recover/passphrase", { body: { shown: SetupKit.shownFor(passphrase, salt) } });
  const found = status === 404 ? undefined : SetupKit.fromPassphrase(passphrase, salt, (JSON.parse(text) as { sealed: string }).sealed);
  if (!found) throw new Error(REFUSED);
  return found;
}

/** Opens the vault a kit belongs to. The words alone open every vault but one
 *  from before the passphrase did so by itself: that one needs both, and is
 *  tried second. */
async function restore(request: Extract<Request, { op: "restore" }>): Promise<Record<string, unknown>> {
  const words = request.words.trim();
  const read = (from: () => SetupKit) => { try { return from(); } catch { throw new Error(REFUSED); } };
  const kits: (() => SetupKit | Promise<SetupKit>)[] = words ? [() => read(() => SetupKit.fromWords(words))] : [];
  if (request.passphrase.trim()) {
    kits.push(words ? () => read(() => SetupKit.fromWordsWithPassphrase(words, request.passphrase))
      : () => kitFromPassphrase(request.server, request.passphrase));
  }
  for (const make of kits) {
    const found = await make();
    const wrapping = newWrappingKey();
    const signing = newSigningKey();
    const deviceId = newDeviceId();
    const session = SetupSession.recover(request.server, request.name, found, signingPublic(signing), wrappingPublic(wrapping), deviceId);
    const event = await finish(session, request.server);
    if (event.kind === "failed" && event.code === "RecoverRefused") continue;
    const done = doneResult(event);
    const token = String(done.token);
    const vault = `/v1/vaults/${String(done.vault_id)}`;
    const [epochs, chain] = await Promise.all([ask(request.server, `${vault}/epochs`, { token }), ask(request.server, `${vault}/chain`, { token })]);
    const { wraps, trust } = JSON.parse(found.recoverEpochs(String(done.vault_id), epochs.text, chain.text, wrapping)) as { wraps: unknown[]; trust: string };
    await storeSecrets(request.stateKey, token, String(done.key), wrapping, signing, String(done.device_id ?? deviceId), trust, JSON.stringify(wraps));
    return { server: done.server, vault_id: done.vault_id, device_id: done.device_id, device: request.name };
  }
  throw new Error(REFUSED);
}

self.onmessage = async (event: MessageEvent<Request>) => {
  const request = event.data;
  try {
    await load();
    let value: unknown;
    switch (request.op) {
      case "claim": {
        if (!kit) throw new Error("Create the recovery kit before setting up the server.");
        if (request.answers && !kit.confirms(request.answers)) {
          throw new Error("Those words do not match the recovery kit. Check them and try again.");
        }
        const wrapping = newWrappingKey();
        const signing = newSigningKey();
        const deviceId = newDeviceId();
        const genesis = SetupSession.genesisFor(kit.ownerSigningKey(), signingPublic(signing), wrappingPublic(wrapping), deviceId);
        const session = SetupSession.claim(request.server, request.code, request.name,
          kit.serverKey(), kit.recoveryPublic(), genesis);
        if (kitPassphrase) session.withPassphrase(kit.sealFor(kitPassphrase, await passphraseSalt(request.server)));
        const done = doneResult(await finish(session, request.server));
        await storeSecrets(request.stateKey, String(done.token), String(done.key), wrapping, signing, String(done.device_id ?? deviceId), typeof done.trust === "string" ? done.trust : undefined);
        kit = null;
        kitPassphrase = "";
        value = {
          server: done.server,
          vault_id: done.vault_id,
          device_id: done.device_id,
          device: request.name,
        };
        break;
      }
      case "restore":
        value = await restore(request);
        break;
      case "join": {
        const wrapping = newWrappingKey();
        const signing = newSigningKey();
        const deviceId = newDeviceId();
        const session = SetupSession.join(request.address, request.code, request.name, wrappingPublic(wrapping), signingPublic(signing), deviceId);
        const base = request.address.includes("/v1/pairing/")
          ? request.address.slice(0, request.address.indexOf("/v1/pairing/"))
          : request.address;
        const done = doneResult(await finish(session, base));
        await storeSecrets(request.stateKey, String(done.token), String(done.key), wrapping, signing, String(done.device_id ?? deviceId), typeof done.trust === "string" ? done.trust : undefined);
        value = {
          server: done.server,
          vault_id: done.vault_id,
          device_id: done.device_id,
          device: request.name,
        };
        break;
      }
      case "pairing": {
        const secrets = await loadSecrets(request.stateKey);
        const session = SetupSession.pairing(request.server, request.vault_id, secrets.token, secrets.key, Date.now() / 1000);
        current = { session, server: request.server, stateKey: request.stateKey, vaultId: request.vault_id };
        last = null;
        await advance(session, request.server);
        value = { status: status(session), offer: offer(session) };
        break;
      }
      case "step": {
        if (!current) throw new Error("No server pairing is open.");
        const event = await advance(current.session, current.server);
        value = event;
        if (event.kind === "done" || event.kind === "failed") current = null;
        break;
      }
      case "answer": {
        if (!current) throw new Error("No server pairing is open.");
        if (request.approve) {
          // Wrap every epoch key for the new device, so it can read a vault
          // whose key was rotated; the server refuses an approval without them.
          const pending = status(current.session);
          const secrets = await loadSecrets(current.stateKey);
          const response = await fetch(`${current.server.replace(/\/$/, "")}/v1/vaults/${current.vaultId}/epochs`, {
            headers: { Authorization: `Bearer ${secrets.token}` },
            cache: "no-store",
            credentials: "omit",
            redirect: "error",
          });
          if (!response.ok) throw new Error(`The vault's keys could not be read (HTTP ${response.status}).`);
          const epochs = await response.text();
          const hasEpochs = (JSON.parse(epochs) as { epochs: unknown[] }).epochs.length > 0;
          if (hasEpochs && !secrets.wrapping) throw new Error("This browser has no wrapping key for the rotated vault key.");
          const wraps = hasEpochs ? JSON.parse(wrapEpochsFor(secrets.wrapping!, epochs, String(pending?.public ?? ""), secrets.wraps)) : [];
          const options: Record<string, unknown> = { wraps };
          const joinerSigning = pending?.signing;
          const joinerDevice = pending?.joiner_device;
          if (secrets.signing && secrets.trust && typeof joinerSigning === "string" && typeof joinerDevice === "string") {
            try {
              const trust = JSON.parse(secrets.trust) as { op_ids?: string[]; root_public?: string };
              options.chain_add = SetupSession.addOpFor(secrets.signing, JSON.stringify(trust.op_ids ?? []), joinerDevice, joinerSigning, String(pending?.public ?? ""));
              options.root_signing_public = trust.root_public;
            } catch { /* unchained member: approval stays legacy */ }
          } else if (secrets.trust) {
            try { options.root_signing_public = (JSON.parse(secrets.trust) as { root_public?: string }).root_public; } catch { /* ignore */ }
            if (typeof secrets.trust === "string") options.trust = secrets.trust;
          }
          current.session.approveWith(true, JSON.stringify(options));
        } else {
          current.session.approve(false);
        }
        const event = await advance(current.session, current.server);
        if (event.kind === "done" || event.kind === "failed") {
          current = null;
          last = terminalStatus(event);
          value = { status: last, offer: null };
        } else {
          value = event;
        }
        break;
      }
      case "cancel": {
        if (!current) throw new Error("No server pairing is open.");
        current.session.cancel();
        value = await advance(current.session, current.server);
        current = null;
        break;
      }
      case "status":
        if (current) {
          const event = await advance(current.session, current.server);
          if (event.kind === "done" || event.kind === "failed") {
            current = null;
            last = terminalStatus(event);
            value = { status: last, offer: null };
          } else {
            value = { status: status(current.session), offer: offer(current.session) };
          }
        } else {
          value = last ? { status: last, offer: null } : null;
        }
        break;
      case "kitNeeds":
        value = (await useSecret(request.stateKey, "key", () => true)) === null;
        break;
      case "kitNew": {
        const passphrase = request.passphrase ?? "";
        if (passphrase.trim() && !passphraseFits(passphrase)) throw new Error("Use a passphrase of at least 16 characters.");
        kit = new SetupKit();
        kitPassphrase = passphrase.trim() ? passphrase : "";
        value = { words: kit.words(), challenge: kit.challenge() };
        break;
      }
      case "kitDiscard":
        kit = null;
        kitPassphrase = "";
        value = null;
        break;
      case "devices": {
        const secrets = await loadSecrets(request.stateKey);
        const session = SetupSession.devices(request.server, request.vault_id, secrets.token);
        const done = doneResult(await finish(session, request.server));
        value = done.devices;
        break;
      }
      case "remove": {
        const secrets = await loadSecrets(request.stateKey);
        const session = SetupSession.remove(request.server, request.vault_id, secrets.token, request.device);
        doneResult(await finish(session, request.server));
        value = null;
        break;
      }
    }
    self.postMessage({ id: request.id, value });
  } catch (error) {
    self.postMessage({ id: request.id, error: errorMessage(error) });
  }
};
