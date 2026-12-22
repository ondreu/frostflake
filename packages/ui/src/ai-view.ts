// Who answers in the chat right now, whether the AI shows in the app at all,
// and running a skill from anywhere.
import { useSyncExternalStore } from "react";
import { askAgent } from "./ai-agents.ts";
import { chatState, newChat, sendMessage, subscribeChat } from "./ai-chat-store.ts";
import type { Skill } from "./ai-skills.ts";
import { skillsOf, subscribeSkills } from "./ai-skills.ts";
import { hasAiKey, aiReady, readAiConfig } from "./ai-config.ts";
import { useAiSetup } from "./ai-settings";
import { useAgents } from "./agent-lines";
import type { NoteHost } from "./host";
import { t } from "./i18n";

/** `agent` null: the model. `chat` null: a new conversation with the agent. */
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

export const useChat = () => useSyncExternalStore(subscribeChat, chatState, chatState);

/** The AI shows when a model or an agent can answer, or when there are conversations to read. */
export function useAiVisible(host: NoteHost | undefined): boolean {
  const { ready } = useAiSetup();
  const { conversations } = useChat();
  const { cards, chats } = useAgents(host);
  return ready || cards.length > 0 || chats.length > 0 || conversations.some((item) => item.entries.length > 0);
}

const skillListeners = new WeakMap<NoteHost, (listener: () => void) => () => void>();
export function useSkills(host: NoteHost): Skill[] {
  let subscribeHost = skillListeners.get(host);
  if (!subscribeHost) skillListeners.set(host, subscribeHost = (listener) => subscribeSkills(host, listener));
  return useSyncExternalStore(subscribeHost, () => skillsOf(host), () => skillsOf(host));
}

export const modelReady = () => aiReady(readAiConfig(), hasAiKey());

/** Runs a skill in a new conversation, with the model, or with the chosen agent. */
export async function runSkill(host: NoteHost, skill: Pick<Skill, "name" | "instruction">, options: {
  notePath?: string | null; selection?: string; changed?: (path: string) => void;
}) {
  const { notePath, selection, changed } = options;
  if (chatState().running) throw new Error(t("skills.busy", "Wait until the current answer is finished."));
  const isNote = !!notePath && /\.md$/i.test(notePath);
  const note = isNote && !selection ? await host.readNote(notePath).then(({ path, source }) => ({ path, source })) : null;
  const agent = who.agent;
  if (agent && !modelReady()) {
    const text = [`${skill.instruction}`, selection ? `The selected text${notePath ? ` in ${notePath}` : ""}:\n\n${selection}` : ""].filter(Boolean).join("\n\n");
    setWho({ agent, chat: await askAgent(host, agent, text, { note }) });
    return;
  }
  if (!modelReady()) throw new Error(t("skills.noModel", "Connect a model in Settings → AI first."));
  setWho({ agent: null, chat: null });
  newChat();
  await sendMessage({ host, text: "", skill: { name: skill.name, instruction: skill.instruction }, note, changed,
    attachments: selection && notePath ? [{ kind: "selection", path: notePath, text: selection }] : [] });
}
