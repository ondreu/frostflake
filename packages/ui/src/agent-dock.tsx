import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { agentTitle, agentsView, askingDevices, cutOff, refreshAgents, seenText, type AgentChat } from "./ai-agents";
import { DeviceAsks } from "./agent-device-ask";
import { chatsNotKept, currentConversation, deleteChat, olderChats, selectChat, takeOlderChats, sendMessage, type Conversation } from "./ai-chat-store";
import { splitEventPath, CHATS_FOLDER } from "./ai-files";
import { Composer } from "./ai-composer";
import { onOpenAi, takeAiTarget, type AiPage } from "./ai-open";
import { ConnectionAsk, SearchAsk } from "./ai-connection-card";
import { destinationOf, readAgentLink } from "./ai-config";
import { AgentThread, Thread } from "./ai-thread";
import { assistantOf, chosenAgent, setWho, startChat, useAiVisible, useAssistant, useAssistants, useAttention, useChat, useProposal, useSearchProposal, useWho } from "./ai-view";
import { FROSTY } from "./ai-assistants";
import { STATE_TEXT } from "./agent-states";
import { useAgents } from "./agent-lines";
import type { NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { SheetMenu } from "./phone-sheet";
import { useSettings } from "./settings";
import { useDailySettings, useInboxDevice } from "./ai-daily";
import { setArtifactChecker, setCardTrier } from "./ai-artifact-rules";
import "./ai.css";

const AiPages = lazy(() => import("./ai-pages"));
const AddAgent = lazy(() => import("./ai-connect"));

// The test run of an artifact draws a page, so it is loaded with the first one.
setArtifactChecker(async (source, signal) => (await import("./ai-artifact-check")).checkArtifact(source, signal));
setCardTrier(async (host, card, signal) => (await import("./ai-artifact-check")).tryCard(host, card, signal));

export const aiLabel = t("ai.title", "AI");
export const disconnected = t("ai.notConnected", "Not connected");

/** What the chat needs from the app around it. */
export type AgentProps = {
  host: NoteHost;
  /** The note open in the editor, offered as context. */
  notePath?: string | null;
  canWrite?: boolean;
  onOpen: (path: string) => void;
  /** A change was written or undone in this note. */
  onChanged?: (path: string) => void;
  /** Adds a card to Hearth; absent where Hearth is off or read-only. */
  onHearth?: (card: { title: string; source: string }) => void;
};

function useOpenAiSettings() {
  const { open } = useSettings();
  return () => open("ai");
}

const STARTERS = [
  { label: t("ai.starter.summarize", "Summarize the open note"), prompt: "Summarize the open note in a few bullet points, then suggest notes it should link to.", note: true },
  { label: t("ai.starter.related", "Find related notes"), prompt: "Find notes related to the open note and explain in one line each how they relate.", note: true },
  { label: t("ai.starter.plan", "Plan my day"), prompt: "Look at my open tasks and today's daily note, and propose a short plan for today.", note: false },
  { label: t("ai.starter.organise", "Tidy up a folder"), prompt: "Look at my vault's folders and tags and suggest how to organise them better. Do not change anything yet.", note: false },
];

function Starters({ host, notePath, onChanged, onlyNote = false }: AgentProps & { onlyNote?: boolean }) {
  const chat = useChat();
  const daily = useDailySettings();
  const inbox = useInboxDevice();
  const isNote = !!notePath && /\.md$/i.test(notePath);
  // What needs a note is offered only while one is open.
  const shown = STARTERS.filter((item) => item.note ? isNote : !onlyNote);
  async function start(prompt: string, withNote: boolean) {
    if (chat.running) return;
    const note = withNote && isNote
      ? await host.readNote(notePath!).then((snapshot) => ({ path: snapshot.path, source: snapshot.source }), () => null) : null;
    await sendMessage({ host, agent: chosenAgent(), text: prompt, note, daily, inbox, changed: onChanged });
  }
  return <div className="ai-starters">{shown.map((item) => <button key={item.label} type="button" disabled={chat.running}
    onClick={() => void start(item.prompt, item.note)}><Icon name="chat" /><span>{item.label}</span><Icon name="chevron" /></button>)}</div>;
}

/** Who the chat talks to, whether it is there, and the menu to choose another. */
function WhoPicker({ host, canWrite, onAddAgent, onNewAgent, onSetup }: { host: NoteHost; canWrite: boolean; onAddAgent: () => void; onNewAgent: () => void; onSetup: () => void }) {
  const { list, assistant, ready, config } = useAssistant(host);
  const chat = useChat();
  const { cards } = useAgents(host);
  const who = useWho();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const phone = !!document.querySelector(".phone-shell");
  const card = cards.find((item) => item.name === who.agent);
  const status = who.agent ? `${agentTitle(card, who.agent)}, ${seenText(card).text.replace(/^\p{Lu}/u, (letter) => letter.toLowerCase())}`
    : `${assistant.name}, ${ready ? config.model : disconnected.toLowerCase()}`;
  if (!cards.length && !(host.aiFiles && canWrite)) return <small role="status">{status}</small>;
  const pick = (agent: string) => { setOpen(false); if (agent !== who.agent) setWho({ agent, chat: null }); };
  // Another agent starts a chat of its own: what it remembers and where it sends things are its own too.
  const own = (id: string) => { setOpen(false); if (id === assistant.id) setWho({ agent: null, chat: null }); else startChat(id); };
  const items = [
    ...list.map((item) => ({ id: item.id, label: item.name, hint: undefined, icon: "chat" as const, checked: !who.agent && item.id === assistant.id, onSelect: () => own(item.id) })),
    ...(ready ? [] : [{ id: "setup", label: t("ai.setup", "Set up AI"), hint: undefined, icon: "gear" as const, checked: false, onSelect: () => { setOpen(false); onSetup(); } }]),
    ...cards.map((item) => ({ id: item.name, label: agentTitle(item, item.name), hint: cutOff(item) ? item.off || item.switch.off ? t("connected.off", "Cut off") : t("ai.mode.read", "Read only") : seenText(item).text, icon: "server" as const,
      disabled: !!cutOff(item), checked: who.agent === item.name, onSelect: () => pick(item.name) })),
    ...(host.aiFiles && canWrite ? [
      { id: "new", label: t("assistants.newMenu", "New agent…"), hint: undefined, icon: "plus" as const, checked: false, onSelect: () => { setOpen(false); onNewAgent(); } },
      { id: "add", label: t("agents.addMenu", "Connect your agent…"), hint: undefined, icon: "link" as const, checked: false, onSelect: () => { setOpen(false); onAddAgent(); } }] : []),
  ];
  const blocked = (item: { id: string; disabled?: boolean }) => !!item.disabled || (chat.running && list.some((own) => own.id === item.id) && item.id !== assistant.id);
  return <div className="ai-plus ai-who" ref={box} onKeyDown={(event) => { if (event.key === "Escape" && open) { event.stopPropagation(); setOpen(false); } }}>
    <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={t("ai.who", "Who answers: {name}", { name: status })} onClick={() => setOpen(!open)}><small role="status">{status}</small><Icon name="chevron" /></button>
    {open && !phone && <div className="ai-menu down start" role="menu" aria-label={t("connections.who", "Who answers")}>{items.map((item) =>
      <button key={item.id} type="button" role="menuitemradio" aria-checked={item.checked} disabled={blocked(item)} onClick={item.onSelect}><Icon name={item.checked ? "check" : item.icon} /><span>{item.label}</span>{item.hint && <small>{item.hint}</small>}</button>)}</div>}
    {open && phone && <SheetMenu title={t("connections.who", "Who answers")} items={items.map((item) => ({ ...item, disabled: blocked(item) }))} onClose={() => setOpen(false)} />}
  </div>;
}

/** The question about an address from another device, for whoever answers this chat; about the web search only where a chat can use it. */
function useAsk(host: NoteHost) {
  const { assistant, ready } = useAssistant(host);
  const who = useWho();
  const view = useAgents(host);
  const own = useProposal(assistant.id), main = useProposal(null), search = useSearchProposal();
  if (askingDevices(view).length) return <DeviceAsks host={host} />;
  if (who.agent) return null;
  if (own) return <ConnectionAsk agent={assistant.id} name={assistant.name} />;
  return main && !readAgentLink(assistant.id).own ? <ConnectionAsk agent={null} /> : ready && search ? <SearchAsk /> : null;
}

/** The shown conversation, with the model or with an agent. */
function useShown(host: NoteHost) {
  useChat();
  const who = useWho();
  const { cards, chats } = useAgents(host);
  const agentChat = who.agent && who.chat ? chats.find((item) => item.id === who.chat) ?? null : null;
  const name = who.agent ? cards.find((card) => card.name === who.agent)?.label || who.agent : "";
  return { who, name, card: cards.find((card) => card.name === who.agent), agentChat, conversation: who.agent ? null : currentConversation() };
}

function Shown({ compact = false, ...props }: AgentProps & { compact?: boolean }) {
  const { agentChat, name, card, conversation } = useShown(props.host);
  const { assistant, config } = useAssistant(props.host);
  const { phase } = useChat();
  const shared = { host: props.host, notePath: props.notePath ?? "", onOpen: props.onOpen, onChanged: props.onChanged, onHearth: props.onHearth, canWrite: props.canWrite, compact };
  if (agentChat) return <AgentThread key={agentChat.id} chat={agentChat} card={card} name={name} {...shared} />;
  if (conversation?.entries.length) return <>
    <Thread key={conversation.id} entries={conversation.entries} phase={phase} name={assistant.name} provider={destinationOf(config.baseUrl)} {...shared} />
    {chatsNotKept() && <p className="ai-error ai-not-kept" role="alert">{t("ai.notKept", "There is no room to keep new messages on this device. They are gone when you close the app. Delete a few old chats to make room.")}</p>}
  </>;
  return null;
}

/** Moves every message of an agent conversation to the vault's Trash. */
async function trashChat(host: NoteHost, chat: AgentChat) {
  const paths = (await host.aiFiles!.list(CHATS_FOLDER)).filter((path) => splitEventPath(path)?.chat === chat.id);
  const files = await host.aiFiles!.read(paths);
  for (const [index, path] of paths.entries()) if (files[index]) await host.aiFiles!.trash(path, files[index]!.revision);
  await refreshAgents(host);
}

type Row = { id: string; title: string; updated: number; model?: Conversation; agent?: AgentChat };

/** The vault's conversations, newest first, with the ones from before each vault had its own list below. */
function ChatList({ host, canWrite, here, onPicked }: { host: NoteHost; canWrite: boolean; here?: string | null; onPicked: () => void }) {
  const chat = useChat();
  const who = useWho();
  const { cards, chats } = useAgents(host);
  const assistants = useAssistants(host);
  const [query, setQuery] = useState("");
  const [problem, setProblem] = useState("");
  const older = olderChats();
  const match = (title: string) => !query || title.toLowerCase().includes(query.toLowerCase());
  const rows: Row[] = [
    ...chat.conversations.filter((item) => item.entries.length).map((item) => ({ id: item.id, title: item.title, updated: item.updated, model: item })),
    ...chats.map((item) => ({ id: item.id, title: item.title, updated: item.updated, agent: item })),
  ].filter((item) => match(item.title)).sort((a, b) => b.updated - a.updated);
  // A question of an outside agent waits on top, whatever else was written since.
  const asking = rows.filter((item) => item.agent?.state === "needs_you");
  const rest = rows.filter((item) => !asking.includes(item));
  const from = (row: Row) => row.agent ? agentTitle(cards.find((card) => card.name === row.agent!.agent), row.agent.agent)
    : (row.model!.agent ?? FROSTY) === FROSTY ? "" : assistantOf(assistants, row.model!.agent)?.name ?? "";
  const oldRows = older.filter((item) => match(item.title));
  function pick(row: Row) {
    if (row.agent) setWho({ agent: row.agent.agent, chat: row.id });
    else { setWho({ agent: null, chat: null }); selectChat(row.id); }
    onPicked();
  }
  function remove(row: Row) {
    if (row.model) deleteChat(row.id);
    else void trashChat(host, row.agent!).then(() => { if (who.chat === row.id) setWho({ agent: who.agent, chat: null }); }, (error) => setProblem((error as Error)?.message ?? String(error)));
  }
  function take(ids: string[], open: boolean) {
    setProblem("");
    if (!takeOlderChats(ids)) { setProblem(t("ai.older.failed", "These chats could not be moved, so they stay where they are. Free some storage and try again.")); return; }
    if (open) { setWho({ agent: null, chat: null }); selectChat(ids[0]); onPicked(); }
  }
  const line = (item: Row) => <li key={item.id} className={item.id === here ? "current" : undefined}>
    <button type="button" className="ai-history-item" aria-current={item.id === here || undefined} title={from(item) ? `${item.title} (${from(item)})` : item.title}
      disabled={chat.running && !!item.model && item.id !== chat.currentId} onClick={() => pick(item)}>
      <span>{item.title}{(from(item) || item.agent) && <small className={item.agent ? `agent-state ${item.agent.state}` : undefined}>{item.agent && <i aria-hidden="true" />}
        {item.agent ? `${from(item)}: ${STATE_TEXT[item.agent.state]}` : from(item)}</small>}</span></button>
    {(item.model || canWrite) && <button type="button" className="icobtn" aria-label={t("ai.deleteChat", "Delete {title}", { title: item.title })}
      disabled={chat.running && item.id === chat.currentId} onClick={() => remove(item)}><Icon name="trash" /></button>}
  </li>;
  return <>
    <label className="ai-history-search"><Icon name="search" />
      <input aria-label={t("ai.searchChats", "Search conversations")} placeholder={t("ai.searchChats", "Search conversations")}
        value={query} onChange={(event) => setQuery(event.currentTarget.value)} disabled={!query && !rows.length && !older.length} />
    </label>
    {problem && <p className="ai-error" role="alert">{problem}</p>}
    <div className="ai-history-scroll">
      {asking.length > 0 && <section className="ai-asking" aria-label={STATE_TEXT.needs_you}><h3>{STATE_TEXT.needs_you}</h3><ul className="ai-history-list">{asking.map(line)}</ul></section>}
      {rest.length ? <ul className="ai-history-list">{rest.map(line)}</ul> : !asking.length && <p className="ai-history-empty">{t("ai.history.empty", "No conversations yet")}</p>}
      {oldRows.length > 0 && <details className="ai-history-older" open={!!query || undefined}>
        <summary>{t("ai.older", "Older chats ({count})", { count: String(oldRows.length) })}</summary>
        <p className="ai-history-empty">{t("ai.older.hint", "From before each vault had its own chats. Open one to move it into this vault.")}</p>
        <ul className="ai-history-list">{oldRows.map((item) => <li key={item.id}>
          <button type="button" className="ai-history-item" title={item.title} disabled={chat.running} onClick={() => take([item.id], true)}><span>{item.title}</span></button></li>)}</ul>
        <button type="button" className="secondary" disabled={chat.running} onClick={() => take(older.map((item) => item.id), false)}>{t("ai.older.all", "Move all to this vault")}</button>
      </details>}
    </div>
  </>;
}

/** How many things wait for the user, on the button that leads to them. */
export function Attention({ count }: { count: number }) {
  return count ? <small className="ai-badge" aria-label={t("agents.needYou", "{count} need you", { count: String(count) })}>{count}</small> : null;
}

/** Whether a new chat can start, and starting one with whoever answers now. */
function useFresh(ready: boolean) {
  const chat = useChat();
  const who = useWho();
  return {
    can: (ready || !!who.agent) && !(chat.running && !who.agent),
    start: () => { if (who.agent) setWho({ agent: who.agent, chat: null }); else startChat(currentConversation()?.agent ?? chosenAgent()); },
  };
}

/** The small chat's own buttons: the list of chats, and a new one. */
function SmallTools({ host, ready, listing, onList }: { host: NoteHost; ready: boolean; listing: boolean; onList: (open: boolean) => void }) {
  const fresh = useFresh(ready);
  const { chats: outside } = useAgents(host);
  const waiting = outside.filter((item) => item.state === "needs_you").length;
  const chats = t("ai.conversations", "Conversations");
  const label = t("ai.newChat", "New chat");
  return <>
    <button type="button" className="icobtn" aria-label={chats} title={chats} aria-pressed={listing} onClick={() => onList(!listing)}><Icon name="list" /><Attention count={waiting} /></button>
    <button type="button" className="icobtn" aria-label={label} title={label} disabled={!fresh.can} onClick={() => { fresh.start(); onList(false); }}><Icon name="plus" /></button>
  </>;
}

export function AgentWorkspace({ phone = false, ...props }: AgentProps & { phone?: boolean }) {
  const { host, notePath = null, canWrite = true, onOpen, onChanged } = props;
  const onSetup = useOpenAiSettings();
  const { assistant, ready } = useAssistant(host);
  const visible = useAiVisible(host);
  const chat = useChat();
  const { who, name, agentChat, conversation } = useShown(host);
  const [page, setPage] = useState<AiPage>("chat");
  const [history, setHistory] = useState(!phone);
  const [adding, setAdding] = useState(false);
  const [newAgent, setNewAgent] = useState(false);
  const historyTitle = t("ai.conversations", "Conversations");
  const mark = new URL("../../../assets/brand/frostflake.svg", import.meta.url).href;

  useEffect(() => {
    const arrive = () => {
      const target = takeAiTarget();
      if (!target) return;
      if (target.addAgent) setAdding(true);
      if (target.page) setPage(target.page);
      if (target.chat) {
        setPage("chat");
        const fresh = /^new:(.+)$/.exec(target.chat)?.[1];
        const found = agentsView(host).chats.find((item) => item.id === target.chat);
        if (fresh) setWho({ agent: fresh, chat: null });
        else if (found) setWho({ agent: found.agent, chat: found.id });
      }
      if (phone) setHistory(false);
    };
    arrive();
    return onOpenAi(arrive);
  }, [host, phone]);

  const here = page === "chat" ? who.agent ? who.chat : conversation?.id : null;
  const go = (next: AiPage) => { setPage(next); if (phone) setHistory(false); };
  function fresh() { if (who.agent) setWho({ agent: who.agent, chat: null }); else startChat(conversation?.agent ?? chosenAgent()); go("chat"); }
  const canChat = ready || !!who.agent;
  const ask = useAsk(host);
  const pages: { page: AiPage; icon: "spark" | "link" | "chat"; label: string }[] = [
    ...(host.aiFiles ? [{ page: "agents" as const, icon: "chat" as const, label: t("assistants.title", "Agents") }] : []),
    ...(host.aiFiles ? [{ page: "skills" as const, icon: "spark" as const, label: t("ai.skills", "Skills") }] : []),
    { page: "connections", icon: "link", label: t("ai.connections", "Connections") },
  ];
  const attention = useAttention(host);
  const showHistory = history && visible;
  const title = page !== "chat" ? pages.find((item) => item.page === page)?.label : who.agent ? agentChat?.title ?? name : conversation?.title ?? aiLabel;
  return (
    <section className={`ai-workspace${phone ? " phone" : ""}${showHistory ? " history-open" : ""}`} aria-label={aiLabel}>
      {showHistory && <aside aria-label={historyTitle} className="ai-history">
        <header className="ai-history-head">
          {phone && <button type="button" className="icobtn" aria-label={t("ai.backToChat", "Back to chat")}
            title={t("ai.backToChat", "Back to chat")} onClick={() => setHistory(false)}><Icon name="chevron" className="ai-back" /></button>}
          <h2>{historyTitle}</h2>
          <button type="button" className="icobtn" aria-label={t("ai.newChat", "New chat")} title={t("ai.newChat", "New chat")}
            disabled={!canChat || (chat.running && !who.agent)} onClick={fresh}><Icon name="plus" /></button>
        </header>
        <ChatList host={host} canWrite={canWrite} here={here} onPicked={() => go("chat")} />
        <nav className="ai-history-foot" aria-label={t("ai.workspaceTools", "Workspace")}>
          {pages.map((item) => <button key={item.page} type="button" className={page === item.page ? "on" : undefined} aria-current={page === item.page ? "page" : undefined}
            onClick={() => go(page === item.page ? "chat" : item.page)}><Icon name={item.icon} /><span>{item.label}</span></button>)}
          <button type="button" onClick={onSetup}><Icon name="gear" /><span>{t("ai.settings", "AI settings")}</span></button>
        </nav>
      </aside>}
      <div className="ai-thread">
        <header className="ai-thread-head">
          {visible && <button type="button" className="icobtn" aria-label={historyTitle} title={historyTitle}
            aria-expanded={showHistory} onClick={() => setHistory(!history)}><Icon name="panel" />{!showHistory && <Attention count={attention} />}</button>}
          <div className="ai-thread-title"><b>{title}</b>
            {page === "chat" && visible && <WhoPicker host={host} canWrite={canWrite} onAddAgent={() => setAdding(true)} onNewAgent={() => { setNewAgent(true); go("agents"); }} onSetup={onSetup} />}</div>
          {page !== "chat" ? <button type="button" className="secondary" onClick={() => setPage("chat")}>{t("ai.backToChat", "Back to chat")}</button>
            : canChat && (conversation || agentChat) && <button type="button" className="icobtn" aria-label={t("ai.newChat", "New chat")} title={t("ai.newChat", "New chat")}
              disabled={chat.running && !who.agent} onClick={fresh}><Icon name="plus" /></button>}
        </header>
        {page !== "chat" ? <Suspense fallback={<p className="ai-quiet ai-page">{t("common.loading", "Loading…")}</p>}>
          <AiPages page={page} startNew={newAgent} onStarted={() => setNewAgent(false)} host={host} notePath={notePath} canWrite={canWrite} onOpen={onOpen} onChanged={onChanged} onSetup={onSetup} onAddAgent={() => setAdding(true)} /></Suspense>
          : <>
            {agentChat || conversation?.entries.length ? <Shown {...props} />
              : <div className="ai-home">
                <img className="ai-mark" src={mark} alt="" />
                <h2>{who.agent ? t("agents.greeting", "What should {name} do?", { name })
                  : assistant.id !== FROSTY ? t("assistants.greeting", "What can {name} do for you?", { name: assistant.name }) : t("ai.greeting", "What are we thinking about?")}</h2>
                <p>{who.agent ? t("agents.greetingText", "Your message is kept in this vault and reaches it by sync. The answer comes back the same way, even when you close the app.")
                  : ready ? t("ai.greetingReady2", "Ask about your notes, draft something new, or ask for changes. It searches and reads your vault.")
                  : ask ? t("ai.greetingAsk", "One question first.")
                  : t("ai.greetingSetup", "Connect a model to chat with your notes: a local server such as Ollama, or a provider with your key.")}</p>
                {!canChat && !ask && <div className="ai-page-actions"><button type="button" className="primary" onClick={onSetup}>{t("ai.setup", "Set up AI")}</button>
                  {host.aiFiles && canWrite && <button type="button" className="link" onClick={() => setAdding(true)}>{t("agents.addInstead", "Connect your own agent instead")}</button>}</div>}
                {ready && !who.agent && <Starters {...props} />}
              </div>}
            {ask}
            {canChat && <Composer host={host} notePath={notePath} onChanged={onChanged} ready={ready} />}
          </>}
      </div>
      {adding && <Suspense fallback={null}><AddAgent host={host} onClose={() => setAdding(false)} /></Suspense>}
    </section>
  );
}

/** The same conversation in the phone's sheet over a note, with that note attached. */
export function AgentSheetBody(props: AgentProps) {
  const { agentChat, conversation, who } = useShown(props.host);
  const { ready } = useAssistant(props.host);
  const [listing, setListing] = useState(false);
  const ask = useAsk(props.host);
  return <div className="agent-sheet">
    <div className="agent-small-tools"><b>{listing ? t("ai.conversations", "Conversations") : agentChat?.title ?? conversation?.title ?? t("ai.newChat", "New chat")}</b>
      <SmallTools host={props.host} ready={ready} listing={listing} onList={setListing} /></div>
    {listing ? <div className="ai-small-list"><ChatList host={props.host} canWrite={props.canWrite ?? true} here={who.agent ? who.chat : conversation?.id} onPicked={() => setListing(false)} /></div>
      : agentChat || conversation?.entries.length ? <Shown {...props} compact /> : ready && !who.agent ? <Starters {...props} onlyNote /> : <div />}
    {ask}
    <Composer host={props.host} notePath={props.notePath} onChanged={props.onChanged} ready={ready} compact />
  </div>;
}

/** The chat under the context panel; shown only while someone can answer. */
export function AgentDock({ open, onToggle, onExpand, ...props }: AgentProps & {
  open: boolean; onToggle: () => void; onExpand: () => void;
}) {
  const { assistant, ready } = useAssistant(props.host);
  const attention = useAttention(props.host);
  const { agentChat, conversation, name, who } = useShown(props.host);
  const [listing, setListing] = useState(false);
  const expand = t("ai.openWorkspace", "Open AI workspace");
  const ask = useAsk(props.host);
  return (
    <section className="agent-dock panel" aria-label={aiLabel}>
      <div className="agent-header">
        <button type="button" className="agent-toggle" aria-expanded={open} onClick={onToggle}>
          <Icon name="chat" /><b>{aiLabel}</b><small>{name || assistant.name}</small><Attention count={open ? 0 : attention} /><Icon name="chevron" />
        </button>
        {open && <SmallTools host={props.host} ready={ready} listing={listing} onList={setListing} />}
        <button type="button" className="icobtn" title={expand} aria-label={expand} onClick={onExpand}><Icon name="square" /></button>
      </div>
      {open && <>
        {listing ? <div className="ai-small-list"><ChatList host={props.host} canWrite={props.canWrite ?? true} here={who.agent ? who.chat : conversation?.id} onPicked={() => setListing(false)} /></div>
          : agentChat || conversation?.entries.length ? <Shown {...props} compact />
          : <div className="ai-empty"><Icon name="chat" /><span>{t("ai.dockHint", "Ask anything about your notes.")}</span></div>}
        {ask}
        <Composer host={props.host} notePath={props.notePath} onChanged={props.onChanged} ready={ready} compact />
      </>}
    </section>
  );
}

/** Whether someone can answer in the small chat: a set-up model, or an agent. */
export function useAiAnswers(host: NoteHost | undefined): boolean {
  const { ready } = useAssistant(host);
  const who = useWho();
  const { cards } = useAgents(host);
  const only = !ready && !who.agent ? cards.find((card) => !cutOff(card))?.name : undefined;
  // Without a model, the first agent is the one to talk to.
  useEffect(() => { if (only) setWho({ agent: only, chat: null }); }, [only]);
  return !!host && (ready || !!who.agent);
}
