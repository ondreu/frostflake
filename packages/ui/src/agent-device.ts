// This device's signature on messages to the user's own agents. Everybody who
// syncs the vault can write files into it, so an agent's computer starts it
// only for messages of a device it knows (crates/pkm-agents/src/trust.rs).
// The secret half of the key cannot be read, not even by this app, and never
// leaves the browser's or the app's own storage.
import { DEVICES_FOLDER, signedMessage, signedVouch, parseDevice, type AgentEvent, type DeviceFile } from "./ai-files.ts";
import type { NoteHost } from "./host.ts";
import { t } from "./i18n.ts";

/** `id`: as the agents' cards name it. `key`: the public half. */
export type Device = { id: string; key: string; sign: (bytes: Uint8Array) => Promise<string> };

const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const bytesOf = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (letter) => letter.charCodeAt(0));
const EC = { name: "ECDSA", namedCurve: "P-256" } as const;

export async function deviceId(key: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytesOf(key) as BufferSource));
  return Array.from(hash.slice(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** As it is stored: the public half as text, so that no key in the store can be taken out. */
type Stored = { key: string; secret: CryptoKey };
const storedOf = async (pair: CryptoKeyPair): Promise<Stored> =>
  ({ key: base64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), secret: pair.privateKey });
const deviceFrom = async ({ key, secret }: Stored): Promise<Device> => ({ key, id: await deviceId(key),
  sign: async (bytes) => base64(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, secret, bytes as BufferSource))) });
/** A device of these keys. Exported for tests. */
export const deviceOf = async (pair: CryptoKeyPair) => deviceFrom(await storedOf(pair));
export const newDevicePair = () => crypto.subtle.generateKey(EC, false, ["sign", "verify"]) as Promise<CryptoKeyPair>;

async function kept(): Promise<Device | null> {
  // A vault that stays on the server: this browser is to keep nothing (apps/web/src/entry.ts).
  if ("frostflakeStorageGuard" in globalThis) return null;
  let factory: IDBFactory | undefined;
  try { factory = globalThis.indexedDB; } catch { return null; }
  // A page that was not opened over https has no keys at all.
  if (!factory || !globalThis.crypto?.subtle) return null;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory!.open("pkm-agent-device", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const run = <T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest) => new Promise<T>((resolve, reject) => {
      const transaction = db.transaction("keys", mode);
      const request = act(transaction.objectStore("keys"));
      transaction.oncomplete = () => resolve(request.result as T);
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
    const read = () => run<Stored | undefined>("readonly", (store) => store.get("device"));
    if (!await read()) {
      const made = await storedOf(await newDevicePair());
      // Another window may have made one meanwhile: the first one stays.
      await run("readwrite", (store) => store.add(made, "device")).catch(() => {});
    }
    const stored = await read();
    return stored ? await deviceFrom(stored) : null;
  } finally { db.close(); }
}

let mine: Promise<Device | null> | undefined;
/** This device, or null where it can keep no key. */
export const thisDevice = (): Promise<Device | null> => mine ??= kept().catch(() => null);
/** Exported for tests. `undefined`: not looked for yet. */
export const setThisDevice = (device: Device | null | undefined) => { mine = device === undefined ? undefined : Promise.resolve(device); };

/** The ID as people compare it on two screens. */
export const deviceCode = (id: string) => (id.match(/.{4}/g) ?? [id]).join(" ");

/** What this device is called on the others, until the user knows better. */
export function deviceName(agent = globalThis.navigator?.userAgent ?? ""): string {
  const app = (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;
  const kind = /iPhone/.test(agent) ? "iPhone" : /iPad/.test(agent) ? "iPad" : /Android/.test(agent) ? t("device.android", "Android phone")
    : /Windows/.test(agent) ? t("device.windows", "Windows computer") : /Mac OS/.test(agent) ? "Mac" : t("device.linux", "Linux computer");
  return app ? kind : t("device.browser", "{kind}, browser", { kind });
}

/** Signs a message for the installation `to`. A device without a key leaves it as it is: nothing starts then, and the chat says so. */
export async function signMessage(chat: string, event: AgentEvent, to: string): Promise<AgentEvent> {
  const device = await thisDevice();
  if (!device || !to) return event;
  const whole = { ...event, to, key: device.key };
  return { ...whole, sig: await device.sign(signedMessage(chat, whole)) };
}

const pathOf = (id: string) => `${DEVICES_FOLDER}/${id}.json`;
async function change(host: NoteHost, id: string, next: (now: DeviceFile | null) => Promise<DeviceFile | null> | DeviceFile | null) {
  const files = host.aiFiles!;
  const [file] = await files.read([pathOf(id)]);
  const now = file ? parseDevice(file.text) : null;
  const changed = await next(now);
  if (changed) await files.write(pathOf(id), `${JSON.stringify({ v: 1, ...changed, off: changed.off || undefined })}\n`, file?.revision ?? null);
}

/** Asks the user's known devices to let this one start agents, too. */
export async function askToBeKnown(host: NoteHost): Promise<void> {
  const device = await thisDevice();
  if (!device || !host.aiFiles) return;
  await change(host, device.id, (now) => now?.key === device.key ? null : { key: device.key, name: deviceName(), off: false });
}

/** Says for another device that it is the user's own. Only a known device's word counts. */
export async function allowDevice(host: NoteHost, id: string): Promise<void> {
  const device = await thisDevice();
  if (!device) throw new Error(t("agents.noKey", "This device cannot sign, so it cannot allow another one."));
  await change(host, id, async (now) => {
    // The code the user compared is the file's name; the key inside must be the one it stands for.
    if (!now || await deviceId(now.key) !== id) throw new Error(t("device.changed", "This request was changed. Ask from that device again."));
    const at = Math.max(Date.now(), (now.by?.at ?? 0) + 1);
    return { key: now.key, name: now.name, off: false, by: { key: device.key, at, sig: await device.sign(signedVouch(now.key, now.name, at)) } };
  });
}

/** Takes a device back: no agent starts for it any more. */
export async function refuseDevice(host: NoteHost, id: string): Promise<void> {
  await change(host, id, (now) => now && { ...now, off: true });
}
