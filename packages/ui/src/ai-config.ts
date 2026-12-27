// The AI provider this device talks to. Requests go only where these settings
// say. The user's own devices tell each other about them, the key included
// (`own-sync.ts`); what is allowed is said on each device. Provider, address and model are also
// written into the vault for the user's other devices (`ai-connection.ts`),
// where they are a proposal until someone says yes there. The key is kept apart from the rest so that the
// settings object can be shown, logged or exported without it: in memory for
// this tab, and, when the user asks to remember it, encrypted in IndexedDB
// under a key the page cannot export. Without IndexedDB or WebCrypto (the
// no-trace server mode blocks storage), it stays in memory only; it is never
// written in plain text.

import { t } from "./i18n.ts";

/** "mcp": the user's own AI client works with the vault through MCP; the chat here has no model then. */
export type AiProviderKind = "openai" | "anthropic" | "mcp";

/**
 * Read-only offers no write tools; confirm shows each change and writes it
 * only when the user applies it; auto writes at once, with Undo.
 */
export type AiWriteMode = "read" | "confirm" | "auto";
/** When note content may go to the model: asked each time, once in each chat, or never asked. */
export type AiShareMode = "each" | "chat" | "never";
export type AiSearchMode = "off" | "ask" | "never";
/** Who searches the web. "basic" needs no key and knows short facts only. */
export type AiSearcher = "basic" | "tavily" | "exa" | "searxng" | "anthropic";

export type AiConfig = {
  provider: AiProviderKind;
  /** Whose address and model are kept while the user's own client is chosen. */
  lastProvider: "openai" | "anthropic";
  /** OpenAI-compatible: the URL that ends before `/chat/completions` (for example a local server's `/v1`). Anthropic: the API origin. */
  baseUrl: string;
  /** Exactly as the provider names it; the app suggests none. */
  model: string;
  writeMode: AiWriteMode;
  /** Send the open note with a message unless the user removes it. */
  attachOpenNote: boolean;
  shareMode: AiShareMode;
  /** The one address `shareMode` was chosen for; every other address asks each time. */
  shareAddress: string;
  /** The provider and address the saved key was used with (`keyPlace`), once either was about to change; "" while nothing changed. */
  heldAddress: string;
  searchMode: AiSearchMode;
  searcher: AiSearcher;
  /** The service the saved search key is for; "" for one saved before this was noted. */
  searchHeldFor: string;
  /** The user's own SearXNG. */
  searchUrl: string;
  /** Show the AI's cursor moving and typing in the open note. */
  showTyping: boolean;
};

export const DEFAULT_AI_CONFIG: AiConfig = {
  provider: "openai", lastProvider: "openai", baseUrl: "", model: "", writeMode: "confirm", attachOpenNote: true,
  shareMode: "each", shareAddress: "", heldAddress: "", searchMode: "ask", searcher: "basic", searchHeldFor: "", searchUrl: "", showTyping: true,
};

/** The usual address of each kind, offered as a starting point. */
export const PROVIDER_URLS: Record<AiProviderKind, string> = {
  openai: "http://localhost:11434/v1",
  anthropic: "https://api.anthropic.com",
  mcp: "",
};

const CONFIG_KEY = "pkm-ai";
const EVENT = "pkm-ai-config";

// The provider and its key serve every vault of this device unless a vault
// has its own: then its settings are kept under `pkm-ai:<vault>` and its key
// under a record of its own, and the shared ones are neither read nor changed.
let vault = "";
const ownKey = (id: string) => `${CONFIG_KEY}:${id}`;

/** The open vault, by the key its device state is kept under. */
export function setAiVault(id: string | null | undefined) {
  vault = id ?? "";
}

export const aiVaultId = () => vault;

/** The vault whose own settings are in use, or "" for the ones all vaults share. */
function scope(store: Storage | null = storage()): string {
  try { return vault && store?.getItem(ownKey(vault)) != null ? vault : ""; } catch { return ""; }
}

/** Whether the open vault uses the provider and key every vault shares. */
export const aiShared = () => scope() === "";

/**
 * Gives the open vault a provider and key of its own, or returns it to the
 * shared ones. An own setup starts from the shared address and model, without
 * a key, and asks before it sends, searches or writes. Going back forgets this
 * vault's own address and keys.
 */
