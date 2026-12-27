// One chat that went on in two places: what both hold, put together the same
// way wherever and in whatever order it is done. Every message of both stays.
// Also the form a chat takes on its way to the user's other devices
// (`own-sync.ts`).
import type { Conversation, Entry } from "./ai-chat-store.ts";
import { chartFrom } from "./ai-chart-model.ts";
import type { ChatTurn } from "./ai-providers.ts";

/** A chat without what counts on one device only: who said yes to what, and what can still be undone. */
export type SharedChat = Omit<Conversation, "consent" | "memory">;

/** JSON with its keys in order, so that equal things are equal texts. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => item === undefined ? "null" : canonical(item)).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : 1)
      .map(([name, item]) => `${JSON.stringify(name)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Of two texts of one thing: the longer one, else the later in the alphabet. */
const greater = (a: string, b: string) => a.length !== b.length ? a.length > b.length : a > b;

/** When an ID was made (`newId` in ai-chat-store.ts), or 0. */
export function timeIn(id: string): number {
  const time = parseInt(/-([0-9a-z]{7,10})-[0-9a-z]+(?:-[0-9a-z]+)?$/.exec(id)?.[1] ?? "", 36);
  return time > 1e12 && time < 1e14 ? time : 0;
}
const countIn = (id: string) => parseInt(/-[0-9a-z]{7,10}-([0-9a-z]+)(?:-[0-9a-z]+)?$/.exec(id)?.[1] ?? "0", 36) || 0;
const byAge = (a: Entry, b: Entry) => timeIn(a.id) - timeIn(b.id) || countIn(a.id) - countIn(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function sharedEntry(entry: Entry): Entry {
  if (entry.kind === "change") { const { canUndo: _, ...rest } = entry; return rest; }
  if (entry.kind === "assistant") { const { streaming: _, ...rest } = entry; return rest; }
  return entry;
}

/** A message to the model and everything that came back for it: these stay together. */
type Exchange = { at: number; key: string; turns: ChatTurn[] };
export function exchangesOf(turns: readonly ChatTurn[]): Exchange[] {
  const out: Exchange[] = [];
  for (const turn of turns) {
    if (turn.role === "user") out.push({ at: turn.at ?? 0, key: `${turn.at ?? 0} ${turn.text}`, turns: [turn] });
    else if (out.length) out.at(-1)!.turns.push(turn);
  }
  return out;
}
const byTime = (a: Exchange, b: Exchange) => a.at - b.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

export function sharedChat(conversation: Conversation): SharedChat {
  const { consent: _consent, memory: _memory, ...chat } = conversation;
  return { ...chat, entries: chat.entries.map(sharedEntry), turns: chat.turns.map((turn) => turn.role === "user" && turn.images
    ? { ...turn, images: turn.images.map(({ name, mime }) => ({ name, mime })) } : turn) };
}

function union<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): T[] | undefined {
  if (!a && !b) return undefined;
  const all = new Map([...a ?? [], ...b ?? []].map((item) => [canonical(item), item]));
  return [...all].sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0).map(([, item]) => item);
}

/** Both chats in one. Which is `a` and which `b` makes no difference, and merging again changes nothing. */
export function mergeChats(a: SharedChat, b: SharedChat): SharedChat {
  const entries = new Map(a.entries.map((entry) => [entry.id, entry]));
  for (const entry of b.entries) {
    const other = entries.get(entry.id);
    const rev = (entry.rev ?? 0) - (other?.rev ?? 0);
    if (!other || rev > 0 || (rev === 0 && greater(canonical(entry), canonical(other)))) entries.set(entry.id, entry);
  }
  const since = Math.max(a.since ?? 0, b.since ?? 0);
  const exchanges = new Map<string, Exchange>();
  for (const one of [...exchangesOf(a.turns), ...exchangesOf(b.turns)]) {
    if (one.at < since) continue;
    const other = exchanges.get(one.key);
    if (!other || greater(canonical(one.turns), canonical(other.turns))) exchanges.set(one.key, one);
  }
  // The name and the agent: as in the chat that was written to last.
  const head = (chat: SharedChat) => canonical([chat.title, chat.agent, chat.scope]);
  const last = a.updated > b.updated || (a.updated === b.updated && !greater(head(b), head(a))) ? a : b;
  const scope = last.scope ?? a.scope ?? b.scope;
  const shared = union(a.shared, b.shared), links = union(a.links, b.links);
  const at = addressOfBoth(a, b, since);
  return {
    id: a.id, title: last.title, updated: last.updated,
    entries: [...entries.values()].sort(byAge),
    turns: [...exchanges.values()].sort(byTime).flatMap((one) => one.turns),
    ...at, ...(since ? { since } : {}), ...(last.agent ? { agent: last.agent } : {}), ...(scope ? { scope } : {}),
    ...(shared ? { shared } : {}), ...(links ? { links } : {}),
  };
}

/**
 * The address all of the turns may go to without asking again: the one chosen
 * last, if whoever chose it had seen everything the other chat holds. Else
 * none, and the user is asked before the next message.
 */
