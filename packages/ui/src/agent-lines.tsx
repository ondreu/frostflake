// `/claude do this` on a line of a note: the button that sends it, and then
// how the work stands. The text alone never starts anything, so a note that
// came by sync or an import cannot give an agent work.
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { agentLine } from "./ai-files";
import { NO_AGENTS, agentsView, agentTitle, askAgent, cutOff, holdOf, jobFor, latestWord, seenText, stopAgent, subscribeAgents, type AgentChat } from "./ai-agents";
import type { NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { openAi } from "./ai-open";
import { STATE_TEXT } from "./agent-states";
import { agentChoices, choicesNow, ownAgents } from "./agent-choices";
import { assistantsOf } from "./ai-assistants";
import { agentReady, subscribeAiConfig } from "./ai-config";
import { useAssistants } from "./ai-view";

const noHost = () => () => {};
export function useAgents(host: NoteHost | undefined) {
  const subscribe = host ? subscriber(host) : noHost;
  const view = () => host ? agentsView(host) : NO_AGENTS;
  return useSyncExternalStore(subscribe, view, view);
}
const subscribers = new WeakMap<NoteHost, (listener: () => void) => () => void>();
function subscriber(host: NoteHost) {
  let subscribe = subscribers.get(host);
  if (!subscribe) subscribers.set(host, subscribe = (listener) => subscribeAgents(host, listener));
  return subscribe;
}

export type AgentLineBlock = { element: HTMLElement; key: string; text: string };

export default function AgentLines({ host, path, blocks, flush, onStatus }: {
  host: NoteHost; path: string; blocks: AgentLineBlock[];
  /** Saves what is being typed. */
  flush: () => Promise<unknown>;
  onStatus: (text: string) => void;
}) {
  const { cards, chats, me } = useAgents(host);
  const [busy, setBusy] = useState("");
  // Read again when an agent or its key comes.
  useAssistants(host);
  useSyncExternalStore(subscribeAiConfig, () => ownAgents(assistantsOf(host), []).map(({ id }) => agentReady(id)).join(), () => "");
  useEffect(() => { void agentChoices(host).catch(() => undefined); }, [host]);
  const { own } = choicesNow(host);
  const names = [...own.map(({ handle }) => handle), ...cards.map((card) => card.name)];
  if (!names.length) return null;
  async function send(name: string, job: string, key: string) {
    setBusy(key);
    try {
      await flush();
      const note = await host.readNote(path);
      await askAgent(host, name, job, { note: { path: note.path, source: note.source } });
    } catch (error) { onStatus((error as Error)?.message ?? t("agents.notSent", "The message could not be sent.")); }
    finally { setBusy(""); }
  }
  async function sendOwn(assistant: string, text: string, key: string) {
    setBusy(key);
    try { await flush(); openAi({ ask: { assistant, text } }); }
    catch (error) { onStatus((error as Error)?.message ?? t("agents.notSent", "The message could not be sent.")); }
    finally { setBusy(""); }
  }
  return <>{blocks.flatMap(({ element, key, text }) => {
    const line = agentLine(text, names);
    if (!line) return [];
    const mine = own.find(({ handle }) => handle === line.name);
    if (mine) return [createPortal(<div className="agent-line block-controls-static" contentEditable={false}>
      {line.job ? <>
        <button type="button" className="secondary" disabled={busy === key} onClick={() => void sendOwn(mine.id, line.job, key)}>
          <Icon name="arrowUp" />{t("agents.sendTo", "Send to {name}", { name: mine.name })}</button>
        <small>{t("agents.sendOwnHint", "Sends this line and the whole note. The answer comes in the chat.")}</small>
      </> : <small>{t("agents.writeJob", "Write what {name} should do.", { name: mine.name })}</small>}
    </div>, element, `agent:${key}`)];
    const card = cards.find((item) => item.name === line.name);
    const no = card ? cutOff(card) : null;
    const chat = line.job ? jobFor(chats, path, line.name, line.job) : null;
    return [createPortal(<div className="agent-line block-controls-static" contentEditable={false}>
      {chat ? <JobStatus host={host} chat={chat} title={card?.label || line.name} hold={card ? no ?? holdOf(card, me, Date.now() - chat.message.at)?.text : undefined} />
        : no ? <small>{no}</small> : line.job ? <>
          <button type="button" className="secondary" disabled={busy === key} onClick={() => void send(line.name, line.job, key)}>
            <Icon name="arrowUp" />{t("agents.sendTo", "Send to {name}", { name: card?.label || line.name })}</button>
          <small>{t("agents.sendHint", "Sends this line and the whole note. {seen}.", { seen: (card && holdOf(card, me)?.text) || seenText(card).text }).replace(/\.\.$/, ".")}</small>
        </> : <small>{t("agents.writeJob", "Write what {name} should do.", { name: agentTitle(card, line.name) })}</small>}
    </div>, element, `agent:${key}`)];
  })}</>;
}

/** Under the line and on the board: where a job stands and the one thing to do about it. */
export function JobStatus({ host, chat, title, hold }: { host: NoteHost; chat: AgentChat; title: string; /** What stands in the way of the answer. */ hold?: string }) {
  const [stopping, setStopping] = useState(false);
  const word = (chat.state === "waiting" && hold || latestWord(chat)).replace(/\s+/g, " ").trim();
  const open = chat.state === "waiting" || chat.state === "working";
  const label = chat.state === "needs_you" ? t("agents.answer", "Answer") : chat.state === "done" ? t("agents.openAnswer", "Open the answer") : t("agents.open", "Open");
  return <>
    <span className={`agent-state ${chat.state}`} role="status"><i aria-hidden="true" />{title}: {STATE_TEXT[chat.state]}</span>
    {word && <small className="agent-word">{word.length > 240 ? `${word.slice(0, 237)}…` : word}</small>}
    <button type="button" className={chat.state === "needs_you" ? "primary" : "secondary"} onClick={() => openAi({ chat: chat.id })}>{label}</button>
    {open && <button type="button" className="secondary" disabled={stopping} onClick={() => { setStopping(true); void stopAgent(host, chat).catch(() => setStopping(false)); }}>
      {stopping ? t("agents.stopping", "Stopping…") : t("ai.stop", "Stop")}</button>}
  </>;
}
