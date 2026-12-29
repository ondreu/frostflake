// The settings as the user's own devices tell them each other (`own-sync.ts`).
// Each setting has the time it was set, and the newest counts on all of them,
// whoever was offline meanwhile. Folders go only to the devices of their
// notebook. A device that joins takes over what is there; until it has heard
// that, it sends nothing. A setting or a value this version does not know is
// kept and passed on.
import { canonical } from "./ai-chat-merge.ts";
import { dateChoices } from "./date-format.ts";
import type { DeviceMap } from "./devices.ts";
import {
  announceSettings, DEFAULT_SETTINGS, leaveShared, ownSettingsHere, readLineMode, readPhoneHome, readRecords, readSettings, readShared, saveSettings, TRAVELS, writeShared,
  type AllSettings, type HomeStart, type SettingRecord, type SharedSettings,
} from "./settings-store.ts";
import { GROUPS, SORTS } from "./tasks-model.ts";
import { ACCENTS, CANVASES, HEX, THEMES } from "./theme.ts";

type Name = keyof AllSettings;
/** The records of all notebooks, and those of this one. */
const EVERYWHERE = "settings", HERE = "settings:notebook";

const DEFAULTS: AllSettings = { ...DEFAULT_SETTINGS, lineMode: "readable" };
const one = (...values: unknown[]) => (value: unknown) => values.includes(value);
const yes = one(true, false);
const whole = (least: number, most: number) => (value: unknown) => Number.isInteger(value) && (value as number) >= least && (value as number) <= most;
const line = (value: unknown) => typeof value === "string" && value.length <= 1000 && !/\p{Cc}/u.test(value);
const scheme = (...more: string[]) => one(...more, ...THEMES.map(({ id }) => id));
const color = (known: { id: string }[]) => (value: unknown) => one("theme", ...known.map(({ id }) => id))(value) || (typeof value === "string" && HEX.test(value));
const place = one("side", "below", "hidden"), room = one("tight", "normal", "loose");
/** What this version can use. */
const USABLE: Record<Name, (value: unknown) => boolean> = {
  mode: one("system", "light", "dark"), theme: scheme("default"), lightTheme: scheme("", "default"), darkTheme: scheme("", "default"),
  accent: color(ACCENTS), canvas: color(CANVASES), shadows: yes, density: one("comfortable", "compact"),
  welcomeSnow: yes, home: one("hearth", "quick"), hearthAmbient: yes, relativeDates: yes,
  shortDate: (value) => dateChoices("short").includes(value as string), longDate: (value) => dateChoices("long").includes(value as string),
  bodySize: one(14, 15, 16, 18), lineWidth: whole(560, 960), noteFont: one("sans", "serif", "mono"), lineSpacing: room, blockSpacing: room,
  caretBlink: one("off", "soft", "sharp"), caretMotion: one("instant", "smooth", "slow"), spellcheck: yes,
  propertyPlacement: place, objectProperties: place, canvasWheel: one("scroll", "zoom"), loadRemote: yes,
  cardSites: (value) => Array.isArray(value) && value.length <= 200 && value.every(line),
  inboxEnabled: yes, inboxProcessing: one("flag", "replace", "move", "archive"), dailyOutliner: yes, dailyCarryOver: yes,
  tasksView: one("list", "board", "matrix"), tasksGroup: one(...GROUPS.map(({ id }) => id)), tasksSort: one(...SORTS.map(({ id }) => id)),
  tasksCompletedInList: yes, tasksUrgencyDays: whole(0, 365), newTasks: one("line", "object"),
  attachmentFolder: line, excalidrawFolder: line, inboxFolder: line, dailyFolder: line, dailyFormat: line, dailyTemplate: line, lineMode: one("readable", "full"),
  uiSize: () => false, reduceMotion: () => false,
};

const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
/** The newest counts; of two at once, every device picks the same. */
const later = (a: SettingRecord, b: SettingRecord) => a[1] !== b[1] ? a[1] > b[1] : canonical(a[0]) > canonical(b[0]);