function addressOfBoth(a: SharedChat, b: SharedChat, since: number): Pick<SharedChat, "address" | "addressAt"> {
  const at = (chat: SharedChat) => chat.addressAt ?? 0;
  const pick = (chat: SharedChat, address = chat.address) => address === undefined ? {} : { address, ...(at(chat) ? { addressAt: at(chat) } : {}) };
  if (a.address === b.address) return pick(at(a) >= at(b) ? a : b);
  if (a.address === undefined) return pick(b);
  if (b.address === undefined) return pick(a);
  const [later, earlier] = at(a) >= at(b) ? [a, b] : [b, a];
  if (at(a) === at(b)) return pick(later, "");
  const held = new Set(exchangesOf(later.turns).map((one) => one.key));
  return pick(later, exchangesOf(earlier.turns).every((one) => one.at < since || held.has(one.key)) ? later.address : "");
}

// ----- on the way to another device -----

/** The most one chat takes on its way, in characters. */
export const CHAT_LIMIT = 1_000_000;
/** The most of one text in it, tried from the first: a long chat keeps every message, the longest ones shortened. */
const TEXT_LIMITS = [200_000, 20_000, 2_000];
export const SHORTENED = "\n\n[The rest is only on the device this was written on.]";

function shortened<T>(value: T, limit: number): T {
  if (typeof value === "string") return (value.length > limit ? value.slice(0, limit - SHORTENED.length) + SHORTENED : value) as T;
  if (Array.isArray(value)) return value.map((item) => shortened(item, limit)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, shortened(item, limit)])) as T;
  return value;
}

/** The chat as one text for the user's other devices, or null when even its shortened messages are too long. */
export function chatText(chat: SharedChat): string | null {
  for (const limit of TEXT_LIMITS) {
    const entries = shortened(chat.entries, limit);
    const room = CHAT_LIMIT - canonical({ ...chat, entries, turns: [] }).length;
    if (room < 0) continue;
    // What the model is sent: the newest exchanges that fit.
    const turns: ChatTurn[][] = [];
    let used = 0;
    for (const one of exchangesOf(shortened(chat.turns, limit)).sort(byTime).reverse()) {
      used += canonical(one.turns).length + 1;
      if (used > room) break;
      turns.unshift(one.turns);
    }
    return canonical({ v: 1, chat: { ...chat, entries, turns: turns.flat() } });
  }
  return null;
}

/** A deleted chat, and the state it was deleted in: what was written elsewhere since stays. */
export const goneText = (id: string, gone: number) => canonical({ v: 1, id, gone });

const text = (value: unknown): value is string => typeof value === "string";
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const maybe = (value: unknown, is: (value: unknown) => boolean) => value === undefined || is(value);
const listOf = (value: unknown, is: (value: unknown) => boolean): value is unknown[] => Array.isArray(value) && value.every(is);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const item = (value: unknown) => record(value) && text(value.label) && listOf(value.paths, text) && count(value.size);

function entryIsWhole(value: unknown): boolean {
  if (!record(value) || !text(value.id) || !maybe(value.rev, count)) return false;
  switch (value.kind) {
    case "user": return text(value.text) && maybe(value.attached, text) && maybe(value.attachments, (list) => listOf(list, text)) && maybe(value.skill, text);
    case "assistant": case "error": return text(value.text);
    case "activity": return text(value.label) && listOf(value.paths, text) && maybe(value.links, (list) => listOf(list, (link) => record(link) && text(link.title) && text(link.url)));
    case "search": return text(value.query) && text(value.destination) && ["allowed", "declined"].includes(value.status as string);
    case "chart": return record(value.chart) && !!chartFrom(value.chart);
    case "artifact": return text(value.title) && text(value.source) && maybe(value.problem, text);
    case "change": return text(value.title) && record(value.preview) && text(value.preview.path) && text(value.preview.before) && text(value.preview.after)
      && ["applied", "declined", "undone", "failed"].includes(value.status as string) && maybe(value.note, text);
    case "share": return text(value.destination) && listOf(value.items, item) && ["sent", "withheld"].includes(value.status as string) && maybe(value.previous, text);
    default: return false;
  }
}
function turnIsWhole(value: unknown): boolean {
  if (!record(value)) return false;
  if (value.role === "user") return text(value.text) && maybe(value.at, count) && maybe(value.images, (list) => listOf(list, (image) => record(image) && text(image.name) && text(image.mime)));
  if (value.role === "assistant") return text(value.text) && maybe(value.toolCalls, (list) => listOf(list, (call) => record(call) && text(call.id) && text(call.name) && record(call.args)));
  return value.role === "tool" && text(value.callId) && text(value.name) && text(value.result);
}

export type ChatRecord = { id: string; gone: number } | { id: string; chat: SharedChat };
/** What another of the user's devices sent about a chat, or null when it cannot be used. */
export function readChatRecord(raw: string): ChatRecord | null {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!record(value) || value.v !== 1) return null;
  if (text(value.id) && count(value.gone)) return { id: value.id, gone: value.gone };
  const chat = value.chat;
  if (!record(chat) || !text(chat.id) || !text(chat.title) || !count(chat.updated) || !listOf(chat.entries, entryIsWhole) || !listOf(chat.turns, turnIsWhole)
    || !maybe(chat.address, text) || !maybe(chat.addressAt, count) || !maybe(chat.since, count) || !maybe(chat.agent, text)
    || !maybe(chat.links, (list) => listOf(list, text)) || !maybe(chat.shared, (list) => listOf(list, item))
    || !maybe(chat.scope, (scope) => record(scope) && text(scope.path) && text(scope.text))) return null;
  const { consent: _consent, memory: _memory, ...rest } = chat as unknown as Conversation;
  return { id: rest.id, chat: rest };
}
