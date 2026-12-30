// The app's settings: kept on this device, never in the vault. Most of them
// are the same on all of the user's own devices (`own-settings.ts`), so each
// change is noted here with its time; `TRAVELS` says which. Folders belong to
// one notebook and are kept for each. No React here, so node --test covers it.
import { DEFAULT_DAILY_APP_SETTINGS } from "./daily-model.ts";
import { DEFAULT_DATE_FORMATS } from "./date-format.ts";
import { DEFAULT_INBOX_SETTINGS, type ProcessingMode } from "./inbox-model.ts";
import { URGENT_DAYS, type GroupBy, type SortKey } from "./tasks-model.ts";

export type HomeStart = "hearth" | "quick";

export type ThemeMode = "system" | "light" | "dark";

export type Settings = {
  mode: ThemeMode;
  /** A color scheme from THEMES. */
  theme: string;
  /** The color scheme of one mode; empty follows `theme`, where earlier versions kept one for both. */
  lightTheme: string;
  darkTheme: string;
  /** An id from ACCENTS, "theme" for the color scheme's own, or #RRGGBB. */
  accent: string;
  /** An id from CANVASES, "theme" for the color scheme's own, or #RRGGBB. */
  canvas: string;
  shadows: boolean;
  density: "comfortable" | "compact";
  welcomeSnow: boolean;
  home: HomeStart;
  hearthAmbient: boolean;
  uiSize: 13 | 15 | 17;
  /** Show date links such as [[2026-12-05]] as Today, Yesterday, ... */
  relativeDates: boolean;
  /** Forms from date-format.ts: how dates are written, "system" for the locale's own. */
  shortDate: string;
  longDate: string;
  bodySize: 14 | 15 | 16 | 18;
  lineWidth: number;
  /** The typeface of note text; code keeps the monospaced one. */
  noteFont: "sans" | "serif" | "mono";
  /** Between the lines of one block. */
  lineSpacing: "tight" | "normal" | "loose";
  /** Between one block and the next. */
  blockSpacing: "tight" | "normal" | "loose";
  caretBlink: "off" | "soft" | "sharp";
  /** How the caret goes to its next place. */
  caretMotion: "instant" | "smooth" | "slow";
  /** Off turns the browser's or system's spell checking off; on leaves it as it is. */
  spellcheck: boolean;
  /** Less movement in the app, also when the device does not ask for it. */
  reduceMotion: boolean;
  propertyPlacement: "side" | "below" | "hidden";
  /** The same choice in an object notebook, where the properties belong to the object's page. */
  objectProperties: "side" | "below" | "hidden";
  /** What a mouse wheel does on a canvas; with Ctrl it always zooms. */
  canvasWheel: "scroll" | "zoom";
  /** Load images and web embeds from the internet when a note or canvas is shown. */
  loadRemote: boolean;
  /** Sites (host names) shown as a card on a canvas and not as the page itself, because the user asked for it. */
  cardSites: string[];
  /** Show the Inbox view and its sidebar row. */
  inboxEnabled: boolean;
  /** What processing a capture does: flag it, replace its source, or move it. */
  inboxProcessing: ProcessingMode;
  /** The folder a moved capture goes to (used only for the move mode). */
  inboxFolder: string;
  /** Where pasted/dropped files go in our own vaults: "", "/", "./", "./sub", or a named folder (the Obsidian spellings); "" is the default folder. An external vault's own attachmentFolderPath wins over this. */
  attachmentFolder: string;
  /** The folder daily notes live in ("" is the vault root). */
  dailyFolder: string;
  /** The daily note's path format: YYYY, MM, DD, ddd, dddd, MMM, MMMM, and `/` for folders. */
  dailyFormat: string;
  /** A template note's path; empty means a new daily note starts empty. */
  dailyTemplate: string;
  /** Show every daily note in one column (the outliner) instead of one day. */
  dailyOutliner: boolean;
  /** Copy the last daily note's unfinished tasks into a new one. */
  dailyCarryOver: boolean;
  /** Where new drawings go; the Obsidian Excalidraw plugin's default folder. */
  excalidrawFolder: string;
  tasksView: "list" | "board" | "matrix";
  tasksGroup: GroupBy;
  tasksSort: SortKey;
  tasksCompletedInList: boolean;
  tasksUrgencyDays: number;
  /** What a new task is: a line in a note, or an object at once, also where its line is typed. */
  newTasks: "line" | "object";
};

