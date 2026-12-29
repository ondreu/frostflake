// Between the user's own devices: the settings, the AI setup with its keys,
// and the chats of this vault. They go straight from device to device inside the mesh's
// encrypted connection (`pkm_mesh::private`), only when both devices say that
// the other one is their user's own, and never into the vault, whose files and
// log every member of the group gets. Each device keeps the keys in its own
// secure store (`ai-config.ts`).
import { chatRecords, chatsMark, subscribeChat, takeChatRecord } from "./ai-chat-store.ts";
import type { DeviceMap } from "./devices.ts";
import { OwnAi } from "./own-ai.ts";
import { OwnSettings } from "./own-settings.ts";
import { hearOwn, ownMembers, ownText, readOwnList, setOwnView, subscribeOwn } from "./own-devices.ts";
import { subscribeSettings } from "./settings-store.ts";

export interface OwnSyncHost {
  /** The group's devices, or null while this vault has no group or another window runs its device. */
  devices(): Promise<DeviceMap | null>;
  /** Which members are the user's own, by fingerprint, and what changed for them: names and texts. */
  put(own: string[], changed: [name: string, text: string][]): Promise<void>;
  /** What they sent, whether each calls this device its user's own, and how many texts of this one are held for them. */
  take(): Promise<{ records: [device: string, texts: [name: string, text: string][]][]; says: Record<string, boolean>; held: number } | null>;
}

const EVERY_MS = 3000;
const OWN = "own", CHAT = "chat:";
/** As in `pkm_mesh::private`: a longer one is not taken. */
const MOST_BYTES = 2 * 1024 * 1024;
const fits = (name: string, text: string) => new TextEncoder().encode(name).length <= 200 && (text.length < MOST_BYTES / 3 || new TextEncoder().encode(text).length <= MOST_BYTES);

/** False: it waits, as its chat is being answered. One that cannot be taken is left out, and the others go on. */
function takeChat(vault: string, text: string): boolean {
  try { return takeChatRecord(vault, text); } catch { return true; }
}

/** One vault's exchange with the user's own devices. */
export class OwnSync {
  /** What the mesh was given, by name. */
  private told = new Map<string, string>();
  private ai: OwnAi | null = null;
  private readonly settings: OwnSettings;
  /** Chats that were being answered when they came. */
  private waiting: [string, string][] = [];
  private chats: { mark: unknown; records: Map<string, string>; tooLong: number } | null = null;
  private own = "";
  private readonly host: OwnSyncHost;
  private readonly vault: string;
  constructor(host: OwnSyncHost, vault: string) { this.host = host; this.vault = vault; this.settings = new OwnSettings(vault); }

  async round(): Promise<void> {
    const map = await this.host.devices();
    const taken = map && await this.host.take();
    if (!map || !taken) {
      // Whoever runs the device next starts with nothing told.
      this.told.clear();
      this.ai = null;
      return;
    }
    // The device started again and holds nothing any more.
    if (taken.held !== this.told.size) this.told.clear();
    const mine = () => new Set(ownMembers(map).map((device) => device.fingerprint));
    const from = mine();
    // Said "not mine" since it was sent: it does not count.
    const inbox = taken.records.filter(([device]) => from.has(device)).flatMap(([, texts]) => texts);
    for (const [name, text] of inbox) if (name === OWN) hearOwn(map, text);
    const own = [...mine()].sort();
    const settings = this.settings.round(map, own, taken.records.filter(([device]) => own.includes(device)));
    let tooLong = 0;
    if (own.length) {
      const now = new Map([[OWN, ownText(map)], ...settings]);
      const name = (device: string) => map.devices.find((item) => item.fingerprint === device)?.name ?? "";
      if (!this.ai) {
        const ai = new OwnAi(map.devices.find((item) => item.status === "this")?.fingerprint ?? "", name);
        await ai.open();
        this.ai = ai;
      }
      for (const [id, text] of await this.ai.round(inbox.filter(([id]) => id.startsWith("ai:")))) now.set(id, text);
      this.waiting = [...this.waiting, ...inbox.filter(([id]) => id.startsWith(CHAT))].filter(([, text]) => !takeChat(this.vault, text));
      const mark = chatsMark(this.vault);
      if (!this.chats || this.chats.mark !== mark) this.chats = { mark, ...chatRecords(this.vault) };
      for (const [id, text] of this.chats.records) now.set(CHAT + id, text);
      tooLong = this.chats.tooLong;
      const changed = [...now].filter(([id, text]) => this.told.get(id) !== text && fits(id, text));
      if (changed.length || this.own !== own.join() || !this.told.size) {
        await this.host.put(own, changed);
        for (const [id, text] of changed) this.told.set(id, text);
      }
    } else if (this.own) await this.host.put([], []);
    this.own = own.join();
    setOwnView({ map, says: taken.says, tooLong });
  }
}

/** Runs while the vault is open; `vault` is the key its chats are kept under. */
export function watchOwnDevices(host: OwnSyncHost, vault: string): () => void {
  const sync = new OwnSync(host, vault);
  let over = false, timer = 0, busy = false, again = false;
  const look = async () => {
    if (over) return;
    if (busy) { again = true; return; }
    busy = true;
    window.clearTimeout(timer);
    // A failure here is one of the mesh, which its own status shows; nothing of it is logged.
    try { await alone(vault, () => over ? Promise.resolve() : sync.round()); } catch { /* the next round tries again */ }
    busy = false;
    if (!over) timer = window.setTimeout(() => void look(), again ? 0 : EVERY_MS);
    again = false;
  };
  const stops = [subscribeOwn(() => { if (JSON.stringify(readOwnList()) !== said) { said = JSON.stringify(readOwnList()); void look(); } })];
  let said = JSON.stringify(readOwnList());
  // A chat that was answered or deleted goes out at once.
  let mark = chatsMark(vault);
  stops.push(subscribeChat(() => { const now = chatsMark(vault); if (now !== mark) { mark = now; if (!(now as { running: boolean }).running) void look(); } }));
  // So does a changed setting, once the user has stopped typing or dragging it.
  let soon = 0;
  stops.push(subscribeSettings(() => { window.clearTimeout(soon); soon = window.setTimeout(() => void look(), 600); }));
  void look();
  return () => { over = true; window.clearTimeout(timer); window.clearTimeout(soon); stops.forEach((stop) => stop()); setOwnView({ map: null, says: {}, tooLong: 0 }); };
}

/** One window at a time: they share the settings and the chats. */
function alone(vault: string, run: () => Promise<void>): Promise<void> {
  if (!navigator.locks) return run();
  return navigator.locks.request(`pkm-own-sync:${vault}`, { ifAvailable: true }, (lock) => lock ? run() : undefined) as unknown as Promise<void>;
}