function merge(into: Record<string, SettingRecord>, from: Record<string, SettingRecord>) {
  for (const [name, rec] of Object.entries(from)) if (!into[name] || later(rec, into[name])) into[name] = rec;
}

/** `waits`: it has nothing to give yet; `over`: the members that came in through it; `own`: it keeps settings of its own. */
type Said = { recs: Record<string, SettingRecord> } | { waits: string; over: string[]; own: boolean };
function readSaid(raw: string): Said | null {
  let said: Record<string, unknown> | null;
  try { said = JSON.parse(raw); } catch { return null; }
  if (!said || typeof said !== "object") return null;
  if (said.recs && typeof said.recs === "object" && !Array.isArray(said.recs)) return { recs: readRecords(said.recs) };
  return typeof said.waits === "string" && Array.isArray(said.over) ? { waits: said.waits, over: said.over.filter((item) => typeof item === "string"), own: said.own === true } : null;
}

/** The members that came in through this device. The map leaves them out of every list (`pkm_mesh::map`), so they are told by the name of the one
 *  that let them in, unless that may be another of the same name. */
function cameThrough(map: DeviceMap): string[] {
  const me = map.devices.find((device) => device.status === "this"), members = map.devices.filter((device) => device.status === "member");
  if (!me || map.devices.some((device) => device.status === "removed" && device.name === me.name)) return [];
  const direct = members.filter((device) => device.added_by === me.name && !members.some((other) => other.added.includes(device.fingerprint)));
  return [...new Set(direct.flatMap((device) => [device.fingerprint, ...device.added]))].sort();
}

/** How long a device waits for the one that was there first before it settles with another that waits, too. */
const PATIENCE_MS = 60_000;

/** One of the two sets: that of all notebooks (`vault` null), or that of the open one. */
class SettingsSet {
  /** The other devices that wait as well. */
  private readonly waiting = new Map<string, { over: string[]; own: boolean }>();
  private readonly vault: string | null;
  private readonly open: string;
  constructor(vault: string | null, open: string) { this.vault = vault; this.open = open; }

  private names = () => (Object.keys(TRAVELS) as Name[]).filter((name) => TRAVELS[name] === (this.vault === null ? "all" : "notebook"));

  /** Whether the settings of this device are the ones the others start with. */
  private first(me: string, over: string[], own: string[], since: number): boolean {
    if (own.every((device) => over.includes(device))) return true;
    // The one that was there first is off or has an older app.
    const others = [...this.waiting].filter(([device, said]) => own.includes(device) && !said.own);
    return others.length > 0 && Date.now() - since > PATIENCE_MS
      && others.every(([device, said]) => over.includes(device) || (!said.over.includes(me) && me < device));
  }

  round(map: DeviceMap, own: string[], inbox: [device: string, text: string][]): string {
    const me = map.devices.find((device) => device.status === "this")?.fingerprint ?? "", over = cameThrough(map);
    const state = readShared(this.vault), before = canonical(state);
    if (this.vault === null && !state.vaults?.includes(this.open)) state.vaults = [...state.vaults ?? [], this.open];
    const heard: Record<string, SettingRecord>[] = [];
    for (const [device, text] of inbox) {
      const said = readSaid(text);
      if (said && "recs" in said) { heard.push(said.recs); this.waiting.delete(device); }
      else if (said) this.waiting.set(device, said);
    }
    if (!state.settled) {
      state.since ??= Date.now();
      if (heard.length) {
        // A new device: what is there counts, and here only what was changed since it joined.
        const { since } = state, known = this.names(), there = known.filter((name) => heard.some((recs) => name in recs));
        const chosen = ownSettingsHere() ? [] : known.filter((name) => {
          const value = this.inUse(name);
          return value !== undefined && !heard.some((recs) => name in recs && same(recs[name][0], value));
        });
        // Unless it is the one that was set up, and a newer one made the group: then its choices fill in what is not chosen there.
        const fills = chosen.length >= there.length ? chosen.filter((name) => !there.includes(name)) : [];
        const mine = fills.map((name): [string, SettingRecord] => [name, [this.inUse(name), state.recs[name]?.[1] ?? 1]]);
        state.recs = readRecords(Object.fromEntries([...mine, ...Object.entries(state.recs).filter(([name, rec]) => rec[1] > since || !(known as string[]).includes(name))]));
        this.settle(state);
      } else if (!ownSettingsHere() && this.first(me, over, own, state.since)) {
        this.begin(state);
        this.settle(state);
      }
    }
    for (const recs of heard) merge(state.recs, recs);
    if (canonical(state) !== before) writeShared(this.vault, state);
    if (!state.settled) return canonical({ waits: me, over, own: ownSettingsHere() });
    if (!ownSettingsHere()) this.use(state);
    return canonical({ recs: state.recs });
  }

