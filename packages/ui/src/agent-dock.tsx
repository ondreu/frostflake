import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { agentTitle, agentsView, refreshAgents, seenText, type AgentChat } from "./ai-agents";
import { chatsNotKept, currentConversation, deleteChat, newChat, olderChats, selectChat, takeOlderChats, sendMessage, type Conversation } from "./ai-chat-store";
import { splitEventPath, CHATS_FOLDER } from "./ai-files";
import { Composer } from "./ai-composer";
import { onOpenAi, takeAiTarget, type AiPage } from "./ai-open";
import { useAiSetup } from "./ai-settings";
import { AgentThread, Thread } from "./ai-thread";
import { setWho, useAiVisible, useChat, useWho } from "./ai-view";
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
const AddAgent = lazy(() => import("./ai-add-agent"));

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
    await sendMessage({ host, text: prompt, note, daily, inbox, changed: onChanged });
  }
  return <div className="ai-starters">{shown.map((item) => <button key={item.label} type="button" disabled={chat.running}
    onClick={() => void start(item.prompt, item.note)}><Icon name="chat" /><span>{item.label}</span><Icon name="chevron" /></button>)}</div>;
}

/** Who the chat talks to, whether it is there, and the menu to choose another. */
function WhoPicker({ host, canWrite, onAddAgent, onSetup }: { host: NoteHost; canWrite: boolean; onAddAgent: () => void; onSetup: () => void }) {
  const { ready, config } = useAiSetup();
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
  const status = who.agent ? `${agentTitle(card, who.agent)}, ${seenText(card).text.replace(/^Seen|^Not/, (word) => word.toLowerCase())}`
    : !ready ? disconnected : chat.running ? t("ai.thinking", "Working…") : config.model;
  if (!cards.length && !(host.aiFiles && canWrite)) return <small role="status">{status}</small>;
  const pick = (agent: string | null) => { setOpen(false); if (agent !== who.agent) setWho({ agent, chat: null }); };
  const items = [
    ready ? { id: "model", label: config.model, hint: t("ai.who.now", "answers now"), icon: "spark" as const, checked: !who.agent, onSelect: () => pick(null) }
      : { id: "setup", label: t("ai.setup", "Set up AI"), hint: undefined, icon: "spark" as const, checked: false, onSelect: () => { setOpen(false); onSetup(); } },
    ...cards.map((item) => ({ id: item.name, label: agentTitle(item, item.name), hint: seenText(item).text, icon: "server" as const, checked: who.agent === item.name, onSelect: () => pick(item.name) })),
    ...(host.aiFiles && canWrite ? [{ id: "add", label: t("agents.addMenu", "Add an agent…"), hint: undefined, icon: "plus" as const, checked: false, onSelect: () => { setOpen(false); onAddAgent(); } }] : []),
  ];
  return <div className="ai-plus ai-who" ref={box} onKeyDown={(event) => { if (event.key === "Escape" && open) { event.stopPropagation(); setOpen(false); } }}>
    <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={t("ai.who", "Who answers: {name}", { name: status })} onClick={() => setOpen(!open)}><small role="status">{status}</small><Icon name="chevron" /></button>
    {open && !phone && <div className="ai-menu down start" role="menu" aria-label={t("connections.who", "Who answers")}>{items.map((item) =>
      <button key={item.id} type="button" role="menuitemradio" aria-checked={item.checked} onClick={item.onSelect}><Icon name={item.checked ? "check" : item.icon} /><span>{item.label}</span>{item.hint && <small>{item.hint}</small>}</button>)}</div>}
    {open && phone && <SheetMenu title={t("connections.who", "Who answers")} items={items} onClose={() => setOpen(false)} />}
  </div>;
}

/** The shown conversation, with the model or with an agent. */
function useShown(host: NoteHost) {
  useChat();
  const who = useWho();
  const { cards, chats } = useAgents(host);
  const agentChat = who.agent && who.chat ? chats.find((item) => item.id === who.chat) ?? null : null;
  const name = who.agent ? cards.find((card) => card.name === who.agent)?.label || who.agent : "";
  return { who, name, agentChat, conversation: who.agent ? null : currentConversation() };
}