export const DEFAULT_SETTINGS: Settings = {
  mode: "system", theme: "default", lightTheme: "", darkTheme: "", accent: "frost", canvas: "dirty", shadows: true, relativeDates: false, ...DEFAULT_DATE_FORMATS, bodySize: 15, lineWidth: 760,
  density: "compact", uiSize: 13, welcomeSnow: true, propertyPlacement: "below", objectProperties: "below",
  home: "hearth", hearthAmbient: true,
  noteFont: "sans", lineSpacing: "normal", blockSpacing: "normal", caretBlink: "soft", caretMotion: "smooth", spellcheck: true, reduceMotion: false,
  canvasWheel: "scroll",
  loadRemote: true,
  cardSites: [],
  inboxEnabled: DEFAULT_INBOX_SETTINGS.enabled,
  inboxProcessing: DEFAULT_INBOX_SETTINGS.processing,
  inboxFolder: DEFAULT_INBOX_SETTINGS.folder,
  attachmentFolder: "",
  ...DEFAULT_DAILY_APP_SETTINGS,
  excalidrawFolder: "Excalidraw",
  tasksView: "list", tasksGroup: "due", tasksSort: "urgency", tasksCompletedInList: false, tasksUrgencyDays: URGENT_DAYS, newTasks: "line",
};

/** Where the writing column of one notebook is narrow or takes the whole panel. */
export type LineMode = "readable" | "full";
export type AllSettings = Settings & { lineMode: LineMode };

/**
 * Whether a setting is the same on all of the user's own devices ("all"), on
 * those that have this notebook, for the notebook alone ("notebook"), or
 * each device's own ("stays"). A new setting has to say it.
 */
export const TRAVELS: Readonly<Record<keyof AllSettings, "all" | "notebook" | "stays">> = {
  mode: "all", theme: "all", lightTheme: "all", darkTheme: "all", accent: "all", canvas: "all", shadows: "all", density: "all",
  welcomeSnow: "all", home: "all", hearthAmbient: "all", relativeDates: "all", shortDate: "all", longDate: "all",
  bodySize: "all", lineWidth: "all", noteFont: "all", lineSpacing: "all", blockSpacing: "all", caretBlink: "all", caretMotion: "all", spellcheck: "all",
  propertyPlacement: "all", objectProperties: "all", canvasWheel: "all", loadRemote: "all", cardSites: "all",
  inboxEnabled: "all", inboxProcessing: "all", dailyOutliner: "all", dailyCarryOver: "all",
  tasksView: "all", tasksGroup: "all", tasksSort: "all", tasksCompletedInList: "all", tasksUrgencyDays: "all", newTasks: "all",
  attachmentFolder: "notebook", excalidrawFolder: "notebook", inboxFolder: "notebook",
  dailyFolder: "notebook", dailyFormat: "notebook", dailyTemplate: "notebook", lineMode: "notebook",
  uiSize: "stays", reduceMotion: "stays",
};
const namesOf = (where: "all" | "notebook") => (Object.keys(TRAVELS) as (keyof AllSettings)[]).filter((name) => TRAVELS[name] === where);
const FOLDERS = namesOf("notebook").filter((name) => name !== "lineMode") as (keyof Settings)[];

const KEY = "pkm-settings";
/** The default place of properties has moved below the title on this device. */
const PROPERTIES_BELOW = "pkm-properties-below";
const PHONE_HOME = "pkm-phone-home";
const SHARED = "pkm-shared-settings";
const OWN = "pkm-own-settings";
const folderKey = (vaultKey: string) => `pkm-notebook-settings:${vaultKey}`;
const lineKey = (vaultKey: string) => `pkm-line-mode:${vaultKey}`;
const CHANGED = "pkm-settings-changed";

type Saved = Record<string, unknown>;
function readObject(key: string): Saved | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : null;
  } catch { return null; }
}

/** The notebook this window shows. */
let vault: string | null = null;
export function setSettingsVault(vaultKey: string | null | undefined) { vault = vaultKey || null; }

export function announceSettings() { globalThis.dispatchEvent?.(new Event(CHANGED)); }

/** Hears of each change: made here, in another window, or on another of the user's devices. */
export function subscribeSettings(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => { if (event.key === null || /^pkm-(settings$|shared-settings|own-settings|notebook-settings:|line-mode:|phone-home)/.test(event.key)) listener(); };
  globalThis.addEventListener?.(CHANGED, listener);
  globalThis.addEventListener?.("storage", onStorage);
  return () => { globalThis.removeEventListener?.(CHANGED, listener); globalThis.removeEventListener?.("storage", onStorage); };
}

