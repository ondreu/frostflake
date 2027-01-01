// Who answers in the chat right now, whether the AI shows in the app at all,
// and running a skill from anywhere.
import type { PickedText } from "./ai-selection";
import { proposalFor, proposalsNow, searchProposal, setConnectionHost, watchConnections, type Proposal } from "./ai-connection.ts";
import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { agentsView, askAgent, askingDevices, refreshAgents, setHelperPlace } from "./ai-agents.ts";
import { deviceName, thisDevice } from "./agent-device.ts";
import { announceChatVault, chatState, chatVault, currentConversation, newChat, sendMessage, setChatVault, subscribeChat, type Conversation } from "./ai-chat-store.ts";
import { assistantsOf, FROSTY, subscribeAssistants, type Assistant } from "./ai-assistants.ts";
import type { Skill } from "./ai-skills.ts";
import { skillsOf, subscribeSkills, withReady } from "./ai-skills.ts";
import { agentConfig, agentKey, agentReady, announceAiVault, hasAiKey, loadAiKey, readAiConfig, setAiVault, subscribeAiConfig, type AiConfig } from "./ai-config.ts";
import { useAiSetup } from "./ai-settings";
import { useAgents } from "./agent-lines";
import type { AgentProgram, NoteHost } from "./host";
import { t } from "./i18n";

