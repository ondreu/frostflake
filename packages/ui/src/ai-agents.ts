// The user's agents and their conversations, read from the vault. Messages
// are files that sync like notes, so an agent on another device answers when
// they reach it and its reply comes back the same way.
import { newId } from "./id.ts";
import {
  AGENTS_FOLDER, CHATS_FOLDER, DEVICES_FOLDER, LIVE_FOLDER, MAX_EVENT_TEXT, SWITCHES_FOLDER, eventId, eventPath, eventText, isMessage, parseCard, parseDevice,
  parseEvent, parseLive, parseSwitch, splitEventPath, stateOf,
  type AgentCard, type AgentEvent, type AgentLive, type AgentState, type AgentSwitch, type DeviceFile,
} from "./ai-files.ts";
import { askToBeKnown, signMessage, thisDevice } from "./agent-device.ts";
import type { NoteHost } from "./host.ts";
import { t } from "./i18n.ts";

export type AgentChat = {
  id: string; agent: string; title: string; events: AgentEvent[];
  state: AgentState; message: AgentEvent; updated: number;
};
/** An agent with what other devices took away from it. */
export type OutsideAgent = AgentCard & { switch: AgentSwitch };
export type AgentsView = {
  cards: OutsideAgent[]; chats: AgentChat[]; loaded: boolean;
  /** What agents are writing now. */
  live: AgentLive[];
  /** Devices that asked to write to agents, by ID. */
  devices: (DeviceFile & { id: string })[];
  /** This device's ID on the agents' cards; empty where it can keep no key. */
  me: string;
};

export const NO_AGENTS: AgentsView = { cards: [], chats: [], loaded: false, live: [], devices: [], me: "" };
const ALL_ON: AgentSwitch = { off: false, manual: false, gone: false };
/** An agent answers within its 15-minute sign of life; a little more, for clocks and sync. */
const HERE = 20 * 60_000;
const OPEN: readonly AgentState[] = ["waiting", "working"];

type Watch = { view: AgentsView; events: Map<string, AgentEvent | null>; listeners: Set<() => void>; timer?: ReturnType<typeof setTimeout>; reading?: Promise<void>; again?: boolean; stop?: () => void };
const watches = new WeakMap<NoteHost, Watch>();

function watchOf(host: NoteHost): Watch {
  let watch = watches.get(host);
  if (!watch) watches.set(host, watch = { view: NO_AGENTS, events: new Map(), listeners: new Set() });
  return watch;
}

const oneLine = (text: string) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > 60 ? `${line.slice(0, 57)}…` : line; };

export function chatsFrom(events: Iterable<{ chat: string; event: AgentEvent }>): AgentChat[] {
  const byChat = new Map<string, AgentEvent[]>();
  for (const { chat, event } of events) byChat.set(chat, [...byChat.get(chat) ?? [], event]);
  return [...byChat].flatMap(([id, list]) => {
    list.sort((a, b) => a.id < b.id ? -1 : 1);
    const now = stateOf(list);
    const first = list.find(isMessage);
    if (!now || !first) return [];
    return [{ id, agent: now.message.agent, title: oneLine(first.text), events: threadOrder(list), state: now.state, message: now.message,
      updated: Math.max(...list.map((event) => event.at)) }];
  }).sort((a, b) => b.updated - a.updated);
}

/** Each answer right after the message it answers, whatever the two clocks said. */
export function threadOrder(events: readonly AgentEvent[]): AgentEvent[] {
  const messages = events.filter(isMessage);
  const known = new Set(messages.map((event) => event.id));
  return [...events.filter((event) => !isMessage(event) && !known.has(event.re ?? "")),
    ...messages.flatMap((message) => [message, ...events.filter((event) => !isMessage(event) && event.re === message.id)])];
}