/**
 * The settings in use here. `defaults` sits between the built-in defaults and
 * the saved values: a host can choose its own starting point, and the user's
 * saved choice still wins. A notebook without a folder of its own uses the one
 * that was saved for the whole device.
 */
export function readSettings(defaults: Partial<Settings> = {}, vaultKey: string | null = vault): Settings {
  const base: Settings = { ...DEFAULT_SETTINGS, ...defaults };
  try {
    const folders = vaultKey ? readObject(folderKey(vaultKey)) : null;
    const saved = readObject(KEY);
    if (saved) {
      const { desktopHome, phoneHome, ...preferences } = saved;
      // Every setting is written together, so an old "side" says nothing about a choice. It moves below once; what is picked after that stays.
      if (!localStorage.getItem(PROPERTIES_BELOW) && preferences.propertyPlacement === "side") preferences.propertyPlacement = "below";
      const home = [preferences.home, desktopHome, phoneHome].find((value) => value === "hearth" || value === "quick");
      return { ...base, ...preferences, home: (home ?? base.home) as HomeStart, ...folders };
    }
    // Earlier versions kept only the theme.
    const theme = localStorage.getItem("pkm-theme");
    return { ...base, ...(theme === "light" || theme === "dark" ? { mode: theme } : {}), ...folders };
  } catch { /* unreadable: defaults */ }
  return base;
}

/** Settings → Files → Attachment folder for the open notebook; null for the usual one. */
export function attachmentFolder(): string | null {
  const folder = readSettings().attachmentFolder;
  return typeof folder === "string" ? folder.trim() || null : null;
}

export function readLineMode(vaultKey: string | null = vault): LineMode {
  try { return vaultKey && localStorage.getItem(lineKey(vaultKey)) === "full" ? "full" : "readable"; } catch { return "readable"; }
}

export const readHomeStart = (): HomeStart => readSettings().home;

/**
 * The phone's own home page (user, December 22, 2026): Quick access unless
 * Hearth was chosen. The wide window has its own default; a choice that is
 * shared with other devices counts for both.
 */
export function readPhoneHome(store: Pick<Storage, "getItem"> = localStorage): HomeStart {
  try { return store.getItem(PHONE_HOME) === "hearth" ? "hearth" : "quick"; } catch { return "quick"; }
}

/** Whether this browser or device has any settings yet. */
export function hasSettings(store: () => Pick<Storage, "getItem"> = () => localStorage): boolean {
  try { return store().getItem(KEY) !== null; } catch { return false; }
}

/**
 * Whether the settings are written down when the page starts: not on the
 * welcome screen of a browser that was never used. A page with defaults of its
 * own (a session, which keeps nothing past the tab) always does: every other
 * reader of the settings in that tab goes by what is stored.
 */
export function keepsSettings(vaultKey: string | null | undefined, defaults: Partial<Settings>, store?: () => Pick<Storage, "getItem">): boolean {
  return vaultKey !== undefined || Object.keys(defaults).length > 0 || hasSettings(store);
}

/** Writes values without noting them as the user's change. False when this device keeps nothing. */
export function saveSettings(change: Partial<AllSettings> & { phoneHome?: HomeStart }, defaults: Partial<Settings> = {}, vaultKey: string | null = vault): boolean {
  const { lineMode, phoneHome, ...rest } = change;
  try {
    const before = readObject(KEY);
    const now: Saved = { ...readSettings(defaults, null), ...rest };
    if (vaultKey) {
      const folders = Object.fromEntries(FOLDERS.filter((name) => name in rest).map((name) => [name, rest[name]]));
      if (Object.keys(folders).length) localStorage.setItem(folderKey(vaultKey), JSON.stringify({ ...readObject(folderKey(vaultKey)), ...folders }));
      // What was saved for the whole device stays for the notebooks that have nothing of their own.
      for (const name of FOLDERS) if (before && name in before) now[name] = before[name]; else delete now[name];
    }
    localStorage.setItem(KEY, JSON.stringify(now));
    localStorage.setItem(PROPERTIES_BELOW, "1");
    if (lineMode && vaultKey) localStorage.setItem(lineKey(vaultKey), lineMode);
    if (phoneHome) localStorage.setItem(PHONE_HOME, phoneHome);
    return true;
  } catch { return false; /* private mode: not kept */ }
}

/** What the user changed here: saved, and noted with its time for their other devices. */
export function changeSettings(change: Partial<AllSettings>, defaults: Partial<Settings> = {}) {
  if (!saveSettings(change, defaults)) return;
  note(change);
  announceSettings();
}

