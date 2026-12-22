// Conversations with the AI, kept on this device (never in the vault). The
// dock and the workspace read the same store, so a chat started in one
// continues in the other.
import {
  addressOf, destinationOf, loadAiKey, noteAiStatus, readAiConfig, readAiKey, redactKey, shareModeNow, writeAiConfig,
} from "./ai-config.ts";
import { runAgent, systemPrompt, titleFrom } from "./ai-agent.ts";
import { attachmentName, prepareAttachments, type Attachment, type ShareItem } from "./ai-attachments.ts";
import type { Chart } from "./ai-chart-model.ts";
import { ProviderError, streamChat, type ChatTurn } from "./ai-providers.ts";
import { readPage, searchHost, searchReady, searchWeb, urlsIn } from "./ai-research.ts";
import { resultCarriesVaultContent, runTool, toolSpecs, type ChangeDecision, type ChangePreview, type ProposedChange } from "./ai-tools.ts";
import { announceWriting, cancelWriting } from "./ai-writing.ts";
import type { NoteHost } from "./host.ts";

export type ChangeStatus = "pending" | "applying" | "applied" | "declined" | "undone" | "failed";

export type { ShareItem };
export type ShareStatus = "pending" | "sent" | "withheld";

export type Entry =
  | { kind: "user"; id: string; text: string; attached?: string;
    /** Names of the other things sent along, and of the skill that was run. */
    attachments?: string[]; skill?: string }
  | { kind: "assistant"; id: string; text: string; streaming?: boolean }
  | { kind: "activity"; id: string; label: string; paths: string[]; links?: { title: string; url: string }[] }
  | { kind: "search"; id: string; query: string; destination: string; status: "pending" | "allowed" | "declined" }
  | { kind: "chart"; id: string; chart: Chart }
  | { kind: "artifact"; id: string; title: string; source: string }
  | { kind: "change"; id: string; title: string; preview: ChangePreview; status: ChangeStatus; note?: string; canUndo?: boolean;
    /** Written without asking, as the settings say. */
    auto?: boolean }
  | { kind: "share"; id: string; destination: string; items: ShareItem[]; status: ShareStatus; previous?: string;
    /** Sent without asking, as the settings say. */
    auto?: boolean }
  | { kind: "error"; id: string; text: string };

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
};

export type ChatState = {
  conversations: Conversation[];
  currentId: string | null;
  running: boolean;
};

const STORE_KEY = "pkm-ai-chats";
const KEEP = 50;

let seq = 0;
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

function load(): ChatState {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(STORE_KEY) ?? "null");
    if (saved && Array.isArray(saved.conversations)) {
      const conversations: Conversation[] = saved.conversations.map((conversation: Conversation) => ({
        ...conversation,
        // A change left waiting when the app closed was never written.
        entries: conversation.entries.map((entry) => entry.kind === "change" && (entry.status === "pending" || entry.status === "applying")
          ? { ...entry, status: "declined" as const, note: "Not applied: the app was closed first.", canUndo: false }
          : entry.kind === "change" ? { ...entry, canUndo: false }
          // Content waiting for consent when the app closed was never sent.
          : entry.kind === "share" && entry.status === "pending" ? { ...entry, status: "withheld" as const }
          : entry.kind === "search" && entry.status === "pending" ? { ...entry, status: "declined" as const }
          : entry.kind === "assistant" ? { ...entry, streaming: false } : entry),
      }));
      return { conversations, currentId: saved.currentId ?? conversations[0]?.id ?? null, running: false };
    }
  } catch { /* unreadable: start empty */ }
  return { conversations: [], currentId: null, running: false };
}

let state: ChatState | null = null;
const listeners = new Set<() => void>();
let controller: AbortController | null = null;
/** Live change objects and their resolvers, by entry id; they do not survive a reload. */
const live = new Map<string, { change: ProposedChange; resolve?: (decision: ChangeDecision) => void; undo?: () => Promise<void> }>();
/** Consent questions waiting for the user, by entry id. */
const shares = new Map<string, (send: boolean) => void>();
/** Web searches waiting for the user, by entry id. */
const searches = new Map<string, (allow: boolean) => void>();

export function chatState(): ChatState {
  if (!state) state = load();
  return state;
}

/** What is kept on the device: images stay out, only their names are kept. */
function kept(conversation: Conversation): Conversation {
  return conversation.turns.some((turn) => turn.role === "user" && turn.images) ? { ...conversation,
    turns: conversation.turns.map((turn) => turn.role === "user" && turn.images
      ? { ...turn, images: turn.images.map(({ name, mime }) => ({ name, mime })) } : turn) } : conversation;
}

