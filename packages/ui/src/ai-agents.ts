// The user's agents and their conversations, read from the vault. Messages
// are files that sync like notes, so an agent on another device answers when
// they reach it and its reply comes back the same way.
import { newId } from "./id.ts";
import {
  AGENTS_FOLDER, CHATS_FOLDER, MAX_EVENT_TEXT, eventId, eventPath, eventText, isMessage, parseCard, parseEvent, splitEventPath, stateOf,
  type AgentCard, type AgentEvent, type AgentState,
} from "./ai-files.ts";
import type { NoteHost } from "./host.ts";

export type AgentChat = {
  id: string; agent: string; title: string; events: AgentEvent[];
  state: AgentState; message: AgentEvent; updated: number;
};
export type AgentsView = { cards: AgentCard[]; chats: AgentChat[]; loaded: boolean };

const EMPTY: AgentsView = { cards: [], chats: [], loaded: false };
/** An agent answers within its 15-minute sign of life; a little more, for clocks and sync. */
const HERE = 20 * 60_000;
const OPEN: readonly AgentState[] = ["waiting", "working"];

type Watch = { view: AgentsView; events: Map<string, AgentEvent | null>; listeners: Set<() => void>; timer?: ReturnType<typeof setTimeout>; reading?: Promise<void>; again?: boolean };
const watches = new WeakMap<NoteHost, Watch>();

function watchOf(host: NoteHost): Watch {
  let watch = watches.get(host);
  if (!watch) watches.set(host, watch = { view: EMPTY, events: new Map(), listeners: new Set() });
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
        const [cardPaths, chatPaths] = await Promise.all([files.list(AGENTS_FOLDER), files.list(CHATS_FOLDER)]);
        const fresh = chatPaths.filter((path) => !watch.events.has(path));
        const [cards, events] = await Promise.all([files.read(cardPaths), files.read(fresh)]);
        const there = new Set(chatPaths);
        for (const path of [...watch.events.keys()]) if (!there.has(path)) watch.events.delete(path);
        fresh.forEach((path, index) => {
          const file = events[index];
          // Not readable yet (still downloading): look again next time.
          if (file) watch.events.set(path, parseEvent(splitEventPath(path)!.id, file.text));
        });
        const view: AgentsView = {
          loaded: true,
          cards: cardPaths.flatMap((path, index) => { const card = cards[index] && parseCard(path, cards[index]!.text); return card ? [card] : []; }),
          chats: chatsFrom([...watch.events].flatMap(([path, event]) => event ? [{ chat: splitEventPath(path)!.chat, event }] : [])),
        };
        if (JSON.stringify([view.cards, view.chats.map((chat) => [chat.id, chat.events.length, chat.state])])
          !== JSON.stringify([watch.view.cards, watch.view.chats.map((chat) => [chat.id, chat.events.length, chat.state])]) || !watch.view.loaded) {
          watch.view = view;
          watch.listeners.forEach((listener) => listener());
        }
      } while (watch.again);
    } catch { /* the vault is closing or busy: the next look tries again */ }
    finally { watch.reading = undefined; }
  })();
  return watch.reading;
}

export const agentsView = (host: NoteHost): AgentsView => watches.get(host)?.view ?? EMPTY;

/** Follows the agents while anyone looks: soon while an answer is due, now and then otherwise. */
export function subscribeAgents(host: NoteHost, listener: () => void): () => void {
  const watch = watchOf(host);
  watch.listeners.add(listener);
  if (watch.listeners.size === 1 && host.aiFiles) {
    const look = () => {
      void (globalThis.document?.visibilityState === "hidden" ? Promise.resolve() : refreshAgents(host)).then(() => {
        if (watch.listeners.size) watch.timer = setTimeout(look, watch.view.chats.some((chat) => OPEN.includes(chat.state)) ? 3_000 : 30_000);
      });
    };
    look();
  }
  return () => {
    watch.listeners.delete(listener);
    if (!watch.listeners.size) clearTimeout(watch.timer);
  };
}

const random = () => newId().toLowerCase().replace(/[^a-z0-9]/g, "").slice(-10);

async function post(host: NoteHost, chat: string, event: Omit<AgentEvent, "id" | "v" | "at">): Promise<void> {
  if (!host.aiFiles) throw new Error("This vault cannot keep agent conversations.");
  if (new TextEncoder().encode(event.text).length > MAX_EVENT_TEXT) throw new Error("The message is too long to send.");
  const at = Date.now();
  const id = eventId(at, random());
  await host.aiFiles.write(eventPath(chat, id), eventText({ id, v: 1, at, ...event }), null);
  await refreshAgents(host);
}

/** Leaves a message for an agent, and returns its conversation. */
export async function askAgent(host: NoteHost, agent: string, text: string, options: { chat?: string; note?: { path: string; source: string } | null } = {}): Promise<string> {
  const chat = options.chat ?? eventId(Date.now(), random());
  await post(host, chat, { from: "user", agent, text: text.trim(), ...(options.note ? { note: options.note } : {}) });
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

/** Text and whether the agent answers now: "seen 2 min ago". */
export function seenText(card: AgentCard | undefined, now = Date.now()): { here: boolean; text: string } {
  if (!card?.seen) return { here: false, text: "Not seen yet" };
  const minutes = Math.max(0, Math.round((now - card.seen) / 60_000));
  const ago = minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
  return { here: now - card.seen < HERE, text: `Seen ${ago}` };
}

/** "Hermes on the NAS", or the name alone. */
export function agentTitle(card: AgentCard | undefined, name: string): string {
  const label = card?.label || name;
  return card?.place ? `${label}, ${card.place}` : label;
}

/** The conversation a note's `/agent job` line started: the newest with exactly that text, from this note first. */
export function jobFor(chats: readonly AgentChat[], path: string, name: string, job: string): AgentChat | null {
  const same = chats.filter((chat) => { const first = chat.events.find(isMessage); return first?.agent === name && first.text === job && first.note; });
  return same.find((chat) => chat.events.find(isMessage)?.note?.path === path) ?? same[0] ?? null;
}