/** Reads what is new. Events never change, so each file is read once. */
export function refreshAgents(host: NoteHost): Promise<void> {
  const files = host.aiFiles;
  const watch = watchOf(host);
  if (!files) return Promise.resolve();
  if (watch.reading) { watch.again = true; return watch.reading; }
  watch.reading = (async () => {
    try {
      do {
        watch.again = false;
        const small = [AGENTS_FOLDER, SWITCHES_FOLDER, LIVE_FOLDER, DEVICES_FOLDER];
        const [chatPaths, ...lists] = await Promise.all([CHATS_FOLDER, ...small].map((folder) => files.list(folder)));
        const paths = lists.flat();
        const fresh = chatPaths.filter((path) => !watch.events.has(path));
        const [texts, events, device] = await Promise.all([files.read(paths), files.read(fresh),
          // Without an agent there is nothing to sign, and no key is made.
          lists[0].length ? thisDevice() : null]);
        const there = new Set(chatPaths);
        for (const path of [...watch.events.keys()]) if (!there.has(path)) watch.events.delete(path);
        fresh.forEach((path, index) => {
          const file = events[index];
          // Not readable yet (still downloading): look again next time.
          if (file) watch.events.set(path, parseEvent(splitEventPath(path)!.id, file.text));
        });
        const inFolder = (folder: string) => paths.flatMap((path, index) => path.startsWith(`${folder}/`)
          ? [{ path, name: path.slice(folder.length + 1, -5), text: texts[index]?.text ?? null }] : []);
        const switches = new Map(inFolder(SWITCHES_FOLDER).map((file) => [file.name, parseSwitch(file.text ?? "")]));
        const view: AgentsView = {
          loaded: true, me: device?.id ?? "",
          cards: inFolder(AGENTS_FOLDER).flatMap((file) => {
            const card = file.text === null ? null : parseCard(file.path, file.text);
            const taken = switches.get(file.name) ?? ALL_ON;
            return card && !taken.gone ? [{ ...card, switch: taken }] : [];
          }),
          live: inFolder(LIVE_FOLDER).flatMap((file) => { const live = parseLive(file.text ?? ""); return live ? [live] : []; }),
          devices: inFolder(DEVICES_FOLDER).flatMap((file) => { const known = parseDevice(file.text ?? ""); return known ? [{ ...known, id: file.name }] : []; }),
          chats: chatsFrom([...watch.events].flatMap(([path, event]) => event ? [{ chat: splitEventPath(path)!.chat, event }] : [])),
        };
        const print = ({ chats, ...rest }: AgentsView) => JSON.stringify([rest, chats.map((chat) => [chat.id, chat.events.length, chat.state])]);
        if (!watch.view.loaded || print(view) !== print(watch.view)) {
          watch.view = view;
          watch.listeners.forEach((listener) => listener());
        }
      } while (watch.again);
    } catch { /* the vault is closing or busy: the next look tries again */ }
    finally { watch.reading = undefined; lookLater(host); }
  })();
  return watch.reading;
}

export const agentsView = (host: NoteHost): AgentsView => watches.get(host)?.view ?? NO_AGENTS;

/** How soon to look again: often while an answer comes, now and then otherwise. */
function pause(view: AgentsView): number {
  const open = view.chats.filter((chat) => OPEN.includes(chat.state));
  // With an agent, another device may ask or write at any time.
  if (!open.length) return view.cards.length ? 8_000 : 30_000;
  return open.some((chat) => Date.now() - chat.updated < 10 * 60_000) ? 1_500 : 5_000;
}

/** Every look sets the next one, so a message sent meanwhile does not wait out a quiet time. */
function lookLater(host: NoteHost) {
  const watch = watchOf(host);
  clearTimeout(watch.timer);
  if (watch.listeners.size) watch.timer = setTimeout(() => { if (hidden()) lookLater(host); else void refreshAgents(host); }, pause(watch.view));
}
const hidden = () => globalThis.document?.visibilityState === "hidden";

/** Follows the agents while anyone looks. */
export function subscribeAgents(host: NoteHost, listener: () => void): () => void {
  const watch = watchOf(host);
  watch.listeners.add(listener);
  if (watch.listeners.size === 1 && host.aiFiles) {
    void refreshAgents(host);
    // Coming back to the app shows what arrived meanwhile.
    const back = () => { if (!hidden()) void refreshAgents(host); };
    globalThis.document?.addEventListener("visibilitychange", back);
    watch.stop = () => globalThis.document?.removeEventListener("visibilitychange", back);
  }
  return () => {
    watch.listeners.delete(listener);
    if (!watch.listeners.size) { clearTimeout(watch.timer); watch.stop?.(); }
  };
}

