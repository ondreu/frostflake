// Conversations with the AI, kept on this device (never in the vault), a list
// for each vault. The dock and the workspace read the same store, so a chat
// started in one continues in the other. The user's own devices tell each
// other what is in it (`own-sync.ts`).
import {
  addressOf, agentConfig, agentKey, agentWaits, destinationOf, loadAiKey, localElsewhere, localElsewhereText, noteAiStatus, readAgentLink, readAiConfig, readAiKey, redactKey, shareModeNow, writeAgentLink,
  writeAiConfig,
} from "./ai-config.ts";
import { publishConnection, refreshConnections, setConnectionHost } from "./ai-connection.ts";
import { chatText, exchangesOf, goneText, mergeChats, readChatRecord, sharedChat, sharedEntry, timeIn, canonical } from "./ai-chat-merge.ts";
import { runAgent, systemPrompt, titleFrom, type Phase } from "./ai-agent.ts";
import { assistantPrompt, FROSTY, frosty, loadAssistants, memoryLines, readMemory, type Assistant } from "./ai-assistants.ts";
import { attachmentName, prepareAttachments, type Attachment, type ShareItem } from "./ai-attachments.ts";
import type { Chart } from "./ai-chart-model.ts";
import { ProviderError, streamChat, type ChatTurn } from "./ai-providers.ts";
import { readPage, searchHost, searchReady, searchWeb, urlsIn } from "./ai-research.ts";
import type { InboxDevice, LastChange } from "./ai-tool-kit.ts";
import { RULE_TOOL, rulesPrompt, rulesText } from "./ai-rules.ts";
import { loadedGroups, memorySpecs, resultCarriesVaultContent, runTool, toolSpecs, type ChangeDecision, type ChangePreview, type ProposedChange } from "./ai-tools.ts";
import { announceWriting, cancelWriting } from "./ai-writing.ts";
import { scopeOf, selectionRule, type ScopeBox, type SelectionScope } from "./ai-selection.ts";
import { CHATS_KEY, chatDiskWaits, chatsOnDisk, keepChats, listenToChatDisk, readChats, whenChatsRead } from "./ai-chat-disk.ts";
import type { DailySettings, NoteHost } from "./host.ts";
import { t } from "./i18n.ts";
import { holdsLeave } from "./leave-safely.ts";

export type ChangeStatus = "pending" | "applying" | "applied" | "declined" | "undone" | "failed";

export type { ShareItem };
export type ShareStatus = "pending" | "sent" | "withheld";

/** `rev` counts what became of an entry since it was added: the higher one is the later state. */
export type Entry = { rev?: number } & (
  | { kind: "user"; id: string; text: string; attached?: string;
    /** Names of the other things sent along, and of the skill that was run. */
    attachments?: string[]; skill?: string }
  | { kind: "assistant"; id: string; text: string; streaming?: boolean }
  | { kind: "activity"; id: string; label: string; paths: string[]; links?: { title: string; url: string }[] }
  | { kind: "search"; id: string; query: string; destination: string; status: "pending" | "allowed" | "declined" }
  | { kind: "chart"; id: string; chart: Chart }
  | { kind: "artifact"; id: string; title: string; source: string; problem?: string }
  | { kind: "change"; id: string; title: string; preview: ChangePreview; status: ChangeStatus; note?: string; canUndo?: boolean;
    /** The preview is an artifact's page, and what its test run still found. */
    page?: boolean; problem?: string;
    /** Written without asking, as the settings say. */
    auto?: boolean;
    /** A move shown as one line; `noOpen` when there is no file to open. */
    move?: boolean; noOpen?: boolean }
  | { kind: "share"; id: string; destination: string; items: ShareItem[]; status: ShareStatus; previous?: string;
    /** Sent without asking, as the settings say. */
    auto?: boolean }
  | { kind: "error"; id: string; text: string });

export type Conversation = {
  id: string; title: string; updated: number; entries: Entry[]; turns: ChatTurn[];
  /** The provider address the turns were last sent to. */
  address?: string;
  /** The vault content the turns hold, as the user consented to send it. */
  shared?: ShareItem[];
  /** The address the user said yes to for the whole chat ("Once a chat"). */
  consent?: string;
  /** Web addresses the AI may open here: found by a search, or written by the user. */
  links?: string[];
  /** The agent that answers here; none in chats from before there were several: Frosty. */
  agent?: string;
  /** The lines of the agent's memory and of the rules for every AI the user agreed to send to `address`. */
  memory?: string[];
  /** The chat began on selected text: the only place it may write. */
  scope?: SelectionScope;
  /** When the user chose `address`, and before when a message no longer counts: they did not want it sent there. */
  addressAt?: number; since?: number;
};

holdsLeave(() => chatState().running ? t("ai.leave", "The AI is still answering. Restart when it is done.") : null);

export type ChatState = {
  conversations: Conversation[];
  currentId: string | null;
  running: boolean;
  /** What the running reply is doing. */
  phase?: Phase;
};

/** Chats from before each vault had its own list. Nothing says which vault they belong to, so they wait here until the user takes them into one. */
const STORE_KEY = CHATS_KEY;
const storeKey = (vault: string) => vault ? `${STORE_KEY}:${vault}` : STORE_KEY;
/** The open vault; "" while none is named (tests, a page without a vault). */
let active = "";