function Shown({ compact = false, ...props }: AgentProps & { compact?: boolean }) {
  const { agentChat, name, conversation } = useShown(props.host);
  const shared = { host: props.host, notePath: props.notePath ?? "", onOpen: props.onOpen, onChanged: props.onChanged, onHearth: props.onHearth, compact };
  if (agentChat) return <AgentThread key={agentChat.id} chat={agentChat} name={name} {...shared} />;
  if (conversation?.entries.length) return <>
    <Thread key={conversation.id} entries={conversation.entries} {...shared} />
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
  const { chats } = useAgents(host);
  const [query, setQuery] = useState("");
  const [problem, setProblem] = useState("");
  const older = olderChats();
  const match = (title: string) => !query || title.toLowerCase().includes(query.toLowerCase());
  const rows: Row[] = [
    ...chat.conversations.filter((item) => item.entries.length).map((item) => ({ id: item.id, title: item.title, updated: item.updated, model: item })),
    ...chats.map((item) => ({ id: item.id, title: item.title, updated: item.updated, agent: item })),
  ].filter((item) => match(item.title)).sort((a, b) => b.updated - a.updated);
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
  return <>
    <label className="ai-history-search"><Icon name="search" />
      <input aria-label={t("ai.searchChats", "Search conversations")} placeholder={t("ai.searchChats", "Search conversations")}
        value={query} onChange={(event) => setQuery(event.currentTarget.value)} disabled={!query && !rows.length && !older.length} />
    </label>
    {problem && <p className="ai-error" role="alert">{problem}</p>}
    <div className="ai-history-scroll">
      {rows.length ? <ul className="ai-history-list">
        {rows.map((item) => <li key={item.id} className={item.id === here ? "current" : undefined}>
          <button type="button" className="ai-history-item" aria-current={item.id === here || undefined} title={item.agent ? `${item.title} (${agentTitle(undefined, item.agent.agent)})` : item.title}
            disabled={chat.running && !!item.model} onClick={() => pick(item)}>{item.agent && <Icon name="server" />}<span>{item.title}</span></button>
          {(item.model || canWrite) && <button type="button" className="icobtn" aria-label={t("ai.deleteChat", "Delete {title}", { title: item.title })}
            disabled={chat.running && item.id === chat.currentId} onClick={() => remove(item)}><Icon name="trash" /></button>}
        </li>)}
      </ul> : <p className="ai-history-empty">{t("ai.history.empty", "No conversations yet")}</p>}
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

/** Whether a new chat can start, and starting one with whoever answers now. */
function useFresh(ready: boolean) {
  const chat = useChat();
  const who = useWho();
  return {
    can: (ready || !!who.agent) && !(chat.running && !who.agent),
    start: () => { if (who.agent) setWho({ agent: who.agent, chat: null }); else newChat(); },
  };
}

/** The small chat's own buttons: the list of chats, and a new one. */
function SmallTools({ ready, listing, onList }: { ready: boolean; listing: boolean; onList: (open: boolean) => void }) {
  const fresh = useFresh(ready);
  const chats = t("ai.conversations", "Conversations");
  const label = t("ai.newChat", "New chat");
  return <>
    <button type="button" className="icobtn" aria-label={chats} title={chats} aria-pressed={listing} onClick={() => onList(!listing)}><Icon name="list" /></button>
    <button type="button" className="icobtn" aria-label={label} title={label} disabled={!fresh.can} onClick={() => { fresh.start(); onList(false); }}><Icon name="plus" /></button>
  </>;
}

export function AgentWorkspace({ phone = false, ...props }: AgentProps & { phone?: boolean }) {
  const { host, notePath = null, canWrite = true, onOpen, onChanged } = props;
  const onSetup = useOpenAiSettings();
  const { ready } = useAiSetup();
  const visible = useAiVisible(host);
  const chat = useChat();
  const { chats } = useAgents(host);
  const { who, name, agentChat, conversation } = useShown(host);
  const [page, setPage] = useState<AiPage>("chat");
  const [history, setHistory] = useState(!phone);
  const [adding, setAdding] = useState(false);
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
  function fresh() { if (who.agent) setWho({ agent: who.agent, chat: null }); else newChat(); go("chat"); }
  const canChat = ready || !!who.agent;
  const pages: { page: AiPage; icon: "spark" | "link" | "board"; label: string }[] = [
    ...(host.aiFiles ? [{ page: "skills" as const, icon: "spark" as const, label: t("ai.skills", "Skills") }] : []),
    { page: "connections", icon: "link", label: t("ai.connections", "Connections") },
    ...(host.aiFiles ? [{ page: "work" as const, icon: "board" as const, label: t("agents.work", "Agent work") }] : []),
  ];
  const attention = chats.filter((item) => item.state === "needs_you").length;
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
            onClick={() => go(page === item.page ? "chat" : item.page)}><Icon name={item.icon} /><span>{item.label}</span>
            {item.page === "work" && attention > 0 && <small className="ai-badge" aria-label={t("agents.needYou", "{count} need you", { count: String(attention) })}>{attention}</small>}</button>)}
          <button type="button" onClick={onSetup}><Icon name="gear" /><span>{t("ai.settings", "AI settings")}</span></button>
        </nav>
      </aside>}
      <div className="ai-thread">
        <header className="ai-thread-head">
          {visible && <button type="button" className="icobtn" aria-label={historyTitle} title={historyTitle}
            aria-expanded={showHistory} onClick={() => setHistory(!history)}><Icon name="panel" /></button>}
          <div className="ai-thread-title"><b>{title}</b>
            {page === "chat" && visible && <WhoPicker host={host} canWrite={canWrite} onAddAgent={() => setAdding(true)} onSetup={onSetup} />}</div>
          {page !== "chat" ? <button type="button" className="secondary" onClick={() => setPage("chat")}>{t("ai.backToChat", "Back to chat")}</button>
            : canChat && (conversation || agentChat) && <button type="button" className="icobtn" aria-label={t("ai.newChat", "New chat")} title={t("ai.newChat", "New chat")}
              disabled={chat.running && !who.agent} onClick={fresh}><Icon name="plus" /></button>}
        </header>
        {page !== "chat" ? <Suspense fallback={<p className="ai-quiet ai-page">{t("common.loading", "Loading…")}</p>}>
          <AiPages page={page} host={host} notePath={notePath} canWrite={canWrite} onOpen={onOpen} onChanged={onChanged} onSetup={onSetup} onAddAgent={() => setAdding(true)} /></Suspense>
          : <>
            {agentChat || conversation?.entries.length ? <Shown {...props} />
              : <div className="ai-home">
                <img className="ai-mark" src={mark} alt="" />
                <h2>{who.agent ? t("agents.greeting", "What should {name} do?", { name }) : t("ai.greeting", "What are we thinking about?")}</h2>
                <p>{who.agent ? t("agents.greetingText", "Your message is kept in this vault and reaches it by sync. The answer comes back the same way, even when you close the app.")
                  : ready ? t("ai.greetingReady2", "Ask about your notes, draft something new, or ask for changes. It searches and reads your vault.")
                  : t("ai.greetingSetup", "Connect a model to chat with your notes: a local server such as Ollama, or a provider with your key.")}</p>
                {!canChat && <div className="ai-page-actions"><button type="button" className="primary" onClick={onSetup}>{t("ai.setup", "Set up AI")}</button>
                  {host.aiFiles && canWrite && <button type="button" className="link" onClick={() => setAdding(true)}>{t("agents.addInstead", "Add an agent instead")}</button>}</div>}
                {ready && !who.agent && <Starters {...props} />}
              </div>}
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
  const { ready } = useAiSetup();
  const [listing, setListing] = useState(false);
  return <div className="agent-sheet">
    <div className="agent-small-tools"><b>{listing ? t("ai.conversations", "Conversations") : agentChat?.title ?? conversation?.title ?? t("ai.newChat", "New chat")}</b>
      <SmallTools ready={ready} listing={listing} onList={setListing} /></div>
    {listing ? <div className="ai-small-list"><ChatList host={props.host} canWrite={props.canWrite ?? true} here={who.agent ? who.chat : conversation?.id} onPicked={() => setListing(false)} /></div>
      : agentChat || conversation?.entries.length ? <Shown {...props} compact /> : ready && !who.agent ? <Starters {...props} onlyNote /> : <div />}
    <Composer host={props.host} notePath={props.notePath} onChanged={props.onChanged} ready={ready} compact />
  </div>;
}

