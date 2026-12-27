// Which devices of a group are the user's own. A group knows devices, not
// people: a notebook may be shared with someone else, whose device is a
// member just the same. So the user says it for each device, and only between
// two devices that both say so do AI keys and chats go (`own-sync.ts`).
// Every device has a key of its own in each group, so its fingerprint is
// enough to tell it by.
import type { DeviceMap, MapDevice } from "./devices.ts";

const KEY = "pkm-own-devices";
const EVENT = "pkm-own-devices";
/** By fingerprint: the last answer, when it was given, and whether that was on this device. */
export type OwnList = Record<string, [own: boolean, at: number, here?: true]>;

export function readOwnList(raw: string | null | undefined = stored()): OwnList {
  try {
    const saved = JSON.parse(raw ?? "null");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    return Object.fromEntries(Object.entries(saved as OwnList).filter(([name, said]) => /^[0-9a-f]{16}$/.test(name)
      && Array.isArray(said) && (said.length === 2 || (said.length === 3 && said[2] === true)) && typeof said[0] === "boolean" && Number.isSafeInteger(said[1])));
  } catch { return {}; }
}
function stored(): string | null {
  try { return globalThis.localStorage?.getItem(KEY) ?? null; } catch { return null; }
}
function write(list: OwnList) {
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(list)); } catch { /* storage full or blocked: nothing is shared */ }
  globalThis.dispatchEvent?.(new Event(EVENT));
}

/** What the user said about a device; undefined while nobody has. */
export const isOwn = (fingerprint: string): boolean | undefined => readOwnList()[fingerprint]?.[0];

export function sayOwn(fingerprint: string, own: boolean) {
  const list = readOwnList();
  write({ ...list, [fingerprint]: [own, Math.max(Date.now(), (list[fingerprint]?.[1] ?? 0) + 1), true] });
}

const members = (map: DeviceMap): MapDevice[] => map.this_removed ? [] : map.devices.filter((device) => device.status === "member");
/** The members of this group that are the user's own, apart from this one. */
export const ownMembers = (map: DeviceMap): MapDevice[] => {
  const list = readOwnList();
  return members(map).filter((device) => list[device.fingerprint]?.[0]);
};

/** What was said about the devices of this group, for the user's others: they need not be asked again. */
export function ownText(map: DeviceMap): string {
  const list = readOwnList();
  const here = map.devices.map((device) => device.fingerprint).filter((name) => list[name]).sort();
  return JSON.stringify(Object.fromEntries(here.map((name) => [name, list[name].slice(0, 2)])));
}

/**
 * Takes what one of the user's own devices says: the later answer counts, and
 * of two at once the no. A no said on this device stays until it is changed
 * here: another device's clock may be ahead, and a wrong yes gives keys away.
 */
export function hearOwn(map: DeviceMap, raw: string) {
  const list = readOwnList(), heard = readOwnList(raw);
  // This group's devices only, and what others say about this one says nothing here.
  const known = new Set(members(map).map((device) => device.fingerprint));
  const news = Object.entries(heard).filter(([name, [own, at]]) => {
    const here = list[name];
    if (own && here && !here[0] && here[2]) return false;
    return known.has(name) && (!here || at > here[1] || (at === here[1] && here[0] && !own));
  });
  if (news.length) write({ ...list, ...Object.fromEntries(news.map(([name, [own, at]]) => [name, [own, at] as [boolean, number]])) });
}

export function subscribeOwn(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => { if (event.key === KEY || event.key === null) listener(); };
  globalThis.addEventListener?.(EVENT, listener);
  globalThis.addEventListener?.("storage", onStorage);
  return () => {
    globalThis.removeEventListener?.(EVENT, listener);
    globalThis.removeEventListener?.("storage", onStorage);
  };
}
export const ownMark = () => stored() ?? "";

// ----- what the other devices say, for the views -----

export type OwnView = { map: DeviceMap | null; /** By fingerprint: whether that device calls this one its user's, too. */ says: Record<string, boolean>; /** Chats too long to go to another device. */ tooLong: number };
let view: OwnView = { map: null, says: {}, tooLong: 0 };
export const ownView = () => view;
export function setOwnView(next: OwnView) {
  if (JSON.stringify([next.says, next.tooLong, next.map?.devices.map(({ fingerprint, name, status }) => [fingerprint, name, status])])
    === JSON.stringify([view.says, view.tooLong, view.map?.devices.map(({ fingerprint, name, status }) => [fingerprint, name, status])])) return;
  view = next;
  globalThis.dispatchEvent?.(new Event(EVENT));
}