let seq = 0;
let latest = 0;
/** The time now, but always later than anything seen: also when another device's clock is ahead of this one. */
const clock = () => latest = Math.max(Date.now(), latest + 1);
const newId = (prefix: string) => `${prefix}-${clock().toString(36)}-${(seq++).toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
/** What another device wrote comes before whatever is written here next. */
function heard(conversation: Conversation) {
  latest = Math.max(latest, ...conversation.entries.map((entry) => timeIn(entry.id)), ...conversation.turns.map((turn) => turn.role === "user" ? turn.at ?? 0 : 0),
    conversation.addressAt ?? 0, conversation.since ?? 0);
}

function settled(conversation: Conversation): Conversation {
  return {
    ...conversation,
    // A change left waiting when the app closed was never written.
    entries: conversation.entries.map((entry) => entry.kind === "change" && (entry.status === "pending" || entry.status === "applying")
      ? { ...entry, status: "declined" as const, note: "Not applied: the app was closed first.", canUndo: false }
      : entry.kind === "change" ? { ...entry, canUndo: false }
      // Content waiting for consent when the app closed was never sent.
      : entry.kind === "share" && entry.status === "pending" ? { ...entry, status: "withheld" as const, items: withoutLines(entry.items) }
      : entry.kind === "search" && entry.status === "pending" ? { ...entry, status: "declined" as const }
      : entry.kind === "assistant" ? { ...entry, streaming: false } : entry),
    // Turns from before they had a time keep their order.
    turns: conversation.turns.map((turn, index) => turn.role === "user" && turn.at === undefined ? { ...turn, at: index + 1 } : turn),
  };
}

type Kept = { conversations: Conversation[]; currentId: string | null };
function readKept(key: string): Kept {
  try { return parseKept(readChats(key)); } catch { return parseKept(null); }
}
function parseKept(raw: string | null | undefined): Kept {
  try {
    const saved = JSON.parse(raw ?? "null");
    if (saved && Array.isArray(saved.conversations)) return { conversations: saved.conversations.filter((item: Conversation) => item?.id && Array.isArray(item.entries)), currentId: saved.currentId ?? null };
  } catch { /* unreadable: start empty */ }
  return { conversations: [], currentId: null };
}

// Chats deleted on one of the user's devices, by ID, with the state they were
// deleted in: another device or window that still has one drops it, unless
// something was written in it since. Every one is kept: a device that was off
// for a year still has the chat.
const GONE_KEY = "pkm-ai-chats-gone";
function readGone(vault: string): Record<string, number> {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(`${GONE_KEY}:${vault}`) ?? "null");
    return saved && typeof saved === "object" ? saved : {};
  } catch { return {}; }
}
function writeGone(vault: string, gone: Record<string, number>) {
  try { globalThis.localStorage?.setItem(`${GONE_KEY}:${vault}`, JSON.stringify(gone)); } catch { /* storage full or blocked */ }
}

/** Each vault's list as this window last read or wrote it, to see what another window did since. */
const seen = new Map<string, string | null>();
/** Vaults whose newest chats did not fit into the browser's storage. */
const full = new Set<string>();
const rawList = (vault: string) => { try { return readChats(storeKey(vault)); } catch { return null; } };

function load(vault: string): ChatState {
  seen.set(vault, rawList(vault));
  const saved = readKept(storeKey(vault));
  return { conversations: saved.conversations.map(settled), currentId: saved.currentId ?? saved.conversations[0]?.id ?? null, running: false };
}

const states = new Map<string, ChatState>();
/** Chats deleted here: another window's copy of the list must not bring them back. */
const deleted = new Set<string>();
const listeners = new Set<() => void>();
/** The reply being written in each vault. */
const controllers = new Map<string, AbortController>();
/** Live change objects and their resolvers, by entry id; they do not survive a reload. */
const live = new Map<string, { change: ProposedChange; resolve?: (decision: ChangeDecision) => void; undo?: () => Promise<void> }>();
/** Consent questions waiting for the user, by entry id. */
const shares = new Map<string, (send: boolean) => void>();
/** Files attached to each chat, as they came: in memory only, for saving into the vault. */
const attached = new Map<string, { name: string; data: Blob }[]>();
/** Web searches waiting for the user, by entry id. */
const searches = new Map<string, (allow: boolean) => void>();

export function chatState(vault = active): ChatState {
  let state = states.get(vault);
  if (!state) states.set(vault, state = load(vault));
  return state;
}

/**
 * Shows the chats of this vault. A reply still being written in the vault
 * that was open stops there: it can no longer ask, send or write.
 */
export function setChatVault(vault: string | null | undefined) {
  const next = vault ?? "";
  if (next === active) return;
  controllers.get(active)?.abort();
  active = next;
}
/** Tells every view about another vault's list; apart from setChatVault, which runs while the page is drawn. */
export const announceChatVault = () => listeners.forEach((listener) => listener());
export const chatVault = () => active;

let older: { raw: string | null; list: Conversation[] } | null = null;
/** Chats from before the lists were apart, newest first; none while no vault is named. */
export function olderChats(): Conversation[] {
  let raw: string | null = null;
  try { raw = active ? readChats(STORE_KEY) : null; } catch { raw = null; }
  if (older?.raw !== raw || !older) older = { raw, list: raw ? readKept(STORE_KEY).conversations.filter((item) => item.entries.length) : [] };
  return older.list;
}

/**
 * Moves older chats into this vault. They leave the old list only after this
 * vault's list was written and read back whole, so a full or failing storage
 * loses nothing. Returns whether they are here now.
 */
export function takeOlderChats(ids: readonly string[]): boolean {
  const wanted = olderChats().filter((item) => ids.includes(item.id));
  if (!active || !wanted.length || chatState().running) return false;
  const current = chatState();
  const list = withOthers(active, current.conversations);
  const have = new Set(list.map((item) => item.id));
  const next = { ...current, conversations: [...list, ...wanted.filter((item) => !have.has(item.id)).map(settled)].sort((a, b) => b.updated - a.updated) };
  try {
    const left = readKept(STORE_KEY);
    write(active, next.conversations, next.currentId, [STORE_KEY, JSON.stringify({ ...left, conversations: left.conversations.filter((item) => !ids.includes(item.id)) })]);
  } catch { return false; }
  states.set(active, next);
  announceChatVault();
  return true;
}

/** What is kept on the device: images stay out, only their names are kept. */
function kept(conversation: Conversation): Conversation {
  return conversation.turns.some((turn) => turn.role === "user" && turn.images) ? { ...conversation,
    turns: conversation.turns.map((turn) => turn.role === "user" && turn.images
      ? { ...turn, images: turn.images.map(({ name, mime }) => ({ name, mime })) } : turn) } : conversation;
}

/** A chat as it is kept. Only the one that is being answered changes, so the others are not written out again each time. */
const written = new WeakMap<Conversation, string>();
function textOf(conversation: Conversation): string {
  let text = written.get(conversation);
  if (text === undefined) written.set(conversation, text = JSON.stringify(kept(conversation)));
  return text;
}

/** `also` is kept only together with it, and after it. */
function write(vault: string, conversations: Conversation[], currentId: string | null, also?: [key: string, text: string]) {
  const raw = `{"conversations":[${conversations.filter((item) => item.entries.length).map(textOf).join(",")}],"currentId":${JSON.stringify(currentId)}}`;
  keepChats([[storeKey(vault), raw], ...also ? [also] : []]);
  seen.set(vault, raw);
  // On the disk it is known later.
  if (!chatsOnDisk()) full.delete(vault);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** What the model is sent, with the consent it was given under: these belong together. */
const context = ({ turns, address, addressAt, since, shared, consent, links, memory, scope }: Conversation) => ({ turns, address, addressAt, since, shared, consent, links, memory, ...(scope ? { scope } : {}) });

/** One chat that two windows wrote to since `base`: every message of both stays. The model goes on from this window's exchange, unless only the other one went on. */
function joined(mine: Conversation, theirs: Conversation, base: Conversation | undefined): Conversation {
  const own = new Map(mine.entries.map((entry) => [entry.id, entry]));
  const before = new Map(base?.entries.map((entry) => [entry.id, entry]));
  const there = new Set(theirs.entries.map((entry) => entry.id));
  const entries = theirs.entries.map((entry) => {
    const here = own.get(entry.id);
    return here && !same(here, before.get(entry.id)) ? here : entry;
  });
  const newer = base && same(context(kept(mine)), context(base)) ? theirs : mine;
  return { ...mine, ...context(newer), updated: Math.max(mine.updated, theirs.updated), entries: [...entries, ...mine.entries.filter((entry) => !there.has(entry.id))] };
}

/** This window's chats with what another window wrote to the same vault since. */
function withOthers(vault: string, mine: Conversation[]): Conversation[] {
  const raw = rawList(vault);
  if (raw === null || raw === (seen.get(vault) ?? null)) return mine;
  const gone = readGone(vault);
  mine = mine.filter((item) => item.updated > (gone[item.id] ?? -1));
  const base = new Map(parseKept(seen.get(vault)).conversations.map((item) => [item.id, settled(item)]));
  const theirs = new Map(parseKept(raw).conversations.filter((item) => !deleted.has(item.id)).map((item) => [item.id, settled(item)]));
  const all = mine.map((item) => {
    const other = theirs.get(item.id);
    theirs.delete(item.id);
    return other ? joined(item, other, base.get(item.id)) : item;
  });
  return theirs.size ? [...all, ...theirs.values()].sort((a, b) => b.updated - a.updated) : all;
}

function persist(vault: string) {
  if (chatDiskWaits()) return;
  const state = chatState(vault);
  const conversations = withOthers(vault, state.conversations);
  if (conversations !== state.conversations) states.set(vault, { ...state, conversations });
  // Without room nothing kept is given up for the new: the stored list stays, and the user is told.
  try { write(vault, conversations, state.currentId); } catch { full.add(vault); }
}

/** Whether the last change to this vault's chats could not be kept on the device. */
export const chatsNotKept = () => full.has(active);

/** Another window wrote to the open vault's chats: they show here, too. */
function fromStorage(event: StorageEvent) {
  otherWindow(event.key);
}
function otherWindow(key: string | null) {
  if (key !== storeKey(active) || !states.has(active)) return;
  const state = chatState(active);
  // While a reply is written, its next save brings both together.
  if (state.running) return;
  const conversations = withOthers(active, state.conversations);
  seen.set(active, rawList(active));
  set({ ...state, conversations }, false);
}

listenToChatDisk({
  ready() { states.clear(); seen.clear(); announceChatVault(); },
  changed: otherWindow,
  crossed(key, base) {
    const vault = [...states.keys()].find((name) => storeKey(name) === key);
    if (vault === undefined) return;
    seen.set(vault, base);
    set({ ...chatState(vault) }, true, vault);
  },
  kept(keys, ok) {
    for (const [vault, state] of [...states]) {
      if (!keys.includes(storeKey(vault)) || full.has(vault) !== ok) continue;
      if (ok) full.delete(vault); else full.add(vault);
      set({ ...state }, false, vault);
    }
  },
});

// ----- the user's other devices -----

/** A vault's chats for the user's other devices, by ID: a chat, or that it was deleted. One being answered waits; `tooLong` are left out. */
export function chatRecords(vault: string): { records: Map<string, string>; tooLong: number } {
  const records = new Map(Object.entries(readGone(vault)).map(([id, gone]) => [id, goneText(id, gone)]));
  const { conversations, running, currentId } = chatState(vault);
  let tooLong = 0;
  for (const item of conversations) {
    if (!item.entries.length || (running && item.id === currentId)) continue;
    const text = chatText(sharedChat(settled(item)));
    if (text) records.set(item.id, text); else tooLong++;
  }
  return { records, tooLong };
}
/** Changes whenever `chatRecords` may. */
export const chatsMark = (vault: string): unknown => chatState(vault);

/** Takes what another of the user's devices sent about a chat. Nothing written here is lost by it. False: not now, this chat is being answered. */
export function takeChatRecord(vault: string, text: string): boolean {
  const record = readChatRecord(text);
  if (!record) return true;
  if (chatDiskWaits()) return false;
  const state = chatState(vault);
  if (state.running && state.currentId === record.id) return false;
  const here = state.conversations.find((item) => item.id === record.id);
  const gone = readGone(vault);
  const others = state.conversations.filter((item) => item !== here);
  if ("gone" in record) {
    // Written to here since: it stays, and comes back there.
    if ((here && here.updated > record.gone) || (gone[record.id] ?? -1) >= record.gone) return true;
    writeGone(vault, { ...gone, [record.id]: record.gone });
    if (here) set({ ...state, conversations: others, currentId: state.currentId === record.id ? null : state.currentId }, true, vault);
    return true;
  }
  if ((gone[record.id] ?? -1) >= record.chat.updated) return true;
  if (record.id in gone) { const { [record.id]: _, ...left } = gone; writeGone(vault, left); }
  deleted.delete(record.id);
  const before = here && sharedChat(settled(here));
  const merged = before ? mergeChats(before, record.chat) : mergeChats(record.chat, record.chat);
  if (before && canonical(before) === canonical(merged)) return true;
  // What this window alone knows stays with what did not change: a picture, an open Undo, a yes given here.
  const entries = new Map(here?.entries.map((entry) => [canonical(sharedEntry(entry)), entry]));
  const exchanges = new Map(here && exchangesOf(here.turns).map((one, index) => [canonical(exchangesOf(before!.turns)[index].turns), one.turns]));
  const next: Conversation = { ...merged,
    entries: merged.entries.map((entry) => entries.get(canonical(entry)) ?? entry),
    turns: exchangesOf(merged.turns).flatMap((one) => exchanges.get(canonical(one.turns)) ?? one.turns),
    // A yes for this chat counts while all of it goes to the address it was given for.
    ...(here && here.address === merged.address ? { ...(here.consent ? { consent: here.consent } : {}), ...(here.memory ? { memory: here.memory } : {}) } : {}) };
  heard(next);
  set({ ...state, conversations: [next, ...others].sort((a, b) => b.updated - a.updated) }, true, vault);
  return true;
}

function set(next: ChatState, save = true, vault = active) {
  states.set(vault, next);
  if (save) persist(vault);
  if (vault === active) listeners.forEach((listener) => listener());
}

export function subscribeChat(listener: () => void): () => void {
  if (!listeners.size) globalThis.addEventListener?.("storage", fromStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) globalThis.removeEventListener?.("storage", fromStorage);
  };
}

export function currentConversation(vault = active): Conversation | null {
  const { conversations, currentId } = chatState(vault);
  return conversations.find((conversation) => conversation.id === currentId) ?? null;
}

/** The vault whose list holds this conversation. */
function homeOf(id: string): string {
  if (chatState().conversations.some((conversation) => conversation.id === id)) return active;
  for (const [vault, state] of states) if (state.conversations.some((conversation) => conversation.id === id)) return vault;
  return active;
}

function update(id: string, change: (conversation: Conversation) => Conversation, save = true) {
  const vault = homeOf(id);
  const current = chatState(vault);
  set({ ...current, conversations: current.conversations.map((conversation) => conversation.id === id ? change(conversation) : conversation) }, save, vault);
}

const conversationOf = (id: string) => chatState(homeOf(id)).conversations.find((conversation) => conversation.id === id);
/** The conversation with this entry, whichever vault is open now. */
function withEntry(entryId: string): Conversation | undefined {
  chatState();
  for (const state of states.values()) {
    const found = state.conversations.find((conversation) => conversation.entries.some((entry) => entry.id === entryId));
    if (found) return found;
  }
}

function patchEntry(conversationId: string, entryId: string, change: Partial<Entry>, save = true) {
  update(conversationId, (conversation) => ({
    ...conversation,
    entries: conversation.entries.map((entry) => entry.id === entryId ? { ...entry, ...change, rev: (entry.rev ?? 0) + 1 } as Entry : entry),
  }), save);
}

export function newChat() {
  if (chatState().running) return;
  const current = currentConversation();
  if (current && !current.entries.length) return;
  set({ ...chatState(), currentId: null });
}

export function selectChat(id: string) {
  if (chatState().running) return;
  set({ ...chatState(), currentId: id });
}

export function deleteChat(id: string) {
  if (chatState().running && chatState().currentId === id) return;
  const current = chatState();
  const conversations = current.conversations.filter((conversation) => conversation.id !== id);
  const gone = current.conversations.find((conversation) => conversation.id === id);
  if (gone?.entries.length) writeGone(active, { ...readGone(active), [id]: gone.updated });
  deleted.add(id);
  attached.delete(id);
  set({ ...current, conversations, currentId: current.currentId === id ? null : current.currentId });
}

export function stopChat() {
  controllers.get(active)?.abort();
}

/** The user's answer on a proposed change. */
export async function decideChange(entryId: string, apply: boolean) {
  const item = live.get(entryId);
  const conversation = withEntry(entryId);
  if (!item?.resolve || !conversation) return;
  const resolve = item.resolve;
  item.resolve = undefined;
  if (!apply) {
    patchEntry(conversation.id, entryId, { status: "declined" });
    resolve({ applied: false, reason: "declined" });
    return;
  }
  patchEntry(conversation.id, entryId, { status: "applying" });
  // The open note shows the change being written; the file itself is saved once, now.
  if (item.change.edit && readAiConfig().showTyping) announceWriting(entryId, item.change.edit);
  try {
    const undo = await item.change.apply();
    item.undo = undo ?? undefined;
    // The host may have chosen another free name or folder than the card proposed.
    patchEntry(conversation.id, entryId, { status: "applied", canUndo: !!undo, preview: { ...item.change.preview } });
    resolve({ applied: true, path: item.change.preview.path });
  } catch (error) {
    cancelWriting(entryId);
    patchEntry(conversation.id, entryId, { status: "failed", note: (error as Error)?.message ?? String(error) });
    resolve({ applied: false, reason: `it could not be written: ${(error as Error)?.message ?? String(error)}` });
  }
}

/** The change behind a card, while it can still be decided. */
export function changeOf(entryId: string): ProposedChange | null {
  return live.get(entryId)?.change ?? null;
}

const withoutLines = (items: ShareItem[]): ShareItem[] => items.map(({ lines: _lines, more: _more, ...item }) => item);

/** The user's answer on sending vault content to the model. `always` stops asking for this one address. */
export function decideShare(entryId: string, send: boolean, always = false) {
  const resolve = shares.get(entryId);
  const conversation = withEntry(entryId);
  if (!resolve || !conversation) return;
  shares.delete(entryId);
  const entry = conversation.entries.find((item) => item.id === entryId);
  // The lines of a memory were there to be read on the card; the chat does not keep them.
  patchEntry(conversation.id, entryId, { status: send ? "sent" : "withheld", ...(entry?.kind === "share" ? { items: withoutLines(entry.items) } : {}) });
  const about = sending.get(entryId);
  sending.delete(entryId);
  // Only for the address on the card: the one in the settings may have changed since.
  if (send && always && about) {
    const choice = { shareMode: "never" as const, shareAddress: about.address };
    if (about.own) writeAgentLink(about.agent, choice); else writeAiConfig(choice);
  }
  resolve(send);
}
/** The address each waiting consent question is about, the agent that asks, and whether the address is its own. */
const sending = new Map<string, { address: string; agent: string; own: boolean }>();
/** What a consent card says about its address, while it waits. */
export function shareAbout(entryId: string): { address: string; once: boolean } | null {
  const about = sending.get(entryId);
  return about ? { address: about.address, once: shareModeNow({ ...agentConfig(about.agent), baseUrl: about.address }) === "chat" } : null;
}

/** The user's answer on one web search. */
export function decideSearch(entryId: string, allow: boolean) {
  const resolve = searches.get(entryId);
  const conversation = withEntry(entryId);
  if (!resolve || !conversation) return;
  searches.delete(entryId);
  patchEntry(conversation.id, entryId, { status: allow ? "allowed" : "declined" });
  resolve(allow);
}

const addEntry = (id: string, entry: Entry, save = true) => update(id, (current) => ({ ...current, entries: [...current.entries, entry] }), save);

/** Says what the reply in this conversation's vault is doing. */
function setPhase(conversationId: string, phase: Phase) {
  const vault = homeOf(conversationId);
  const now = chatState(vault);
  if (now.running && !same(now.phase, phase)) set({ ...now, phase }, false, vault);
}

/**
 * Lists what would be sent and waits for the user, unless the settings say
 * not to ask for this address; it is listed either way. Stopping the reply
 * answers no. A yes records what the turns now hold. Lines of a memory that
 * are new to this chat are asked about even after a yes for the whole chat:
 * they may have come from another device since.
 */
async function askShare(conversationId: string, agent: string, address: string, items: ShareItem[], signal: AbortSignal, previous?: string): Promise<boolean> {
  const entryId = newId("s");
  const mode = shareModeNow({ ...agentConfig(agent), baseUrl: address });
  const conversation = () => conversationOf(conversationId);
  const auto = !signal.aborted && (mode === "never" || (mode === "chat" && conversation()?.consent === address && !items.some((item) => item.lines?.length)));
  addEntry(conversationId, { kind: "share", id: entryId, destination: destinationOf(address), items: auto ? withoutLines(items) : items, status: auto ? "sent" : "pending",
    ...(auto ? { auto } : {}), ...(previous ? { previous } : {}) });
  if (!auto) setPhase(conversationId, { at: "asking" });
  const send = auto || await new Promise<boolean>((resolve) => {
    shares.set(entryId, resolve);
    sending.set(entryId, { address, agent, own: readAgentLink(agent).own });
    if (signal.aborted) decideShare(entryId, false);
    else signal.addEventListener("abort", () => decideShare(entryId, false), { once: true });
  });
  setPhase(conversationId, { at: "waiting" });
  if (send && !auto) update(conversationId, (current) => ({ ...current, consent: address }));
  if (send && !previous) update(conversationId, (current) => ({ ...current,
    shared: [...sharedIn({ ...current, entries: current.entries.filter((entry) => entry.id !== entryId) }), ...withoutLines(items)] }));
  return send;
}

/** What vault content a conversation's turns hold (older ones: every item sent). */
function sharedIn(conversation: Conversation): ShareItem[] {
  return conversation.shared ?? conversation.entries.flatMap((entry) => entry.kind === "share" && entry.status === "sent" && !entry.previous ? entry.items : []);
}

/** The latest change of a chat that is still written, when this window can take it back. */
function lastChange(conversationId: string): LastChange | null {
  const entry = [...conversationOf(conversationId)?.entries ?? []].reverse()
    .find((item) => item.kind === "change" && item.status === "applied" && !live.get(item.id)?.change.undoes);
  const item = entry && live.get(entry.id);
  if (!entry || entry.kind !== "change" || !item?.undo) return null;
  const { change } = item;
  return {
    title: change.title, preview: change.preview, removes: !!change.creates, also: change.also,
    async takeBack() {
      const undo = item.undo;
      if (!undo) throw new Error("That change was already taken back.");
      item.undo = undefined;
      try { await undo(); } catch (error) {
        patchEntry(conversationId, entry.id, { note: (error as Error)?.message ?? String(error), canUndo: false });
        throw error;
      }
      patchEntry(conversationId, entry.id, { status: "undone", canUndo: false });
      return async () => {
        const again = await change.apply();
        item.undo = again ?? undefined;
        patchEntry(conversationId, entry.id, { status: "applied", canUndo: !!again });
      };
    },
  };
}

export async function undoChange(entryId: string, changed?: (path: string) => void) {
  const item = live.get(entryId);
  const conversation = withEntry(entryId);
  if (!item?.undo || !conversation) return;
  const undo = item.undo;
  item.undo = undefined;
  try {
    await undo();
    patchEntry(conversation.id, entryId, { status: "undone", canUndo: false });
    for (const path of new Set([item.change.preview.path, ...item.change.also ?? []])) changed?.(path);
    // The model learns about it with the next message.
    update(conversation.id, (current) => ({ ...current, turns: [...current.turns, { role: "user", at: clock(), text: `(I undid: ${item.change.title}.)` }] }));
  } catch (error) {
    patchEntry(conversation.id, entryId, { note: (error as Error)?.message ?? String(error), canUndo: false });
  }
}

export type SendOptions = {
  host: NoteHost;
  text: string;
  /** The open note, sent along with the message. */
  note?: { path: string; source: string } | null;
  attachments?: Attachment[];
  /** The Daily view's settings, for a new task without a note. */
  daily?: DailySettings;
  /** This device's Inbox settings. */
  inbox?: InboxDevice;
  /** A saved instruction to run; `text` is what the user added to it. */
  skill?: { name: string; instruction: string } | null;
  /** The agent for a new chat; a chat that has begun keeps its own. */
  agent?: string;
  /** Called after a change was written (or undone). */
  changed?: (path: string) => void;
  today?: string;
  fetch?: typeof fetch;
};

export async function sendMessage(options: SendOptions) {
  const { skill } = options;
  let { attachments = [] } = options;
  const typed = options.text.trim();
  const text = skill ? [`Follow my saved instruction “${skill.name}”:`, skill.instruction.trim(), typed].filter(Boolean).join("\n\n") : typed;
  if (!text || chatState().running) return;
  const vault = active;
  if (chatDiskWaits()) await whenChatsRead();
  let conversation = currentConversation(vault);
  const wanted = conversation ? conversation.agent ?? FROSTY : options.agent ?? FROSTY;
  let assistant: Assistant = frosty();
  let memory = "", rules = "";
  let unread = "";
  const [list] = await Promise.all([
    loadAssistants(options.host).catch((error) => { unread = (error as Error)?.message || "its file could not be read"; return null; }),
    loadAiKey(), loadAiKey(`agent:${wanted}`),
  ]);
  // An agent's own address from another device is known before anything is sent: it is asked about, not replaced by the one in Settings.
  setConnectionHost(options.host);
  await refreshConnections().catch((error) => { unread ||= (error as Error)?.message || "its connection could not be read"; });
  if (list) {
    // A chat whose agent was deleted goes on with Frosty; one whose file is there but cannot be read does not.
    assistant = list.find((item) => item.id === wanted) ?? list.find((item) => item.id === FROSTY) ?? assistant;
    if (assistant.unreadable) unread = t("assistants.unread", "Its file is too large or damaged. Look under Agents.");
  }
  if (!unread && agentWaits(assistant.id)) unread = t("connection.first", "It was set up on another device. Say first whether to use its address here.");
  if (!unread) {
    await loadAiKey(agentKey(assistant.id));
    memory = await readMemory(options.host, assistant.id).then((file) => file.text, (error) => { unread = (error as Error)?.message || "its memory could not be read"; return ""; });
    rules = await rulesText(options.host);
  }
  const selected = attachments.find((item) => item.kind === "selection");
  const picked = selected?.kind === "selection" ? { scope: await Promise.resolve().then(() => options.host.readNote(selected.path)).then((note) => scopeOf({ ...note, path: selected.path }, selected),
    (): SelectionScope => ({ path: selected.path, text: selected.text, at: null })) } : null;
  // Another vault, or another message, came first.
  if (active !== vault || chatState(vault).running || currentConversation(vault)?.id !== conversation?.id) return;
  const config = agentConfig(assistant.id);
  const key = readAiKey(agentKey(assistant.id), config);
  if (!conversation) {
    conversation = { id: newId("chat"), agent: unread ? wanted : assistant.id, title: titleFrom(skill ? [skill.name, typed].filter(Boolean).join(": ") : typed), updated: Date.now(), entries: [], turns: [] };
    set({ ...chatState(vault), conversations: [conversation, ...chatState(vault).conversations], currentId: conversation.id }, true, vault);
  }
  const id = conversation.id;
  // From here on this chat may write in the selected text only; the note's own Markdown is what the model gets.
  if (picked) {
    update(id, (current) => ({ ...current, scope: picked.scope }));
    attachments = attachments.map((item) => item.kind === "selection" ? { kind: "selection" as const, path: item.path, text: picked.scope.text } : item);
  }
  for (const item of attachments) {
    if (item.kind === "image" && item.original) attached.set(id, [...attached.get(id) ?? [], { name: item.name, data: item.original }]);
  }
  const userEntry: Entry = { kind: "user", id: newId("u"), text: typed || skill!.name, ...(options.note ? { attached: options.note.path } : {}),
    ...(attachments.length ? { attachments: attachments.map(attachmentName) } : {}), ...(skill ? { skill: skill.name } : {}) };
  update(id, (current) => ({ ...current, updated: Math.max(Date.now(), current.updated + 1), entries: [...current.entries, userEntry],
    links: [...new Set([...current.links ?? [], ...urlsIn(text)])] }));
  set({ ...chatState(vault), running: true, phase: { at: "waiting" } }, false, vault);
  const controller = new AbortController();
  controllers.set(vault, controller);
  const signal = controller.signal;
  const finish = () => {
    controllers.delete(vault);
    set({ ...chatState(vault), running: false, phase: undefined }, true, vault);
  };
  // Without its file it is not known who should answer, nor where to: nothing is sent.
  if (unread) {
    addEntry(id, { kind: "error", id: newId("e"), text: `The agent could not be read, so nothing was sent. ${unread}` });
    finish();
    return;
  }
  // Earlier vault content goes to a new address only with a new yes; a no keeps
  // the earlier exchange (replies quoting notes included) away from it.
  const address = addressOf(config.baseUrl);
  const before = conversationOf(id);
  const earlier = before ? sharedIn(before) : [];
  if (before && before.address !== address && earlier.length) {
    const previous = before.address ? destinationOf(before.address) : "another address";
    const send = await askShare(id, assistant.id, address, earlier.map((item) => ({ ...item, label: `Earlier: ${item.label}` })), signal, previous);
    if (!send) update(id, (current) => ({ ...current, turns: [], shared: [], consent: undefined, since: clock() }));
  }
  update(id, (current) => ({ ...current, address, ...(current.address === address ? {} : { memory: undefined, addressAt: clock() }) }));
  // Attached content goes only after the user has seen it named and sized, and said yes.
  let prepared: Awaited<ReturnType<typeof prepareAttachments>> = { items: [], documents: [], images: [] };
  if (options.note || attachments.length) {
    try { prepared = await prepareAttachments(options.host, attachments, options.note); } catch (error) {
      addEntry(id, { kind: "error", id: newId("e"), text: (error as Error)?.message ?? String(error) });
      finish();
      return;
    }
  }
  // What the agent remembers is the user's too: a line goes to an address only after a yes for that line.
  const agreed = conversationOf(id)?.memory ?? [];
  const lines = memoryLines(memory);
  const ruled = memoryLines(rules);
  const newRules = ruled.filter((line) => !agreed.includes(line));
  const fresh = lines.filter((line) => !agreed.includes(line));
  const unasked = fresh.length > 0;
  const memoryItem: ShareItem[] = unasked ? [{ label: `What ${assistant.name} remembers`, paths: [], size: memory.trim().length, memory: true, lines: fresh, ...(fresh.length < lines.length ? { more: true } : {}) }] : [];
  const rulesItem: ShareItem[] = newRules.length ? [{ label: "Your rules for every AI, from AGENTS.md", paths: [], size: rules.length, memory: true, lines: newRules, ...(newRules.length < ruled.length ? { more: true } : {}) }] : [];
  if (memoryItem.length || rulesItem.length || prepared.items.length) {
    if (await askShare(id, assistant.id, address, [...memoryItem, ...rulesItem, ...prepared.items], signal)) {
      if (unasked || newRules.length) update(id, (current) => ({ ...current, memory: [...new Set([...lines, ...ruled])] }));
    } else {
      if (newRules.length) rules = rules.split(/\r?\n/).filter((line) => agreed.includes(line.trim())).join("\n");
      if (unasked) memory = memory.split(/\r?\n/).filter((line) => agreed.includes(line.trim())).join("\n");
      if (prepared.items.length) patchEntry(id, userEntry.id, { attached: undefined, attachments: undefined });
      prepared = { items: [], documents: [], images: [] };
    }
  }
  if (signal.aborted) {
    update(id, (current) => ({ ...current, entries: [...current.entries, { kind: "error", id: newId("e"), text: "Stopped." }] }));
    finish();
    return;
  }
  const userTurn: ChatTurn = { role: "user", at: clock(), text: [...prepared.documents, text].join("\n\n"), ...(prepared.images.length ? { images: prepared.images } : {}) };
  update(id, (current) => ({ ...current, turns: [...current.turns, userTurn] }));
  /** What each tool call read, for the consent card. */
  const reads = new Map<string, { label: string; paths: string[] }>();
  const repairs = { used: 0 };
  // Only the everyday tools and the groups this chat has asked for go with a request.
  // The web is searched as Settings say, with the key saved there: an agent's own address never gets it.
  const web = readAiConfig();
  // Every tool costs room in each message, so there is nothing to forget with while nothing is remembered.
  const scoped = !!conversationOf(id)?.scope;
  const selection: ScopeBox | undefined = scoped ? { get: () => conversationOf(id)!.scope!, set: (scope) => update(id, (current) => ({ ...current, scope })) } : undefined;
  const keeps = scoped ? [] : memorySpecs(options.host, config.writeMode, !!memory.trim());
  const toolsFor = (history: ChatTurn[]) => [...toolSpecs(options.host, config.writeMode, searchReady(web), loadedGroups(history), scoped), ...keeps];
  const system = systemPrompt(config.writeMode, options.today ?? new Date().toISOString().slice(0, 10), toolsFor(conversationOf(id)?.turns ?? []),
    assistant.name, [assistantPrompt(assistant, memory, keeps.length > 0), rulesPrompt(rules, keeps.length > 0), ...scoped ? [selectionRule(config.writeMode !== "read")] : []].filter(Boolean).join("\n\n"));
  let assistantId: string | null = null;
  let answered = false;
  try {
    const turns = (conversationOf(id)?.turns ?? [userTurn]);
    await runAgent({
      turns, signal,
      step: (history, stepSignal) => streamChat({ config, key, system, turns: history, tools: toolsFor(history), signal: stepSignal, fetch: options.fetch }),
      maxSteps: 24,
      onPhase: (phase) => setPhase(id, phase),
      onText(delta, fresh) {
        if (fresh || !assistantId) {
          assistantId = newId("a");
          const entry: Entry = { kind: "assistant", id: assistantId, text: delta, streaming: true };
          update(id, (current) => ({ ...current, entries: [...current.entries, entry] }), false);
        } else {
          const target = assistantId;
          update(id, (current) => ({ ...current, entries: current.entries.map((entry) =>
            entry.id === target && entry.kind === "assistant" ? { ...entry, text: entry.text + delta } : entry) }), false);
        }
      },
      onTurn(turn) {
        if (turn.role === "assistant" && !answered) {
          answered = true;
          noteAiStatus({ answered: Date.now(), problem: undefined, ...(prepared.images.length ? { images: "yes" } : {}) }, config);
          // It works: the other devices may ask to use it too. A read-only vault refuses it, which spoils no answer.
          for (const which of [null, assistant.id]) void publishConnection(which, true).catch(() => {});
        }
        if (turn.role === "assistant" && assistantId) patchEntry(id, assistantId, { streaming: false }, false);
        if (turn.role === "assistant") assistantId = null;
        if (turn.role === "assistant" && !turn.text && !turn.toolCalls?.length) {
          update(id, (current) => ({ ...current, entries: [...current.entries, { kind: "error", id: newId("e"), text: "The model sent an empty answer." }] }), false);
        }
        update(id, (current) => ({ ...current, updated: Math.max(Date.now(), current.updated + 1), turns: [...current.turns, turn] }));
      },
      private: (call, result) => resultCarriesVaultContent(call.name, result),
      share: (results) => askShare(id, assistant.id, address, results.map(({ call, result }) => ({
        label: reads.get(call.id)?.label ?? `Result of ${call.name.replace(/_/g, " ")}`, paths: reads.get(call.id)?.paths ?? [], size: result.length,
      })), signal),
      runTool: (call) => runTool(call, {
        host: options.host, mode: config.writeMode, changed: options.changed, repairs, daily: options.daily, signal,
        ...(keeps.length ? { agent: assistant } : {}), ...(selection ? { selection } : {}), inbox: options.inbox, lastChange: () => lastChange(id), files: () => attached.get(id) ?? [],
        ...(searchReady(web) ? { web: {
          async search(query) {
            const entryId = newId("w");
            const free = readAiConfig().searchMode === "never";
            addEntry(id, { kind: "search", id: entryId, query, destination: searchHost(web), status: free ? "allowed" : "pending" });
            if (!free) setPhase(id, { at: "asking" });
            const allowed = free || await new Promise<boolean>((resolve) => {
              searches.set(entryId, resolve);
              if (signal.aborted) decideSearch(entryId, false);
              else signal.addEventListener("abort", () => decideSearch(entryId, false), { once: true });
            });
            setPhase(id, { at: "tool", name: call.name });
            if (!allowed) return null;
            const found = await searchWeb(query, web, { signal, fetch: options.fetch });
            update(id, (current) => ({ ...current, links: [...new Set([...current.links ?? [], ...found.results.map((item) => item.url)])] }));
            return found;
          },
          read: (url) => readPage(options.host, url,
            new Set(conversationOf(id)?.links ?? []), web, { signal, fetch: options.fetch }),
        } } : {}),
        report(activity) {
          if (activity.kind === "change") reads.set(call.id, { label: `Outcome of “${activity.label}”`, paths: [activity.change.preview.path] });
          if (activity.kind === "read") {
            reads.set(call.id, { label: activity.label, paths: activity.paths });
            // A search already has its own row.
            if (call.name !== "web_search") addEntry(id, { kind: "activity", id: newId("r"), label: activity.label, paths: activity.paths,
              ...(activity.links ? { links: activity.links } : {}) }, false);
          }
          if (activity.kind === "chart") addEntry(id, { kind: "chart", id: newId("g"), chart: activity.chart });
          if (activity.kind === "artifact") addEntry(id, { kind: "artifact", id: newId("h"), title: activity.title, source: activity.source, ...(activity.problem ? { problem: activity.problem } : {}) });
        },
        approve(change) {
          // Written only when the user presses Apply, unless they chose "Write
          // at once". Deleting, purging, bulk changes and whatever cannot be
          // undone ask in every mode.
          const entryId = newId("c");
          const auto = config.writeMode === "auto" && readAiConfig().writeMode === "auto" && change.reversible && !change.ask && !signal.aborted;
          update(id, (current) => ({ ...current, entries: [...current.entries,
            { kind: "change", id: entryId, title: change.title, preview: change.preview, status: "pending", ...(auto ? { auto } : {}),
              ...(change.page !== undefined && !change.preview.before ? { page: true } : {}), ...(change.problem ? { problem: change.problem } : {}),
              ...(change.move ? { move: true } : {}), ...(change.noOpen ? { noOpen: true } : {}) }] }));
          if (!auto) setPhase(id, { at: "asking" });
          return new Promise<ChangeDecision>((resolve) => {
            live.set(entryId, { change, resolve });
            if (auto) { void decideChange(entryId, true); return; }
            const onAbort = () => { if (live.get(entryId)?.resolve) void decideChange(entryId, false); };
            if (signal.aborted) { onAbort(); return; }
            signal.addEventListener("abort", onAbort, { once: true });
          }).then((decision) => {
            setPhase(id, { at: "tool", name: call.name });
            // The model wrote this line itself, so its next message may carry it.
            if (decision.applied && (call.name === "remember" || call.name === RULE_TOOL.name)) update(id, (current) => ({ ...current, memory: [...current.memory ?? [], change.preview.after] }));
            return decision;
          });
        },
      }),
    });
  } catch (error) {
    const stopped = (error as Error)?.name === "AbortError";
    if (assistantId) patchEntry(id, assistantId, { streaming: false }, false);
    const message = stopped ? "Stopped." : error instanceof ProviderError ? error.message
      : redactKey(`Something went wrong: ${(error as Error)?.message ?? String(error)}`, key);
    addEntry(id, { kind: "error", id: newId("e"), text: message });
    if (!stopped && !answered) noteAiStatus({ problem: message }, config);
    // The address is another device's own computer: nothing answers it here.
    const elsewhere = stopped || answered ? null : localElsewhere(assistant.id);
    if (elsewhere !== null) addEntry(id, { kind: "error", id: newId("e"), text: localElsewhereText(elsewhere) });
    if (prepared.images.length && !answered && !stopped) {
      // The image must not make every later message fail too.
      update(id, (current) => ({ ...current, turns: current.turns.map((turn) => turn === userTurn
        ? { ...userTurn, images: undefined, text: `${userTurn.text}\n\n[The image could not be sent.]` } : turn) }));
      if (error instanceof ProviderError && error.kind === "images") {
        noteAiStatus({ images: "no" }, config);
        addEntry(id, { kind: "error", id: newId("e"), text: `${config.model} cannot read images. Choose another model, or describe the picture in words.` });
      } else addEntry(id, { kind: "error", id: newId("e"), text: `The message had an image. If ${config.model} cannot read images, send it again without one.` });
    }
  } finally {
    finish();
  }
}

/** For tests: what a reload leaves, only what was kept on the device. */
export function reloadChatStore() {
  states.clear();
  seen.clear();
  full.clear();
  older = null;
  live.clear();
  shares.clear();
  sending.clear();
  searches.clear();
  attached.clear();
}

/** For tests: forget everything in memory. */
export function resetChatStore() {
  states.clear();
  seen.clear();
  full.clear();
  deleted.clear();
  latest = 0;
  older = null;
  active = "";
  states.set("", { conversations: [], currentId: null, running: false });
  attached.clear();
  live.clear();
  shares.clear();
  searches.clear();
  listeners.forEach((listener) => listener());
}