const random = () => newId().toLowerCase().replace(/[^a-z0-9]/g, "").slice(-10);

async function post(host: NoteHost, chat: string, event: Omit<AgentEvent, "id" | "v" | "at">, to = ""): Promise<void> {
  if (!host.aiFiles) throw new Error("This vault cannot keep agent conversations.");
  if (new TextEncoder().encode(event.text).length > MAX_EVENT_TEXT) throw new Error("The message is too long to send.");
  const at = Date.now();
  const id = eventId(at, random());
  const whole = await signMessage(chat, { id, v: 1, at, ...event }, to);
  await host.aiFiles.write(eventPath(chat, id), eventText(whole), null);
  await refreshAgents(host);
}

/** Leaves a message for an agent, and returns its conversation. */
export async function askAgent(host: NoteHost, agent: string, text: string, options: { chat?: string; note?: { path: string; source: string } | null } = {}): Promise<string> {
  const chat = options.chat ?? eventId(Date.now(), random());
  if (!agentsView(host).loaded) await refreshAgents(host);
  const { cards, me } = agentsView(host);
  const card = cards.find((item) => item.name === agent);
  const why = card ? cutOff(card) : null;
  if (why) throw new Error(why);
  await post(host, chat, { from: "user", agent, text: text.trim(), ...(options.note ? { note: options.note } : {}) }, card?.runner);
  // The devices list shows who writes to agents; one its computer does not know yet is asked about on a known one.
  if (card && me && card.starts !== "never" && !agentsView(host).devices.some((device) => device.id === me)) { await askToBeKnown(host); await refreshAgents(host); }
  return chat;
}

/** Asks the agent to stop working on the conversation's last request. */
export function stopAgent(host: NoteHost, chat: AgentChat): Promise<void> {
  return post(host, chat.id, { from: "user", agent: chat.agent, text: "", re: chat.message.id, stop: true });
}

/** The latest text an agent wrote about the last request. */
export function latestWord(chat: AgentChat): string {
  return chat.events.filter((event) => event.from === "agent" && event.re === chat.message.id && event.text).at(-1)?.text ?? "";
}

const agoText = (at: number, now: number) => {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  return minutes < 1 ? t("agents.ago.now", "just now") : minutes < 60 ? t("agents.ago.minutes", "{count} min ago", { count: String(minutes) })
    : minutes < 48 * 60 ? t("agents.ago.hours", "{count} h ago", { count: String(Math.round(minutes / 60)) }) : t("agents.ago.days", "{count} days ago", { count: String(Math.round(minutes / 1440)) });
};

/** Text and whether the agent answers now: "Here 2 min ago". */
export function seenText(card: Pick<AgentCard, "seen"> & Partial<AgentCard> | undefined, now = Date.now()): { here: boolean; text: string } {
  if (!card?.seen) return { here: false, text: t("agents.seen.never", "Not here yet") };
  return { here: !card.closed && now - card.seen < HERE, text: t("agents.seen", "Here {ago}", { ago: agoText(card.seen, now) }) };
}

/** "Hermes, NAS", or the name alone. */
export function agentTitle(card: Pick<AgentCard, "label" | "place"> | undefined, name: string): string {
  const label = card?.label || name;
  return card?.place ? `${label}, ${card.place}` : label;
}

/** What this computer is called, where a helper beside the app starts the agents (a Flatpak). */
let helper: string | null = null;
export const setHelperPlace = (place: string | null): void => { helper = place; };

const placeOf = (card: AgentCard) => card.place || t("agents.itsDevice", "its device");

/** Why an agent gets no messages at all, or null. */
export function cutOff(card: OutsideAgent): string | null {
  const name = card.label || card.name;
  if (card.off) return t("agents.offThere", "{name} is cut off on {place}. Let it back in there, in Settings → AI.", { name, place: placeOf(card) });
  if (card.switch.off) return t("agents.off", "{name} is cut off. The switch in Settings → AI lets it back.", { name });
  if (card.starts === "never" && !card.write) return t("agents.cannotAnswer", "{name} may only read this vault and nothing starts it, so it cannot answer here.", { name });
  return null;
}

