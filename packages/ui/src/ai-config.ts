// The AI provider this device talks to. Kept on this device only: never in
// the vault, never synced. The key is kept apart from the rest so that the
// settings object can be shown, logged or exported without it: in memory for
// this tab, and, when the user asks to remember it, encrypted in IndexedDB
// under a key the page cannot export. Without IndexedDB or WebCrypto (the
// no-trace server mode blocks storage), it stays in memory only; it is never
// written in plain text.

export type AiProviderKind = "openai" | "anthropic";

/** Read-only offers no write tools; confirm shows each change and writes it only when the user applies it. */
export type AiWriteMode = "read" | "confirm";

export type AiConfig = {
  provider: AiProviderKind;
  /** OpenAI-compatible: the URL that ends before `/chat/completions` (for example a local server's `/v1`). Anthropic: the API origin. */
  baseUrl: string;
  /** Exactly as the provider names it; the app suggests none. */
  model: string;
  writeMode: AiWriteMode;
  /** Send the open note with a message unless the user removes it. */
  attachOpenNote: boolean;
};

export const DEFAULT_AI_CONFIG: AiConfig = {
  provider: "openai", baseUrl: "", model: "", writeMode: "confirm", attachOpenNote: true,
};

/** The usual address of each kind, offered as a starting point. */
export const PROVIDER_URLS: Record<AiProviderKind, string> = {
  openai: "http://localhost:11434/v1",
  anthropic: "https://api.anthropic.com",
};

const CONFIG_KEY = "pkm-ai";
const EVENT = "pkm-ai-config";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

function storage(): Storage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function normalise(value: unknown): AiConfig {
  const saved = value && typeof value === "object" ? value as Partial<AiConfig> : {};
  return {
    provider: saved.provider === "anthropic" ? "anthropic" : "openai",
    baseUrl: typeof saved.baseUrl === "string" ? saved.baseUrl.trim() : "",
    model: typeof saved.model === "string" ? saved.model.trim() : "",
    writeMode: saved.writeMode === "read" ? "read" : "confirm",
    attachOpenNote: saved.attachOpenNote !== false,
  };
}

let cached: { raw: string | null; config: AiConfig } | null = null;

export function readAiConfig(store: Storage | null = storage()): AiConfig {
  let raw: string | null = null;
  try { raw = store?.getItem(CONFIG_KEY) ?? null; } catch { raw = null; }
  if (cached && cached.raw === raw) return cached.config;
  let parsed: unknown = null;
  try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
  cached = { raw, config: normalise(parsed) };
  return cached.config;
}

function changed() {
  try { globalThis.dispatchEvent?.(new Event(EVENT)); } catch { /* no window in tests */ }
}

export function writeAiConfig(next: Partial<AiConfig>, store: Storage | null = storage()) {
  const config = normalise({ ...readAiConfig(store), ...next });
  try { store?.setItem(CONFIG_KEY, JSON.stringify(config)); } catch { /* storage full or blocked */ }
  changed();
}

/** Where a remembered key is kept: encrypted on this device, or nowhere (memory only). */
export type KeyStorage = "encrypted" | "memory";

/** A place that keeps the key between sessions. */
export type KeyVault = {
  load(): Promise<string | null>;
  save(key: string): Promise<void>;
  clear(): Promise<void>;
};

/** A record store for the encrypted key (IndexedDB in the app, a Map in tests). */
export type SecretRecords = {
  get(id: string): Promise<unknown>;
  put(id: string, value: unknown): Promise<void>;
  delete(id: string): Promise<void>;
};

const RECORD = "provider-key";

/**
 * The key encrypted with AES-GCM under a key generated as non-extractable:
 * the record holds that CryptoKey, the IV and the ciphertext, never the key
 * itself. This keeps the key out of plain-text storage, backups and disk
 * images; code running in this page could still decrypt it.
 */
export function encryptedVault(records: SecretRecords, subtle: SubtleCrypto = globalThis.crypto.subtle): KeyVault {
  return {
    async load() {
      const saved = await records.get(RECORD) as { wrap?: CryptoKey; iv?: Uint8Array<ArrayBuffer>; data?: ArrayBuffer } | undefined;
      if (!saved?.wrap || !saved.iv || !saved.data) return null;
      const plain = await subtle.decrypt({ name: "AES-GCM", iv: saved.iv }, saved.wrap, saved.data);
      return new TextDecoder().decode(plain);
    },
    async save(key) {
      const wrap = await subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
      const data = await subtle.encrypt({ name: "AES-GCM", iv }, wrap, new TextEncoder().encode(key));
      await records.put(RECORD, { wrap, iv, data });
    },
    clear: () => records.delete(RECORD),
  };
}

