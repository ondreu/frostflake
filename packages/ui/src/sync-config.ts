// The vault's `.frostflake/sync.json`, as Settings → Sync edits it. The same
// fields pkm-sync reads; unknown keys are kept so a newer app's settings are
// not dropped by an older one.

export const SYNC_CONFIG_PATH = ".frostflake/sync.json";

export type SyncForm = {
  sync_obsidian: boolean;
  sync_obsidian_plugins: boolean;
  sync_trash: boolean;
  /** Extra patterns on top of the built-in exclusions, one string per line in the form. */
  exclude: string[];
  /** Patterns that win over an exclusion. */
  include: string[];
};

export const DEFAULT_SYNC_FORM: SyncForm = {
  sync_obsidian: true,
  sync_obsidian_plugins: true,
  sync_trash: true,
  exclude: [],
  include: [],
};

const KEYS = ["sync_obsidian", "sync_obsidian_plugins", "sync_trash", "exclude", "include"] as const;
type Key = (typeof KEYS)[number];

export type SyncConfig = {
  form: SyncForm;
  /** Keys the file had, so an explicit default stays explicit when saved. */
  present: Set<Key>;
  /** Keys this app does not know, kept as parsed. */
  others: Record<string, unknown>;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads the form from exact file text; a missing or unusable file shows defaults. */
export function parseSyncConfig(text: string | null | undefined): SyncConfig {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(text ?? "null");
    if (isObject(parsed)) raw = parsed;
  } catch { /* missing or damaged: defaults */ }
  const form: SyncForm = { ...DEFAULT_SYNC_FORM, exclude: [], include: [] };
  const present = new Set<Key>();
  for (const key of ["sync_obsidian", "sync_obsidian_plugins", "sync_trash"] as const) {
    if (Object.hasOwn(raw, key)) {
      present.add(key);
      if (typeof raw[key] === "boolean") form[key] = raw[key];
    }
  }
  for (const key of ["exclude", "include"] as const) {
    if (Object.hasOwn(raw, key)) {
      present.add(key);
      if (Array.isArray(raw[key])) form[key] = raw[key].filter((item): item is string => typeof item === "string");
    }
  }
  const others: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!KEYS.includes(key as Key)) others[key] = value;
  }
  return { form, present, others };
}

/** The exact bytes to write: two-space JSON with a final newline. */
export function formatSyncConfig(config: SyncConfig): string {
  const out: Record<string, unknown> = { ...config.others };
  for (const key of KEYS) {
    const value = config.form[key];
    const unchanged = Array.isArray(value)
      ? value.length === 0
      : value === DEFAULT_SYNC_FORM[key];
    if (config.present.has(key) || !unchanged) out[key] = value;
  }
  return `${JSON.stringify(out, null, 2)}\n`;
}

/** A form change, keeping the file's original key presence and unknown keys. */
export function withForm(config: SyncConfig, change: Partial<SyncForm>): SyncConfig {
  return { ...config, form: { ...config.form, ...change } };
}

/** One pattern per line, trimmed; blank lines are dropped on save. */
/** What is not wanted on this device. Sync never takes the file along (`DEVICE_PATH` in pkm-sync). */
export const DEVICE_CONFIG_PATH = ".frostflake/this-device.json";

/** The patterns in the text of that file; nothing when it is missing or damaged. */
export function parseHidden(text: string | null | undefined): string[] {
  try {
    const { hide } = JSON.parse(text ?? "null") as { hide?: unknown };
    return Array.isArray(hide) ? hide.filter((item): item is string => typeof item === "string") : [];
  } catch { return []; }
}

/** The file with other patterns; what a newer app keeps there stays. One that
 * cannot be read may have said that files were taken out of this folder
 * (`away`), so a new one says it: at worst they are looked for in vain. */
export function formatHidden(text: string | null | undefined, hide: string[]): string {
  let others: Record<string, unknown> = { away: true };
  try { const parsed: unknown = JSON.parse(text ?? "null"); if (isObject(parsed)) others = parsed; } catch { /* written anew */ }
  return `${JSON.stringify({ ...others, hide }, null, 2)}\n`;
}

export function linesOf(patterns: string[]): string {
  return patterns.join("\n");
}

export function patternsOf(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}