function persist() {
  const all = chatState().conversations.filter((conversation) => conversation.entries.length);
  // When the browser's storage is full, the oldest conversations make room.
  for (let count = Math.min(KEEP, all.length); ; count = Math.floor(count / 2)) {
    try {
      globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify({ conversations: all.slice(0, count).map(kept), currentId: chatState().currentId }));
      return;
    } catch { if (count < 2) return; /* the chat still works for this session */ }
  }
}

function set(next: ChatState, save = true) {
  state = next;
  if (save) persist();
  listeners.forEach((listener) => listener());
}

export function subscribeChat(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function currentConversation(): Conversation | null {
  const { conversations, currentId } = chatState();
  return conversations.find((conversation) => conversation.id === currentId) ?? null;
}

function update(id: string, change: (conversation: Conversation) => Conversation, save = true) {
  const current = chatState();
  set({ ...current, conversations: current.conversations.map((conversation) => conversation.id === id ? change(conversation) : conversation) }, save);
}

function patchEntry(conversationId: string, entryId: string, change: Partial<Entry>, save = true) {
  update(conversationId, (conversation) => ({
    ...conversation,
    entries: conversation.entries.map((entry) => entry.id === entryId ? { ...entry, ...change } as Entry : entry),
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
  set({ ...current, conversations, currentId: current.currentId === id ? null : current.currentId });
}

export function stopChat() {
  controller?.abort();
}

/** The user's answer on a proposed change. */
export async function decideChange(entryId: string, apply: boolean) {
  const item = live.get(entryId);
  const conversation = chatState().conversations.find((candidate) => candidate.entries.some((entry) => entry.id === entryId));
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
    patchEntry(conversation.id, entryId, { status: "applied", canUndo: !!undo });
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

/** The user's answer on sending vault content to the model. `always` stops asking for this one address. */
export function decideShare(entryId: string, send: boolean, always = false) {
  const resolve = shares.get(entryId);
  const conversation = chatState().conversations.find((candidate) => candidate.entries.some((entry) => entry.id === entryId));
  if (!resolve || !conversation) return;
  shares.delete(entryId);
  patchEntry(conversation.id, entryId, { status: send ? "sent" : "withheld" });
  const address = sending.get(entryId);
  sending.delete(entryId);
  // Only for the address on the card: the one in the settings may have changed since.
  if (send && always && address) writeAiConfig({ shareMode: "never", shareAddress: address });
  resolve(send);
}
/** The address each waiting consent question is about. */
const sending = new Map<string, string>();

/** The user's answer on one web search. */
export function decideSearch(entryId: string, allow: boolean) {
  const resolve = searches.get(entryId);
  const conversation = chatState().conversations.find((candidate) => candidate.entries.some((entry) => entry.id === entryId));
  if (!resolve || !conversation) return;
  searches.delete(entryId);
  patchEntry(conversation.id, entryId, { status: allow ? "allowed" : "declined" });
  resolve(allow);
}

const addEntry = (id: string, entry: Entry, save = true) => update(id, (current) => ({ ...current, entries: [...current.entries, entry] }), save);

/**
 * Lists what would be sent and waits for the user, unless the settings say
 * not to ask for this address; it is listed either way. Stopping the reply
 * answers no. A yes records what the turns now hold.
 */
async function askShare(conversationId: string, address: string, items: ShareItem[], signal: AbortSignal, previous?: string): Promise<boolean> {
  const entryId = newId("s");
  const mode = shareModeNow({ ...readAiConfig(), baseUrl: address });
  const conversation = () => chatState().conversations.find((candidate) => candidate.id === conversationId);
  const auto = !signal.aborted && (mode === "never" || (mode === "chat" && conversation()?.consent === address));
  addEntry(conversationId, { kind: "share", id: entryId, destination: destinationOf(address), items, status: auto ? "sent" : "pending",
    ...(auto ? { auto } : {}), ...(previous ? { previous } : {}) });
  const send = auto || await new Promise<boolean>((resolve) => {
    shares.set(entryId, resolve);
    sending.set(entryId, address);
    if (signal.aborted) decideShare(entryId, false);
    else signal.addEventListener("abort", () => decideShare(entryId, false), { once: true });
  });
  if (send && !auto) update(conversationId, (current) => ({ ...current, consent: address }));
  if (send && !previous) update(conversationId, (current) => ({ ...current,
    shared: [...sharedIn({ ...current, entries: current.entries.filter((entry) => entry.id !== entryId) }), ...items] }));
  return send;
}

/** What vault content a conversation's turns hold (older ones: every item sent). */
function sharedIn(conversation: Conversation): ShareItem[] {
  return conversation.shared ?? conversation.entries.flatMap((entry) => entry.kind === "share" && entry.status === "sent" && !entry.previous ? entry.items : []);
}

export async function undoChange(entryId: string, changed?: (path: string) => void) {
  const item = live.get(entryId);
  const conversation = chatState().conversations.find((candidate) => candidate.entries.some((entry) => entry.id === entryId));
  if (!item?.undo || !conversation) return;
  const undo = item.undo;
  item.undo = undefined;
  try {
    await undo();
    patchEntry(conversation.id, entryId, { status: "undone", canUndo: false });
    changed?.(item.change.preview.path);
    // The model learns about it with the next message.
    update(conversation.id, (current) => ({ ...current, turns: [...current.turns, { role: "user", text: `(I undid: ${item.change.title}.)` }] }));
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
  /** A saved instruction to run; `text` is what the user added to it. */
  skill?: { name: string; instruction: string } | null;
  /** Called after a change was written (or undone). */
  changed?: (path: string) => void;
  today?: string;
  fetch?: typeof fetch;
};

export async function sendMessage(options: SendOptions) {
  const { skill, attachments = [] } = options;
  const typed = options.text.trim();
  const text = skill ? [`Follow my saved instruction “${skill.name}”:`, skill.instruction.trim(), typed].filter(Boolean).join("\n\n") : typed;
  if (!text || chatState().running) return;
  const config = readAiConfig();
  await loadAiKey();
  const key = readAiKey();
  let conversation = currentConversation();
  if (!conversation) {
    conversation = { id: newId("chat"), title: titleFrom(skill ? [skill.name, typed].filter(Boolean).join(": ") : typed), updated: Date.now(), entries: [], turns: [] };
    set({ ...chatState(), conversations: [conversation, ...chatState().conversations], currentId: conversation.id });
  }
  const id = conversation.id;
  const userEntry: Entry = { kind: "user", id: newId("u"), text: typed || skill!.name, ...(options.note ? { attached: options.note.path } : {}),
    ...(attachments.length ? { attachments: attachments.map(attachmentName) } : {}), ...(skill ? { skill: skill.name } : {}) };
  update(id, (current) => ({ ...current, updated: Date.now(), entries: [...current.entries, userEntry],
    links: [...new Set([...current.links ?? [], ...urlsIn(text)])] }));
  set({ ...chatState(), running: true }, false);
  controller = new AbortController();
  const signal = controller.signal;
  // Earlier vault content goes to a new address only with a new yes; a no keeps
  // the earlier exchange (replies quoting notes included) away from it.
  const address = addressOf(config.baseUrl);
  const before = currentConversation();
  const earlier = before ? sharedIn(before) : [];
  if (before && before.address !== address && earlier.length) {
    const previous = before.address ? destinationOf(before.address) : "another address";
    const send = await askShare(id, address, earlier.map((item) => ({ ...item, label: `Earlier: ${item.label}` })), signal, previous);
    if (!send) update(id, (current) => ({ ...current, turns: [], shared: [], consent: undefined }));
  }
  update(id, (current) => ({ ...current, address }));
  // Attached content goes only after the user has seen it named and sized, and said yes.
  let prepared: Awaited<ReturnType<typeof prepareAttachments>> = { items: [], documents: [], images: [] };
  if (options.note || attachments.length) {
    try { prepared = await prepareAttachments(options.host, attachments, options.note); } catch (error) {
      addEntry(id, { kind: "error", id: newId("e"), text: (error as Error)?.message ?? String(error) });
      controller = null;
      set({ ...chatState(), running: false });
      return;
    }
    if (prepared.items.length && !await askShare(id, address, prepared.items, signal)) {
      prepared = { items: [], documents: [], images: [] };
      patchEntry(id, userEntry.id, { attached: undefined, attachments: undefined });
    }
  }
  if (signal.aborted) {
    controller = null;
    update(id, (current) => ({ ...current, entries: [...current.entries, { kind: "error", id: newId("e"), text: "Stopped." }] }));
    set({ ...chatState(), running: false });
    return;
  }
  const userTurn: ChatTurn = { role: "user", text: [...prepared.documents, text].join("\n\n"), ...(prepared.images.length ? { images: prepared.images } : {}) };
  update(id, (current) => ({ ...current, turns: [...current.turns, userTurn] }));
  /** What each tool call read, for the consent card. */
  const reads = new Map<string, { label: string; paths: string[] }>();
  const tools = toolSpecs(options.host, config.writeMode, searchReady(config));
  const system = systemPrompt(config.writeMode, options.today ?? new Date().toISOString().slice(0, 10), tools);
  let assistantId: string | null = null;
  let answered = false;
  try {
    const turns = (currentConversation()?.turns ?? [userTurn]);
    await runAgent({
      turns, signal,
      step: (history, stepSignal) => streamChat({ config, key, system, turns: history, tools, signal: stepSignal, fetch: options.fetch }),
      maxSteps: 24,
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
        }
        if (turn.role === "assistant" && assistantId) patchEntry(id, assistantId, { streaming: false }, false);
        if (turn.role === "assistant") assistantId = null;
        if (turn.role === "assistant" && !turn.text && !turn.toolCalls?.length) {
          update(id, (current) => ({ ...current, entries: [...current.entries, { kind: "error", id: newId("e"), text: "The model sent an empty answer." }] }), false);
        }
        update(id, (current) => ({ ...current, updated: Date.now(), turns: [...current.turns, turn] }));
      },
      private: (call, result) => resultCarriesVaultContent(call.name, result),
      share: (results) => askShare(id, address, results.map(({ call, result }) => ({
        label: reads.get(call.id)?.label ?? `Result of ${call.name.replace(/_/g, " ")}`, paths: reads.get(call.id)?.paths ?? [], size: result.length,
      })), signal),
      runTool: (call) => runTool(call, {
        host: options.host, mode: config.writeMode, changed: options.changed,
        ...(searchReady(config) ? { web: {
          async search(query) {
            const entryId = newId("w");
            const free = readAiConfig().searchMode === "never";
            addEntry(id, { kind: "search", id: entryId, query, destination: searchHost(config), status: free ? "allowed" : "pending" });
            const allowed = free || await new Promise<boolean>((resolve) => {
              searches.set(entryId, resolve);
              signal.addEventListener("abort", () => decideSearch(entryId, false), { once: true });
            });
            if (!allowed) return null;
            const found = await searchWeb(query, config, { signal, fetch: options.fetch });
            update(id, (current) => ({ ...current, links: [...new Set([...current.links ?? [], ...found.results.map((item) => item.url)])] }));
            return found;
          },
          read: (url) => readPage(options.host, url,
            new Set(chatState().conversations.find((candidate) => candidate.id === id)?.links ?? []), config, { signal, fetch: options.fetch }),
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
          if (activity.kind === "artifact") addEntry(id, { kind: "artifact", id: newId("h"), title: activity.title, source: activity.source });
        },
        approve(change) {
          // Written only when the user presses Apply, unless they chose "Write
          // at once"; a change that cannot be undone asks in every mode.
          const entryId = newId("c");
          const auto = config.writeMode === "auto" && readAiConfig().writeMode === "auto" && change.reversible && !signal.aborted;
          update(id, (current) => ({ ...current, entries: [...current.entries,
            { kind: "change", id: entryId, title: change.title, preview: change.preview, status: "pending", ...(auto ? { auto } : {}) }] }));
          return new Promise<ChangeDecision>((resolve) => {
            live.set(entryId, { change, resolve });
            if (auto) { void decideChange(entryId, true); return; }
            const onAbort = () => { if (live.get(entryId)?.resolve) void decideChange(entryId, false); };
            signal.addEventListener("abort", onAbort, { once: true });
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
    if (prepared.images.length && !answered && !stopped) {
      // The image must not make every later message fail too.
      update(id, (current) => ({ ...current, turns: current.turns.map((turn) => turn === userTurn
        ? { ...userTurn, images: undefined, text: `${userTurn.text}\n\n[The image could not be sent.]` } : turn) }));
      if (error instanceof ProviderError && /image|vision|multimodal|modalit/i.test(error.message)) {
        noteAiStatus({ images: "no" }, config);
        addEntry(id, { kind: "error", id: newId("e"), text: `${config.model} cannot read images. Choose another model, or describe the picture in words.` });
      } else addEntry(id, { kind: "error", id: newId("e"), text: `The message had an image. If ${config.model} cannot read images, send it again without one.` });
    }
  } finally {
    controller = null;
    set({ ...chatState(), running: false });
  }
}

/** For tests: what a reload leaves, only what was kept on the device. */
export function reloadChatStore() {
  state = null;
  live.clear();
  shares.clear();
  searches.clear();
}

/** For tests: forget everything in memory. */
export function resetChatStore() {
  state = { conversations: [], currentId: null, running: false };
  live.clear();
  shares.clear();
  searches.clear();
  listeners.forEach((listener) => listener());
}