export async function shareAi(shared: boolean, store: Storage | null = storage()) {
  if (!vault || shared === (scope(store) === "")) return;
  const id = vault;
  if (shared) {
    const gone = await Promise.all([writeAiKey("", true, "provider"), writeAiKey("", true, "search")]);
    if (gone.includes(false)) return;
    store?.removeItem(ownKey(id));
  } else {
    const now = readAiConfig(store);
    store?.setItem(ownKey(id), JSON.stringify(normalise({ ...now, shareMode: "each", shareAddress: "",
      writeMode: now.writeMode === "read" ? "read" : "confirm", searchMode: now.searchMode === "off" ? "off" : "ask" })));
    await loadAiKey();
  }
  changed();
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

function storage(): Storage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function normalise(value: unknown): AiConfig {
  const saved = value && typeof value === "object" ? value as Partial<AiConfig> : {};
  return {
    provider: one(saved.provider, ["openai", "anthropic", "mcp"], "openai"),
    lastProvider: one(saved.lastProvider, ["openai", "anthropic"], "openai"),
    baseUrl: typeof saved.baseUrl === "string" ? saved.baseUrl.trim() : "",
    model: typeof saved.model === "string" ? saved.model.trim() : "",
    // Anything unknown reads as the careful choice.
    writeMode: one(saved.writeMode, ["read", "confirm", "auto"], "confirm"),
    attachOpenNote: saved.attachOpenNote !== false,
    shareMode: one(saved.shareMode, ["each", "chat", "never"], "each"),
    shareAddress: typeof saved.shareAddress === "string" ? saved.shareAddress : "",
    heldAddress: typeof saved.heldAddress === "string" ? saved.heldAddress : "",
    searchMode: one(saved.searchMode, ["off", "ask", "never"], "ask"),
    searcher: one(saved.searcher, ["basic", "tavily", "exa", "searxng", "anthropic"], "basic"),
    searchHeldFor: typeof saved.searchHeldFor === "string" ? saved.searchHeldFor : "",
    searchUrl: typeof saved.searchUrl === "string" ? saved.searchUrl.trim() : "",
    showTyping: saved.showTyping !== false,
  };
}

function one<T extends string>(value: unknown, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? value as T : fallback;
}

/** The address requests go to, compared as written apart from trailing slashes. */
export function addressOf(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

/** The provider's host, as the consent card names it. */
export function destinationOf(baseUrl: string): string {
  try { return new URL(baseUrl).host || baseUrl; } catch { return baseUrl; }
}

/** Whether the address is this very device. A name or another device on the network is not. */
export function isLocalServer(baseUrl: string): boolean {
  try {
    const { hostname, protocol } = new URL(baseUrl);
    return /^https?:$/.test(protocol) && (hostname === "localhost" || hostname === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(hostname));
  } catch { return false; }
}

/** How to ask before sending to the address in use now. A new address starts again with asking. */
export function shareModeNow(config: AiConfig): AiShareMode {
  return config.shareAddress === addressOf(config.baseUrl) ? config.shareMode : "each";
}

export type AiPreset = "ask" | "once" | "free";
const PRESETS: Record<AiPreset, Pick<AiConfig, "shareMode" | "writeMode" | "searchMode">> = {
  ask: { shareMode: "each", writeMode: "confirm", searchMode: "ask" },
  once: { shareMode: "chat", writeMode: "auto", searchMode: "never" },
  free: { shareMode: "never", writeMode: "auto", searchMode: "never" },
};

export function presetPatch(preset: AiPreset, config: AiConfig): Partial<AiConfig> {
  return { ...PRESETS[preset], shareAddress: addressOf(config.baseUrl) };
}

/** The preset the settings match now, or null when they were set one by one. */
export function presetOf(config: AiConfig): AiPreset | null {
  const share = shareModeNow(config);
  return (Object.keys(PRESETS) as AiPreset[]).find((name) => {
    const preset = PRESETS[name];
    return preset.shareMode === share && preset.writeMode === config.writeMode && preset.searchMode === config.searchMode;
  }) ?? null;
}

/** What choosing a provider changes. The address and model of a provider stay while the user's own client is chosen. */
export function providerPatch(provider: AiProviderKind, config: AiConfig): Partial<AiConfig> {
  const last = config.provider === "mcp" ? config.lastProvider : config.provider;
  if (provider === "mcp") return { provider, lastProvider: last };
  if (provider === last) return { provider };
  return { provider, baseUrl: config.baseUrl && config.baseUrl !== PROVIDER_URLS[last] ? config.baseUrl : PROVIDER_URLS[provider], model: "" };
}

let cached: { raw: string | null; config: AiConfig } | null = null;
const configKey = (store: Storage | null) => { const own = scope(store); return own ? ownKey(own) : CONFIG_KEY; };

export function readAiConfig(store: Storage | null = storage()): AiConfig {
  let raw: string | null = null;
  try { raw = store?.getItem(configKey(store)) ?? null; } catch { raw = null; }
  if (cached && cached.raw === raw) return cached.config;
  let parsed: unknown = null;
  try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
  cached = { raw, config: normalise(parsed) };
  return cached.config;
}

// An agent of the app's own chat uses the settings above, with a model of its
// own if the user chose one, or a provider, address and key of its own. That
// choice is kept on this device, for this vault, under the agent's ID.

/** Agents whose own address came from another device and still waits for a yes here. */
let waits: ReadonlySet<string> = new Set();
export function setAgentWaits(ids: ReadonlySet<string>) { waits = ids; }
export const agentWaits = (id: string) => waits.has(id);

/** How one agent reaches a model. `own` false: the provider in Settings; `model` "" is then the model in Settings. */
export type AgentLink = Pick<AiConfig, "baseUrl" | "model" | "shareMode" | "shareAddress"> & {
  own: boolean; provider: "openai" | "anthropic";
};
const LINK_KEY = "pkm-ai-agent";
const linkKey = (id: string) => `${LINK_KEY}:${vault}:${id}`;

export function readAgentLink(id: string, store: Storage | null = storage()): AgentLink {
  let saved: Partial<AgentLink> = {};
  try { saved = JSON.parse(store?.getItem(linkKey(id)) ?? "null") ?? {}; } catch { saved = {}; }
  const { provider, baseUrl, model, shareMode, shareAddress } = normalise(saved);
  return { own: saved.own === true, provider: provider === "anthropic" ? provider : "openai", baseUrl, model, shareMode, shareAddress };
}

export function writeAgentLink(id: string, next: Partial<AgentLink>, store: Storage | null = storage()) {
  try { store?.setItem(linkKey(id), JSON.stringify({ ...readAgentLink(id, store), ...next })); } catch { /* storage full or blocked */ }
  changed();
}

const linkPrefix = () => `${LINK_KEY}:${vault}:`;
export function agentLinkIds(): string[] {
  try {
    const store = globalThis.localStorage;
    return Array.from({ length: store?.length ?? 0 }, (_, index) => store.key(index) ?? "").filter((key) => key.startsWith(linkPrefix())).map((key) => key.slice(linkPrefix().length));
  } catch { return []; }
}
export function hasAgentLink(id: string): boolean {
  try { return storage()?.getItem(linkKey(id)) != null; } catch { return false; }
}

/** Forgets an agent's own connection and key on this device. */
export async function forgetAgentLink(id: string, store: Storage | null = storage()) {
  await writeAiKey("", true, `agent:${id}`);
  try { store?.removeItem(linkKey(id)); } catch { /* blocked */ }
  changed();
}

/** The settings this agent talks to its model with. What it may write and search stays as in Settings. */
export function agentConfig(id: string, store: Storage | null = storage()): AiConfig {
  const shared = readAiConfig(store);
  const link = readAgentLink(id, store);
  if (link.own) return { ...shared, provider: link.provider, lastProvider: link.provider, baseUrl: link.baseUrl, model: link.model,
    shareMode: link.shareMode, shareAddress: link.shareAddress };
  // A model was chosen from one provider's list; another provider has none by that name.
  return link.model && link.baseUrl === addressOf(shared.baseUrl) ? { ...shared, model: link.model } : shared;
}

/** The key that goes with `agentConfig`: never the shared key to an address of the agent's own. */
export const agentKey = (id: string): AiKeyName => readAgentLink(id).own ? `agent:${id}` : "provider";
export const agentReady = (id: string): boolean => !waits.has(id) && aiReady(agentConfig(id), hasAiKey(agentKey(id)));

/** Tells every view that another vault's settings are in use now. */
export function announceAiVault() {
  changed();
  void loadAiKey();
}

export const announceAiConfig = () => changed();
function changed() {
  try { globalThis.dispatchEvent?.(new Event(EVENT)); } catch { /* no window in tests */ }
}

export function writeAiConfig(next: Partial<AiConfig>, store: Storage | null = storage()) {
  const now = readAiConfig(store);
  // The saved key stays with the search service in use now and is sent to no other.
  if (next.searcher && next.searcher !== now.searcher && !now.searchHeldFor && next.searchHeldFor === undefined) next = { ...next, searchHeldFor: now.searcher };
  const config = normalise({ ...now, ...next });
  try { store?.setItem(configKey(store), JSON.stringify(config)); } catch { /* storage full or blocked */ }
  changed();
}

/** Whom a key belongs to. The user's own AI app keeps the provider before it. */
export function keyPlace(config: { provider: AiProviderKind; lastProvider?: AiProviderKind; baseUrl: string }): string {
  let address = config.baseUrl;
  // Another way to write the same address is no other address.
  try { address = new URL(address.trim()).href; } catch { /* still being typed */ }
  return `${config.provider === "mcp" ? config.lastProvider : config.provider} ${addressOf(address)}`;
}

/** Before the provider or address is edited: the saved key stays with the one in use now and is sent to no other. */
export function holdAiKey() {
  const config = readAiConfig();
  if (!config.heldAddress && config.baseUrl) writeAiConfig({ heldAddress: keyPlace(config) });
}

/** Whether the saved key belongs to this provider and address. */
export function keyFits(config: Parameters<typeof keyPlace>[0]): boolean {
  const now = readAiConfig();
  return keyPlace(config) === (now.heldAddress || keyPlace(now));
}

/** Whom a search key belongs to. */
export const searchPlace = ({ searcher, searchUrl }: Pick<AiConfig, "searcher" | "searchUrl">) => searcher === "searxng" ? `searxng ${addressOf(searchUrl)}` : searcher;
const searchKeyFits = (config: AiConfig) => !config.searchHeldFor || config.searchHeldFor === config.searcher;
/** Whether the saved search key belongs to another service than the one chosen now. */
export const searchKeyMoved = (): boolean => !!current(slot("search"))?.key && !hasAiKey("search");

/** Whether a key is saved here that belongs to another address than the one in Settings now. */
export function aiKeyMoved(): boolean {
  return !!current(slot("provider"))?.key && !hasAiKey();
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

/** The model provider's key, the web search service's, and the one of an agent with a provider of its own. */
export type AiKeyName = "provider" | "search" | `agent:${string}`;

/**
 * The key encrypted with AES-GCM under a key generated as non-extractable:
 * the record holds that CryptoKey, the IV and the ciphertext, never the key
 * itself. This keeps the key out of plain-text storage, backups and disk
 * images; code running in this page could still decrypt it.
 */
export function encryptedVault(records: SecretRecords, subtle: SubtleCrypto = globalThis.crypto.subtle, name: string = "provider"): KeyVault {
  const RECORD = `${name}-key`;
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

type KeyState = { vault: KeyVault | null; key: string; remembered: boolean; /** The mark it was read or written under. */ mark: string };
/** A key by its name, and by its vault where the vault has its own. */
const slot = (name: AiKeyName) => { const own = name.startsWith("agent:") ? vault : scope(); return own ? `${name}@${own}` : name; };
let vaultSource: ((slot: string) => Promise<KeyVault | null>) = async (name) => {
  const records = await indexedRecords();
  return records ? encryptedVault(records, undefined, name) : null;
};
let keyStates: Partial<Record<string, KeyState>> = {};
let loading: Partial<Record<string, Promise<void>>> = {};

// The settings are shared by every open window, a loaded key is not. Each write
// of a key leaves a new random mark beside the settings, before anything else
// changes: a window that holds the key under another mark no longer has one.
const MARK_KEY = "pkm-ai-mark";
let marks = true;
function markOf(at: string): string {
  try { return (marks && storage()?.getItem(`${MARK_KEY}:${at}`)) || ""; } catch { return ""; }
}
function mark(at: string, state: KeyState) {
  if (!marks) return;
  try { storage()?.setItem(`${MARK_KEY}:${at}`, globalThis.crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`); } catch { /* storage full or blocked */ }
  state.mark = markOf(at);
}
const current = (at: string): KeyState | undefined => { const state = keyStates[at]; return state && state.mark === markOf(at) ? state : undefined; };

/**
 * Keeps the key in memory only and never tries IndexedDB: for the no-trace
 * server mode, where any storage use is a violation even when it would fail.
 */
export function keepAiKeyInMemory() {
  marks = false;
  setKeyVault(null);
}

/** For tests: where keys are remembered (null: nowhere), and a fresh start. */
export function setKeyVault(keys: KeyVault | null, others: (slot: string) => KeyVault | null = () => null) {
  vaultSource = async (name) => name === "provider" ? keys : others(name);
  keyStates = {};
  loading = {};
}

/** Loads a remembered key once; later calls wait for the same load. */
export function loadAiKey(name: AiKeyName = "provider"): Promise<void> {
  return loadSlot(slot(name));
}
function loadSlot(at: string): Promise<void> {
  if (current(at)) return Promise.resolve();
  return loading[at] ??= (async () => {
    for (;;) {
      const now = markOf(at);
      let vault: KeyVault | null = null;
      let key = "";
      try {
        vault = await vaultSource(at);
        key = (await vault?.load()) ?? "";
      } catch { key = ""; }
      // Another window wrote a key meanwhile: what was read may be the old one.
      if (now !== markOf(at)) continue;
      keyStates[at] = { vault, key, remembered: !!key, mark: now };
      break;
    }
    delete loading[at];
    changed();
  })();
}

/**
 * The key, for the request headers only. Never render it. Empty until loadAiKey
 * has finished, and when `config`, the settings the request goes out with, name
 * an address the key was not saved for: Settings may have changed since they were read.
 */
export function readAiKey(name: AiKeyName = "provider", config: AiConfig = readAiConfig()): string {
  if (name === "provider" && !keyFits(config)) return "";
  if (name === "search" && !searchKeyFits(config)) return "";
  return current(slot(name))?.key ?? "";
}

export function hasAiKey(name: AiKeyName = "provider"): boolean {
  return readAiKey(name).length > 0;
}

/** Whether a saved key is remembered on this device (encrypted) or kept for this tab only. */
export function aiKeyRemembered(name: AiKeyName = "provider"): boolean {
  return !!keyStates[slot(name)]?.remembered;
}

/** Where this device can remember a key. */
export function aiKeyStorage(name: AiKeyName = "provider"): KeyStorage {
  return keyStates[slot(name)]?.vault ? "encrypted" : "memory";
}

/**
 * Sets the key for this tab and, when `remember` is set and the device allows it, encrypted on this device. Empty removes it.
 * The old key goes from the disk first and the new one comes after: at no moment, and after no crash, is a key kept with
 * another one's address. False: the disk did not let the old one go, and nothing changed. An address must not change then.
 */
export async function writeAiKey(key: string, remember = true, name: AiKeyName = "provider"): Promise<boolean> {
  const at = slot(name);
  await loadAiKey(name);
  const state = keyStates[at]!;
  const old = state.key;
  const held = name === "provider" && at === slot(name) && !!readAiConfig().heldAddress;
  state.key = "";
  mark(at, state);
  try { await state.vault?.clear(); } catch { state.key = old; changed(); return false; }
  state.remembered = false;
  if (key) markGone(at, false);
  if (name === "search" && at === slot(name)) writeAiConfig({ searchHeldFor: key ? readAiConfig().searcher : "" });
  if (held) {
    // Another vault came first: its settings are not touched.
    if (at !== slot(name)) return true;
    writeAiConfig({ heldAddress: "" });
  }
  state.key = key;
  try {
    if (key && remember && state.vault) {
      await state.vault.save(key);
      state.remembered = true;
    }
  } catch { /* kept for this tab */ }
  // A window that looked in between found nothing: it looks again.
  if (key) mark(at, state);
  changed();
  return true;
}

const GONE_KEY = "pkm-ai-key-gone";
function markGone(at: string, gone: boolean) {
  if (!marks) return;
  try { if (gone) storage()?.setItem(`${GONE_KEY}:${at}`, "1"); else storage()?.removeItem(`${GONE_KEY}:${at}`); } catch { /* storage full or blocked */ }
}
/** Removes a key because the user said so: the user's other devices remove it, too. */
export async function dropAiKey(name: AiKeyName): Promise<boolean> {
  const at = slot(name);
  const done = await writeAiKey("", true, name);
  if (done) { markGone(at, true); changed(); }
  return done;
}
/** Whether the user removed this key, and it is not just missing. */
export function aiKeyGone(name: AiKeyName): boolean {
  try { return !!storage()?.getItem(`${GONE_KEY}:${slot(name)}`); } catch { return false; }
}
/** A place for other secrets of this device, encrypted like the keys; null where it cannot keep any. */
export const secretPlace = (name: string): Promise<KeyVault | null> => vaultSource(name);

// An address is typed letter by letter into the settings: until the field is
// left, nothing of it is told to other devices, and nothing of theirs is used.
let editing = 0;
export function editAi(on: boolean) { editing = Math.max(0, editing + (on ? 1 : -1)); }
export const aiEditing = () => editing > 0;

// "localhost" is a different computer on each device, so it is worth knowing
// which one an address was set up on.
const originKey = (agent: string | null) => `pkm-ai-from:${vault}:${agent ?? "main"}`;
/** Notes the device an address came from; "" forgets it. */
export function noteAiOrigin(agent: string | null, address: string, device: string) {
  try {
    if (!address) storage()?.removeItem(originKey(agent));
    else storage()?.setItem(originKey(agent), JSON.stringify([address, device]));
  } catch { /* only a hint */ }
}
/** The other device whose own computer this agent's address means there, or null. */
export function localElsewhere(agent: string | null): string | null {
  const own = agent !== null && readAgentLink(agent).own;
  const config = own ? agentConfig(agent!) : readAiConfig();
  if (!isLocalServer(config.baseUrl)) return null;
  try {
    const [address, device] = JSON.parse(storage()?.getItem(originKey(own ? agent : null)) ?? "[]");
    return address === addressOf(config.baseUrl) ? device : null;
  } catch { return null; }
}
/** The same for the address of a search service. An agent's ID has no space. */
export const SEARCH_ORIGIN = " search";
export function searchElsewhere(): string | null {
  const { searcher, searchUrl } = readAiConfig();
  if (searcher !== "searxng" || !isLocalServer(searchUrl)) return null;
  try {
    const [address, device] = JSON.parse(storage()?.getItem(originKey(SEARCH_ORIGIN)) ?? "[]");
    return address === addressOf(searchUrl) ? device : null;
  } catch { return null; }
}
export const searchElsewhereText = (device: string) => t("ai.searcher.elsewhere",
  "This address means “this device”. It was set up on {device}, so it reaches the search service only there. To use it here, enter {device}'s address in your network instead of localhost.", { device });
/** Said wherever an address that means another device's own computer is shown or fails. */
export const localElsewhereText = (device: string) => t("ai.localElsewhere",
  "This address means “this device”. It was set up on {device}, so it reaches the model only there. To use that model here, enter {device}'s address in your network instead of localhost, or choose another provider.", { device });

/** What to say when `writeAiKey` could not. */
export const keyStuck = () => t("ai.key.stuck", "This device could not remove the old key, so nothing was changed. Try again.");

/** What this device learned from real answers: when the model last answered, and whether it takes images. */
export type AiStatus = { answered?: number; images?: "yes" | "no"; searched?: number; problem?: string };
const STATUS_KEY = "pkm-ai-status";
const statusId = (config: AiConfig) => `${config.provider} ${addressOf(config.baseUrl)} ${config.model}`;

export function readAiStatus(config: AiConfig = readAiConfig()): AiStatus {
  try {
    return statuses().find((item) => item.id === statusId(config))?.status ?? {};
  } catch { return {}; }
}
/** One record for each model in use, the latest first; earlier versions kept a single one. */
function statuses(): { id: string; status: AiStatus }[] {
  const saved = JSON.parse(storage()?.getItem(STATUS_KEY) ?? "null");
  return (Array.isArray(saved) ? saved : [saved]).filter((item) => typeof item?.id === "string" && item.status);
}

export function noteAiStatus(patch: Partial<AiStatus>, config: AiConfig = readAiConfig()) {
  const id = statusId(config);
  const status = { ...readAiStatus(config), ...patch };
  let others: ReturnType<typeof statuses> = [];
  try { others = statuses().filter((item) => item.id !== id); } catch { /* unreadable: start again */ }
  try { storage()?.setItem(STATUS_KEY, JSON.stringify([{ id, status }, ...others].slice(0, 12))); } catch { /* only a hint */ }
  changed();
}

/** Whether a chat can be attempted: an address and a model, and a key where the provider always needs one. */
export function aiReady(config: AiConfig, hasKey: boolean): boolean {
  if (config.provider === "mcp" || !config.baseUrl || !config.model) return false;
  return config.provider !== "anthropic" || hasKey;
}

/** Subscribes to config and key changes in this tab and others. */
export function subscribeAiConfig(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    // Another window saved or removed a key.
    if (event.key?.startsWith(`${MARK_KEY}:`)) { const at = event.key.slice(MARK_KEY.length + 1); if (keyStates[at]) void loadSlot(at); listener(); return; }
    if (event.key === null || event.key === CONFIG_KEY || event.key.startsWith(`${CONFIG_KEY}:`) || event.key.startsWith(`${LINK_KEY}:`)) listener();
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
  return key ? text.split(key).join("•••") : text;
}
