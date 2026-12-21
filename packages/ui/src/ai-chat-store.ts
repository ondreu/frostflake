// Conversations with the AI, kept on this device (never in the vault). The
// dock and the workspace read the same store, so a chat started in one
// continues in the other.
import { readAiConfig, readAiKey, redactKey } from "./ai-config.ts";
import { runAgent, systemPrompt, titleFrom, withNote } from "./ai-agent.ts";
import { ProviderError, streamChat, type ChatTurn } from "./ai-providers.ts";
import { runTool, toolSpecs, type ChangeDecision, type ChangePreview, type ProposedChange } from "./ai-tools.ts";
import type { NoteHost } from "./host.ts";

export type ChangeStatus = "pending" | "applying" | "applied" | "declined" | "undone" | "failed";

export type Entry =
  | { kind: "user"; id: string; text: string; attached?: string }
  | { kind: "assistant"; id: string; text: string; streaming?: boolean }
  | { kind: "activity"; id: string; label: string; paths: string[] }
  | { kind: "change"; id: string; title: string; preview: ChangePreview; status: ChangeStatus; note?: string; canUndo?: boolean }
  | { kind: "error"; id: string; text: string };

export type Conversation = { id: string; title: string; updated: number; entries: Entry[]; turns: ChatTurn[] };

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

export function chatState(): ChatState {
  if (!state) state = load();
  return state;
}

function persist() {
  try {
    const keep = chatState().conversations.filter((conversation) => conversation.entries.length).slice(0, KEEP);
    globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify({ conversations: keep, currentId: chatState().currentId }));
  } catch { /* storage full: the chat still works for this session */ }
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
  try {
    const undo = await item.change.apply();
    item.undo = undo ?? undefined;
    patchEntry(conversation.id, entryId, { status: "applied", canUndo: !!undo });
    resolve({ applied: true, path: item.change.preview.path });
  } catch (error) {
    patchEntry(conversation.id, entryId, { status: "failed", note: (error as Error)?.message ?? String(error) });
    resolve({ applied: false, reason: `it could not be written: ${(error as Error)?.message ?? String(error)}` });
  }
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
  /** Called after a change was written (or undone). */
  changed?: (path: string) => void;
  today?: string;
  fetch?: typeof fetch;
};

export async function sendMessage(options: SendOptions) {
  const text = options.text.trim();
  if (!text || chatState().running) return;
  const config = readAiConfig();
  const key = readAiKey();
  let conversation = currentConversation();
  if (!conversation) {
    conversation = { id: newId("chat"), title: titleFrom(text), updated: Date.now(), entries: [], turns: [] };
    set({ ...chatState(), conversations: [conversation, ...chatState().conversations], currentId: conversation.id });
  }
  const id = conversation.id;
  const userEntry: Entry = { kind: "user", id: newId("u"), text, ...(options.note ? { attached: options.note.path } : {}) };
  const userTurn: ChatTurn = { role: "user", text: withNote(text, options.note ?? null) };
  update(id, (current) => ({ ...current, updated: Date.now(), entries: [...current.entries, userEntry], turns: [...current.turns, userTurn] }));
  set({ ...chatState(), running: true }, false);
  controller = new AbortController();
  const signal = controller.signal;
  const tools = toolSpecs(options.host, config.writeMode);
  const system = systemPrompt(config.writeMode, options.today ?? new Date().toISOString().slice(0, 10), tools);
  let assistantId: string | null = null;
  try {
    const turns = (currentConversation()?.turns ?? [userTurn]);
    await runAgent({
      turns, signal,
      step: (history, stepSignal) => streamChat({ config, key, system, turns: history, tools, signal: stepSignal, fetch: options.fetch }),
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
        if (turn.role === "assistant" && assistantId) patchEntry(id, assistantId, { streaming: false }, false);
        if (turn.role === "assistant") assistantId = null;
        if (turn.role === "assistant" && !turn.text && !turn.toolCalls?.length) {
          update(id, (current) => ({ ...current, entries: [...current.entries, { kind: "error", id: newId("e"), text: "The model sent an empty answer." }] }), false);
        }
        update(id, (current) => ({ ...current, updated: Date.now(), turns: [...current.turns, turn] }));
      },
      runTool: (call) => runTool(call, {
        host: options.host, mode: config.writeMode, changed: options.changed,
        report(activity) {
          if (activity.kind === "read") {
            update(id, (current) => ({ ...current, entries: [...current.entries, { kind: "activity", id: newId("r"), label: activity.label, paths: activity.paths }] }), false);
          }
        },
        approve(change) {
          const entryId = newId("c");
          const auto = config.writeMode === "undo" && change.reversible;
          update(id, (current) => ({ ...current, entries: [...current.entries,
            { kind: "change", id: entryId, title: change.title, preview: change.preview, status: "pending" }] }));
          return new Promise<ChangeDecision>((resolve) => {
            live.set(entryId, { change, resolve });
            const onAbort = () => { if (live.get(entryId)?.resolve) void decideChange(entryId, false); };
            signal.addEventListener("abort", onAbort, { once: true });
            if (auto) void decideChange(entryId, true);
          });
        },
      }),
    });
  } catch (error) {
    const stopped = (error as Error)?.name === "AbortError";
    if (assistantId) patchEntry(id, assistantId, { streaming: false }, false);
    const message = stopped ? "Stopped." : error instanceof ProviderError ? error.message
      : redactKey(`Something went wrong: ${(error as Error)?.message ?? String(error)}`, key);
    update(id, (current) => ({ ...current, entries: [...current.entries, { kind: "error", id: newId("e"), text: message }] }));
  } finally {
    controller = null;
    set({ ...chatState(), running: false });
  }
}

/** For tests: forget everything in memory. */
export function resetChatStore() {
  state = { conversations: [], currentId: null, running: false };
  live.clear();
  listeners.forEach((listener) => listener());
}