/** IndexedDB records for the vault, or null where the browser does not allow it. */
async function indexedRecords(): Promise<SecretRecords | null> {
  let factory: IDBFactory | undefined;
  try { factory = globalThis.indexedDB; } catch { return null; }
  if (!factory || !globalThis.crypto?.subtle) return null;
  let db: IDBDatabase;
  try {
    db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory!.open("pkm-ai-secrets", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("secrets");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } catch { return null; }
  const run = <T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest) => new Promise<T>((resolve, reject) => {
    const request = act(db.transaction("secrets", mode).objectStore("secrets"));
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(request.error);
  });
  return {
    get: (id) => run("readonly", (store) => store.get(id)),
    put: async (id, value) => { await run("readwrite", (store) => store.put(value, id)); },
    delete: async (id) => { await run("readwrite", (store) => store.delete(id)); },
  };
}

let vaultSource: (() => Promise<KeyVault | null>) = async () => {
  const records = await indexedRecords();
  return records ? encryptedVault(records) : null;
};
let keyState: { vault: KeyVault | null; key: string; remembered: boolean } | null = null;
let loading: Promise<void> | null = null;

/**
 * Keeps the key in memory only and never tries IndexedDB: for the no-trace
 * server mode, where any storage use is a violation even when it would fail.
 */
export function keepAiKeyInMemory() {
  setKeyVault(null);
}

/** For tests: where keys are remembered (null: nowhere), and a fresh start. */
export function setKeyVault(vault: KeyVault | null) {
  vaultSource = async () => vault;
  keyState = null;
  loading = null;
}

/** Loads a remembered key once; later calls wait for the same load. */
export function loadAiKey(): Promise<void> {
  if (keyState) return Promise.resolve();
  loading ??= (async () => {
    let vault: KeyVault | null = null;
    let key = "";
    try {
      vault = await vaultSource();
      key = (await vault?.load()) ?? "";
    } catch { key = ""; }
    keyState = { vault, key, remembered: !!key };
    changed();
  })();
  return loading;
}

/** The key, for the request headers only. Never render it. Empty until loadAiKey has finished. */
export function readAiKey(): string {
  return keyState?.key ?? "";
}

export function hasAiKey(): boolean {
  return readAiKey().length > 0;
}

/** Whether a saved key is remembered on this device (encrypted) or kept for this tab only. */
export function aiKeyRemembered(): boolean {
  return !!keyState?.remembered;
}

/** Where this device can remember a key. */
export function aiKeyStorage(): KeyStorage {
  return keyState?.vault ? "encrypted" : "memory";
}

/** Sets the key for this tab and, when `remember` is set and the device allows it, encrypted on this device. Empty removes it. */
export async function writeAiKey(key: string, remember = true) {
  await loadAiKey();
  const state = keyState!;
  state.key = key;
  state.remembered = false;
  try {
    if (key && remember && state.vault) {
      await state.vault.save(key);
      state.remembered = true;
    } else await state.vault?.clear();
  } catch { state.remembered = false; }
  changed();
}

/** Whether a chat can be attempted: an address and a model, and a key where the provider always needs one. */
export function aiReady(config: AiConfig, hasKey: boolean): boolean {
  if (!config.baseUrl || !config.model) return false;
  return config.provider !== "anthropic" || hasKey;
}

/** Subscribes to config and key changes in this tab and others. */
export function subscribeAiConfig(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === CONFIG_KEY || event.key === null) listener();
  };
  globalThis.addEventListener?.(EVENT, listener);
  globalThis.addEventListener?.("storage", onStorage);
  return () => {
    globalThis.removeEventListener?.(EVENT, listener);
    globalThis.removeEventListener?.("storage", onStorage);
  };
}

/** Removes the key from any text before it is shown or kept. */
export function redactKey(text: string, key: string): string {
  if (!key || key.length < 4) return text;
  return text.split(key).join("•••");
}