export function writePhoneHome(home: HomeStart, store: Pick<Storage, "setItem"> = localStorage) {
  try { store.setItem(PHONE_HOME, home); } catch { return; /* device storage unavailable */ }
  note({ home });
  announceSettings();
}

// ----- what the user's own devices share -----

/** A setting's value and when it was set: one more than any time before it. */
export type SettingRecord = [value: unknown, at: number];
export type SharedSettings = {
  /** By name, also of settings this version does not know. */
  recs: Record<string, SettingRecord>;
  /** This device has given its settings or taken theirs; until then it waits for them. */
  settled?: true;
  /** Since when it waits. */
  since?: number;
  /** The notebooks that connect this device with others of the user. */
  vaults?: string[];
};
/** One record for all notebooks, and one for each. */
const sharedKey = (vaultKey: string | null) => vaultKey === null ? SHARED : `${SHARED}:${vaultKey}`;
const NAME = /^[a-z][A-Za-z0-9._-]{0,63}$/;
const MOST_NAMES = 500, MOST_LETTERS = 60_000;

/** A value nested without end would stop every round that reads it. */
const shallow = (value: unknown, left = 20): boolean => !value || typeof value !== "object" || (left > 0 && Object.values(value).every((item) => shallow(item, left - 1)));

/** The records in what was kept or sent; anything else in it is left out. */
export function readRecords(raw: unknown): Record<string, SettingRecord> {
  // Without a prototype: a name is only ever a name.
  const recs: Record<string, SettingRecord> = Object.create(null);
  if (!raw || typeof raw !== "object") return recs;
  let left = MOST_NAMES;
  for (const [name, rec] of Object.entries(raw)) {
    if (!NAME.test(name) || !Array.isArray(rec) || rec.length !== 2 || rec[0] === undefined || !Number.isSafeInteger(rec[1]) || rec[1] < 1 || rec[1] > 8.64e15) continue;
    if (!shallow(rec[0]) || JSON.stringify(rec[0]).length > MOST_LETTERS || left-- <= 0) continue;
    recs[name] = [rec[0], rec[1]];
  }
  return recs;
}

export function readShared(vaultKey: string | null): SharedSettings {
  const saved = readObject(sharedKey(vaultKey));
  return {
    recs: readRecords(saved?.recs),
    ...(saved?.settled === true ? { settled: true as const } : {}),
    ...(Number.isSafeInteger(saved?.since) ? { since: saved!.since as number } : {}),
    ...(Array.isArray(saved?.vaults) ? { vaults: saved.vaults.filter((item): item is string => typeof item === "string") } : {}),
  };
}
export function writeShared(vaultKey: string | null, state: SharedSettings) {
  try { localStorage.setItem(sharedKey(vaultKey), JSON.stringify(state)); } catch { /* storage full or blocked: tried again with the next change */ }
}

function note(change: Partial<AllSettings>) {
  if (ownSettingsHere()) return;
  const names = Object.keys(change) as (keyof AllSettings)[];
  for (const [where, key] of [["all", null], ["notebook", vault]] as const) {
    const mine = names.filter((name) => TRAVELS[name] === where);
    if (!mine.length || (where === "notebook" && key === null)) continue;
    const state = readShared(key);
    for (const name of mine) state.recs[name] = [change[name], Math.max(Date.now(), (state.recs[name]?.[1] ?? 0) + 1)];
    writeShared(key, state);
  }
}

/** "Use own settings on this device": nothing is sent and nothing taken over. */
export function ownSettingsHere(): boolean {
  try { return localStorage.getItem(OWN) === "1"; } catch { return false; }
}
export function setOwnSettingsHere(own: boolean) {
  try { if (own) localStorage.setItem(OWN, "1"); else localStorage.removeItem(OWN); } catch { return; }
  announceSettings();
}

/** Whether another of the user's devices has, or could have, the same settings. */
export const hasOwnDevices = (): boolean => (readShared(null).vaults?.length ?? 0) > 0;

/** A notebook that is no longer on this device connects it with no other. */
export function leaveShared(vaultKey: string) {
  const { recs, settled, since, vaults } = readShared(null);
  if (vaults?.includes(vaultKey)) {
    const left = vaults.filter((item) => item !== vaultKey);
    // On its own again: with the next device it starts as a new one.
    writeShared(null, left.length ? { recs, settled, since, vaults: left } : { recs });
  }
  const notebook = readShared(vaultKey);
  if (notebook.settled || notebook.since) writeShared(vaultKey, { recs: notebook.recs });
}