/** What stands in the way of an answer now. `ask`: this device has to be allowed first. */
export type Hold = { kind: "ask" | "key" | "manual" | "away" | "slow"; text: string };

/**
 * Why an agent does not answer by itself right now, or null when it should.
 * `since`: how long a message waits already, in ms.
 */
export function holdOf(card: OutsideAgent, me: string, since = 0, now = Date.now()): Hold | null {
  const name = card.label || card.name, place = placeOf(card);
  if (card.starts !== "on" || card.switch.manual) return { kind: "manual", text: card.starts === "never"
    ? t("agents.hold.never", "{place} cannot start {name} by itself. Open it there and tell it to look at its messages from Frostflake.", { name, place })
    : t("agents.hold.manual", "{name} does not start by itself: that is off in Settings → AI. Turn it on, or open it on {place} and tell it to look at its messages from Frostflake.", { name, place }) };
  if (!me) return { kind: "key", text: t("agents.hold.key", "This page can keep no key to sign your message with, so {place} does not start {name} for it. Write from the app, or from a browser that keeps this vault and is opened over https.", { name, place }) };
  if (!card.knows.includes(me)) return { kind: "ask", text: card.knows.length
    ? t("agents.hold.ask", "{place} does not know this device yet, so it does not start {name} for it. Open Frostflake on a device you already use with {name} and allow this one.", { name, place })
    : t("agents.hold.nobody", "{place} does not know any of your devices yet. Connect {name} again with the instruction from this device: Settings → AI.", { name, place }) };
  const seen = seenText(card, now);
  if ((card.closed || !seen.here) && helper !== null && card.place === helper) return { kind: "away", text: t("agents.hold.helper", "The helper that starts {name} on this computer is not running. It starts when you log in; if that does not help, connect {name} again in Settings → AI.", { name }) };
  if (card.closed) return { kind: "away", text: t("agents.hold.closed", "Frostflake is closed on {place}. {name} starts when it is open there again.", { name, place }) };
  if (!seen.here) return { kind: "away", text: t("agents.hold.away", "{place} looks switched off or offline. It was last here {ago}. {name} starts when it is back.", { name, place, ago: agoText(card.seen, now) }) };
  if (since > SLOW) return { kind: "slow", text: t("agents.hold.slow", "{place} has not picked this up yet. It may be switched off or offline, or busy with another message.", { place }) };
  return null;
}
/** A message that nobody took for this long needs a word about it. */
const SLOW = 90_000;

/** Changes what other devices may take away from an agent. */
export async function switchAgent(host: NoteHost, name: string, patch: Partial<AgentSwitch>): Promise<void> {
  const files = host.aiFiles!;
  const path = `${SWITCHES_FOLDER}/${name}.json`;
  const [file] = await files.read([path]);
  const next = { ...(file ? parseSwitch(file.text) : ALL_ON), ...patch };
  await files.write(path, `${JSON.stringify({ v: 1, ...next })}\n`, file?.revision ?? null);
  await refreshAgents(host);
}

/** Devices that ask to write to agents, for a device whose word counts. */
export function askingDevices({ cards, devices, me }: AgentsView): AgentsView["devices"] {
  const mine = cards.filter((card) => card.knows.includes(me));
  return !me || !mine.length ? [] : devices.filter((device) => device.id !== me && !device.off && !device.by && mine.some((card) => !card.knows.includes(device.id)));
}

/** The conversation a note's `/agent job` line started: the newest with exactly that text, from this note first. */
export function jobFor(chats: readonly AgentChat[], path: string, name: string, job: string): AgentChat | null {
  const same = chats.filter((chat) => { const first = chat.events.find(isMessage); return first?.agent === name && first.text === job && first.note; });
  return same.find((chat) => chat.events.find(isMessage)?.note?.path === path) ?? same[0] ?? null;
}
