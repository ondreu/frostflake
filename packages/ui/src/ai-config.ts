// The AI provider this device talks to. Kept on this device only: never in
// the vault, never synced. The key is stored apart from the rest so that the
// settings object can be shown, logged or exported without it.

export type AiProviderKind = "openai" | "anthropic";

/** Read-only offers no write tools; confirm asks before each change; undo applies at once with an Undo (plan.md, December 12). */
export type AiWriteMode = "read" | "confirm" | "undo";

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
const SECRET_KEY = "pkm-ai-key";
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
    writeMode: saved.writeMode === "read" || saved.writeMode === "undo" ? saved.writeMode : "confirm",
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

/** The saved key, for the request headers only. Never render it. */
export function readAiKey(store: Storage | null = storage()): string {
  try { return store?.getItem(SECRET_KEY) ?? ""; } catch { return ""; }
}

export function hasAiKey(store: Storage | null = storage()): boolean {
  return readAiKey(store).length > 0;
}

export function writeAiKey(key: string, store: Storage | null = storage()) {
  try {
    if (key) store?.setItem(SECRET_KEY, key);
    else store?.removeItem(SECRET_KEY);
  } catch { /* storage blocked */ }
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
    if (event.key === CONFIG_KEY || event.key === SECRET_KEY || event.key === null) listener();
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