/** `agent`: one outside the app, null for the app's own chat. `chat` null: a new conversation with the agent. */
export type Who = { agent: string | null; chat: string | null };
let who: Who = { agent: null, chat: null };
const listeners = new Set<() => void>();
export const whoNow = () => who;
export function setWho(next: Who) {
  if (next.agent === who.agent && next.chat === who.chat) return;
  who = next;
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useWho = () => useSyncExternalStore(subscribe, whoNow, whoNow);

let place: string | null = null;
let open: NoteHost | null = null;
/** The open vault, for the settings. */
export const vaultHost = () => open;
let program: ((folder: string) => Promise<AgentProgram | null>) | undefined;
/** What an AI client starts to reach this vault, or null where the app cannot be started that way. */
export const vaultProgram = (): Promise<AgentProgram | null> => place === null ? Promise.resolve(null) : program?.(place).catch(() => null) ?? Promise.resolve(null);
/** The open vault's folder on this computer, or null where the browser keeps it. */
export const vaultFolder = () => place;

/** Chats, who answers and the AI settings follow the open vault, from its first drawing on. */
export function useAiVault(vaultKey: string | null | undefined, folder: string | null = null, mcpProgram?: (folder: string) => Promise<AgentProgram | null>, host: NoteHost | null = null) {
  place = folder;
  open = host;
  program = mcpProgram;
  const vault = vaultKey ?? "";
  if (chatVault() !== vault) {
    setChatVault(vault);
    setAiVault(vault);
    who = { agent: null, chat: null };
    chosen = null;
  }
  useLayoutEffect(() => {
    announceAiVault();
    announceChatVault();
    listeners.forEach((listener) => listener());
  }, [vault]);
  // What another device set up is looked for as long as the vault is open.
  useEffect(() => {
    setConnectionHost(host?.aiFiles ? host : null);
    return host?.aiFiles ? watchConnections() : undefined;
  }, [vault, host]);
  // This window belongs to the computer whose agents it writes to, unless the user took that back.
  useEffect(() => {
    const local = host?.localAgents;
    if (!local || !vault) return;
    void (async () => {
      const [device, { agents }] = await Promise.all([thisDevice(), local.read()]);
      if (!device || !agents.length) return;
      await refreshAgents(host!);
      if (!agentsView(host!).devices.some((item) => item.id === device.id && item.off)) await local.knowDevice(device.key, deviceName());
    })().catch(() => { /* a message says then what is missing */ });
  }, [vault, host]);
  // Where a helper beside the app starts the agents, a chat says so when that is not running.
  useEffect(() => {
    const local = host?.localAgents;
    setHelperPlace(null);
    if (!local || !vault) return;
    let active = true;
    void vaultProgram().then(async (own) => { if (own?.keeps) { const { place: here } = await local.read(); if (active) setHelperPlace(here); } }).catch(() => { /* the ordinary words do */ });
    return () => { active = false; };
  }, [vault, host]);
  // The user's own devices tell each other of the AI setup and the chats.
  useEffect(() => {
    const own = host?.ownSync;
    if (!own || !vault) return;
    let stop: (() => void) | null = () => {};
    void import("./own-sync.ts").then(({ watchOwnDevices }) => { if (stop) stop = watchOwnDevices(own, vault); }, () => { /* the next start tries again */ });
    return () => { stop?.(); stop = null; };
  }, [vault, host]);
}

/** A setup from another device that waits for a yes here: the shared one, or an agent's own. */
export const useProposal = (agent: string | null): Proposal | null => useSyncExternalStore(subscribeAiConfig, () => proposalFor(agent), () => null);

/** Another search service that waits for a yes here; not asked about while searching is off. */
export const useSearchProposal = () => useSyncExternalStore(subscribeAiConfig, () => readAiConfig().searchMode === "off" ? null : searchProposal(), () => null);

export const useChat = () => useSyncExternalStore(subscribeChat, () => chatState(), () => chatState());

// ----- the app's own agents -----

const CHOSEN = "pkm-ai-chosen";
/** The agent for the next new chat, once it was read or picked in this vault. */
let chosen: string | null = null;
function chosenNow(): string {
  if (chosen === null) { try { chosen = globalThis.localStorage?.getItem(`${CHOSEN}:${chatVault()}`) || FROSTY; } catch { chosen = FROSTY; } }
  return chosen;
}
function choose(id: string) {
  chosen = id;
  try { globalThis.localStorage?.setItem(`${CHOSEN}:${chatVault()}`, id); } catch { /* only a preference */ }
  listeners.forEach((listener) => listener());
}

const assistantListeners = new WeakMap<NoteHost, (listener: () => void) => () => void>();
const nobody = () => () => {};
const NONE: Assistant[] = [];
export function useAssistants(host: NoteHost | undefined): Assistant[] {
  let subscribeHost = host && assistantListeners.get(host);
  if (host && !subscribeHost) assistantListeners.set(host, subscribeHost = (listener) => subscribeAssistants(host, listener));
  const list = () => host ? assistantsOf(host) : NONE;
  return useSyncExternalStore(subscribeHost ?? nobody, list, list);
}

/** The agent of a chat; one whose agent was deleted goes on with Frosty. */
export const assistantOf = (list: readonly Assistant[], id: string | undefined) => list.find((item) => item.id === (id ?? FROSTY)) ?? list[0];

/** Whether this agent can answer on this device, and with what. */
export function useAgentSetup(id: string): { config: AiConfig; hasKey: boolean; ready: boolean } {
  useEffect(() => { void loadAiKey(agentKey(id)); });
  // The settings are read again after each change; the objects differ, their text does not.
  const text = useSyncExternalStore(subscribeAiConfig, () => JSON.stringify([agentConfig(id), hasAiKey(agentKey(id)), agentReady(id)]), () => "");
  return useMemo(() => { const [config, hasKey, ready] = JSON.parse(text || "[{},false,false]"); return { config, hasKey, ready }; }, [text]);
}

/** The agent that answers in the chat on the screen, or in the next new one. */
export function useAssistant(host: NoteHost | undefined) {
  useChat();
  useWho();
  const list = useAssistants(host);
  const conversation: Conversation | null = currentConversation();
  const assistant = assistantOf(list, conversation?.entries.length ? conversation.agent : chosenNow()) ?? { id: FROSTY, name: "Frosty", prompt: "", file: null };
  return { list, assistant, ...useAgentSetup(assistant.id) };
}

/** A new chat with this agent; the same one keeps an empty chat it already has. */
export function startChat(id: string) {
  if (chatState().running) return;
  setWho({ agent: null, chat: null });
  choose(id);
  newChat();
}

/** The agent a new message would go to now. */
function answering(host: NoteHost): string {
  const conversation = currentConversation();
  return assistantOf(assistantsOf(host), conversation?.entries.length ? conversation.agent : chosenNow())?.id ?? FROSTY;
}
export const chosenAgent = chosenNow;

/** What waits for the user: questions of outside agents, devices that ask to write to them, and one the chat here asks. */
export function useAttention(host: NoteHost | undefined): number {
  const { phase } = useChat();
  const view = useAgents(host);
  return view.chats.filter((item) => item.state === "needs_you").length + askingDevices(view).length + (phase?.at === "asking" ? 1 : 0);
}

/** The AI shows when a model or an agent can answer, or when there are conversations to read. */
export function useAiVisible(host: NoteHost | undefined): boolean {
  const { ready: main } = useAiSetup();
  const { ready: own } = useAssistant(host);
  const ready = main || own;
  const { conversations } = useChat();
  const { cards, chats } = useAgents(host);
  // Another device set the AI up: this one shows it, so that it can ask.
  const asked = useSyncExternalStore(subscribeAiConfig, () => proposalsNow().length > 0, () => false);
  return ready || asked || cards.length > 0 || chats.length > 0 || conversations.some((item) => item.entries.length > 0);
}

const skillListeners = new WeakMap<NoteHost, (listener: () => void) => () => void>();
/** The user's skills and the ready-made ones. */
export function useSkills(host: NoteHost): Skill[] {
  let subscribeHost = skillListeners.get(host);
  if (!subscribeHost) skillListeners.set(host, subscribeHost = (listener) => subscribeSkills(host, listener));
  const own = useSyncExternalStore(subscribeHost, () => skillsOf(host), () => skillsOf(host));
  return useMemo(() => withReady(own), [own]);
}

export const modelReady = (host: NoteHost) => agentReady(answering(host));

/** Gives one of the app's own agents a piece of work from a note, in a new conversation. */
export async function askAssistant(host: NoteHost, { assistant, text }: { assistant: string; text: string }, { notePath, changed }: { notePath?: string | null; changed?: (path: string) => void }) {
  if (chatState().running) throw new Error(t("skills.busy", "Wait until the current answer is finished."));
  const note = notePath && /\.md$/i.test(notePath) ? await host.readNote(notePath).then(({ path, source }) => ({ path, source })) : null;
  startChat(assistant);
  await sendMessage({ host, agent: assistant, text, note, changed, attachments: [] });
}

/** Runs a skill in a new conversation, with the model, or with the chosen agent. */
export async function runSkill(host: NoteHost, skill: Pick<Skill, "name" | "instruction">, options: {
  notePath?: string | null; selection?: PickedText; changed?: (path: string) => void;
}) {
  const { notePath, selection, changed } = options;
  if (chatState().running) throw new Error(t("skills.busy", "Wait until the current answer is finished."));
  const isNote = !!notePath && /\.md$/i.test(notePath);
  const note = isNote && !selection ? await host.readNote(notePath).then(({ path, source }) => ({ path, source })) : null;
  const agent = who.agent;
  if (agent && !modelReady(host)) {
    const text = [`${skill.instruction}`, selection ? `The selected text${notePath ? ` in ${notePath}` : ""}. Change nothing outside it:\n\n${selection.text}` : ""].filter(Boolean).join("\n\n");
    setWho({ agent, chat: await askAgent(host, agent, text, { note }) });
    return;
  }
  if (!modelReady(host)) throw new Error(t("skills.noModel", "Connect a model in Settings → AI first."));
  startChat(answering(host));
  await sendMessage({ host, agent: chosenNow(), text: "", skill: { name: skill.name, instruction: skill.instruction }, note, changed,
    attachments: selection && notePath ? [{ kind: "selection", path: notePath, ...selection }] : [] });
}