/** The chat under the context panel; shown only while someone can answer. */
export function AgentDock({ open, onToggle, onExpand, ...props }: AgentProps & {
  open: boolean; onToggle: () => void; onExpand: () => void;
}) {
  const { config, ready } = useAiSetup();
  const chat = useChat();
  const { agentChat, conversation, name, who } = useShown(props.host);
  const [listing, setListing] = useState(false);
  const expand = t("ai.openWorkspace", "Open AI workspace");
  return (
    <section className="agent-dock panel" aria-label={aiLabel}>
      <div className="agent-header">
        <button type="button" className="agent-toggle" aria-expanded={open} onClick={onToggle}>
          <Icon name="chat" /><b>{aiLabel}</b><small>{name || (chat.running ? t("ai.thinking", "Working…") : config.model)}</small><Icon name="chevron" />
        </button>
        {open && <SmallTools ready={ready} listing={listing} onList={setListing} />}
        <button type="button" className="icobtn" title={expand} aria-label={expand} onClick={onExpand}><Icon name="square" /></button>
      </div>
      {open && <>
        {listing ? <div className="ai-small-list"><ChatList host={props.host} canWrite={props.canWrite ?? true} here={who.agent ? who.chat : conversation?.id} onPicked={() => setListing(false)} /></div>
          : agentChat || conversation?.entries.length ? <Shown {...props} compact />
          : <div className="ai-empty"><Icon name="chat" /><span>{t("ai.dockHint", "Ask anything about your notes.")}</span></div>}
        <Composer host={props.host} notePath={props.notePath} onChanged={props.onChanged} ready={ready} compact />
      </>}
    </section>
  );
}

/** Whether someone can answer in the small chat: a set-up model, or an agent. */
export function useAiAnswers(host: NoteHost | undefined): boolean {
  const { ready } = useAiSetup();
  const who = useWho();
  const { cards } = useAgents(host);
  const only = !ready && !who.agent ? cards[0]?.name : undefined;
  // Without a model, the first agent is the one to talk to.
  useEffect(() => { if (only) setWho({ agent: only, chat: null }); }, [only]);
  return !!host && (ready || !!who.agent);
}