  private settle(state: SharedSettings) { state.settled = true; delete state.since; }

  /** What is in use here: undefined for the default, which nobody has to be told. */
  private inUse(name: Name): unknown {
    if (name === "lineMode") return readLineMode(this.open) === "full" ? "full" : undefined;
    const value = readSettings({}, this.open)[name];
    // The phone's home page has a default of its own.
    if (name === "home") return value !== DEFAULTS.home ? value : readPhoneHome() === "hearth" ? "hearth" : undefined;
    return same(value, DEFAULTS[name]) ? undefined : value;
  }

  /** The first device: its choices are what the others take over. One from before they were noted gives way to any that was. */
  private begin(state: SharedSettings) {
    for (const name of this.names()) {
      const rec = state.recs[name], value = this.inUse(name);
      if (rec && (!USABLE[name](rec[0]) || same(rec[0], value ?? DEFAULTS[name]))) continue;
      if (rec || value !== undefined) state.recs[name] = [value ?? DEFAULTS[name], rec ? rec[1] + 1 : 1];
    }
  }

  /** Puts in use what the records say: a value they do not have is the default, and one this version cannot use changes nothing. */
  private use(state: SharedSettings) {
    const now = { ...readSettings({}, this.open), lineMode: readLineMode(this.open) };
    const change: Partial<AllSettings> & { phoneHome?: HomeStart } = {};
    for (const name of this.names()) {
      const rec = state.recs[name];
      if (rec && !USABLE[name](rec[0])) continue;
      const value = rec ? rec[0] : DEFAULTS[name];
      if (!same(now[name], value)) Object.assign(change, { [name]: value });
      if (name === "home") { const phone = rec ? value as HomeStart : "quick"; if (readPhoneHome() !== phone) change.phoneHome = phone; }
    }
    if (Object.keys(change).length && saveSettings(change, {}, this.open)) announceSettings();
  }
}

export class OwnSettings {
  private readonly all: SettingsSet;
  private readonly notebook: SettingsSet;
  private readonly vault: string;
  constructor(vault: string) {
    this.vault = vault;
    this.all = new SettingsSet(null, vault);
    this.notebook = new SettingsSet(vault, vault);
  }

  /** `own`: the user's other devices in this group. Takes what they sent and returns what they should know now. */
  round(map: DeviceMap, own: string[], inbox: readonly (readonly [device: string, texts: readonly (readonly [name: string, text: string])[]])[]): Map<string, string> {
    if (!own.length) {
      // While the device still starts, who is a member is not certain.
      if (map.state === "running" || map.this_removed) this.leave();
      return new Map();
    }
    const sent = (wanted: string) => inbox.flatMap(([device, texts]) => texts.filter(([name]) => name === wanted).map(([, text]): [string, string] => [device, text]));
    return new Map([[EVERYWHERE, this.all.round(map, own, sent(EVERYWHERE))], [HERE, this.notebook.round(map, own, sent(HERE))]]);
  }

  private leave() {
    const connected = readShared(null).vaults?.includes(this.vault);
    leaveShared(this.vault);
    if (connected) announceSettings();
  }
}
