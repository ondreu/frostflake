import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { writeAiConfig } from "./ai-config";
import {
  chatState, currentConversation, decideChange, decideShare, deleteChat, newChat, selectChat, sendMessage, stopChat, subscribeChat,
  undoChange, type Entry,
} from "./ai-chat-store";
import { useAiSetup } from "./ai-settings";
import { resolvePath, toolSpecs } from "./ai-tools";
import { CardMarkdown } from "./canvas-card";
import type { NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { useSettings } from "./settings";

export const aiLabel = t("ai.title", "AI");
export const disconnected = t("ai.notConnected", "Not connected");

/** What the chat needs from the app around it. */
export type AgentProps = {
  host: NoteHost;
  /** The note open in the editor, offered as context. */
  notePath?: string | null;
  onOpen: (path: string) => void;
  /** A change was written or undone in this note. */
  onChanged?: (path: string) => void;
};

function useOpenAiSettings() {
  const { open } = useSettings();
  return () => open("ai");
}

function useChat() {
  return useSyncExternalStore(subscribeChat, chatState, chatState);
}

const plannedTools: { icon: "file" | "link"; label: string }[] = [
  { icon: "file", label: t("ai.skills", "Skills") },
  { icon: "link", label: t("ai.connections", "Connections") },
];

/** Unsent Composer text lives outside the mounted component, per conversation or note. */
const composerDrafts = new Map<string, string>();
function composerDraftKey(conversationId: string | null | undefined, notePath?: string | null): string {
  return conversationId ? `chat:${conversationId}` : `note:${notePath ?? ""}`;
}
function readComposerDraft(key: string): string { return composerDrafts.get(key) ?? ""; }
function writeComposerDraft(key: string, text: string): void {
  if (text) composerDrafts.set(key, text);
  else composerDrafts.delete(key);
}

const STARTERS = [
  { label: t("ai.starter.summarize", "Summarize the open note"), prompt: "Summarize the open note in a few bullet points, then suggest notes it should link to.", note: true },
  { label: t("ai.starter.related", "Find related notes"), prompt: "Find notes related to the open note and explain in one line each how they relate.", note: true },
  { label: t("ai.starter.plan", "Plan my day"), prompt: "Look at my open tasks and today's daily note, and propose a short plan for today.", note: false },
  { label: t("ai.starter.organise", "Tidy up a folder"), prompt: "Look at my vault's folders and tags and suggest how to organise them better. Do not change anything yet.", note: false },
];

function Diff({ before, after }: { before: string; after: string }) {
  return <div className="ai-diff">
    {before && <pre className="ai-diff-before" aria-label={t("ai.change.before", "Before")}>{before}</pre>}
    <pre className="ai-diff-after" aria-label={t("ai.change.after", "After")}>{after}</pre>
  </div>;
}

function ChangeCard({ entry, onOpen, onChanged }: { entry: Extract<Entry, { kind: "change" }>; onOpen: (path: string) => void; onChanged?: (path: string) => void }) {
  const status: Record<string, string> = {
    pending: t("ai.change.pending", "Waiting for you"),
    applying: t("ai.change.applying", "Writing…"),
    applied: t("ai.change.applied", "Applied"),
    declined: t("ai.change.declined", "Not applied"),
    undone: t("ai.change.undone", "Undone"),
    failed: t("ai.change.failed", "Could not be written"),
  };
  const isMove = entry.title.startsWith("Move ");
  return (
    <article className={`ai-change ${entry.status}`} aria-label={entry.title}>
      <header>
        <Icon name="file" />
        <b>{entry.title}</b>
        <small role="status">{status[entry.status]}</small>
      </header>
      {isMove ? <p className="ai-change-move">{entry.preview.before} → {entry.preview.after}</p>
        : <Diff before={entry.preview.before} after={entry.preview.after} />}
      {entry.note && <p className="ai-change-note">{entry.note}</p>}
      <footer>
        {entry.status === "pending" && <>
          <button type="button" className="primary" onClick={() => void decideChange(entry.id, true)}>{t("ai.change.apply", "Apply")}</button>
          <button type="button" className="secondary" onClick={() => void decideChange(entry.id, false)}>{t("ai.change.discard", "Discard")}</button>
        </>}
        {entry.status === "applied" && entry.canUndo && <button type="button" className="secondary"
          onClick={() => void undoChange(entry.id, onChanged)}>{t("ai.change.undo", "Undo")}</button>}
        {(entry.status === "applied" || entry.status === "undone") && !isMove && <button type="button" className="link"
          onClick={() => onOpen(entry.preview.path)}>{t("ai.change.open", "Open note")}</button>}
      </footer>
    </article>
  );
}

/** "1,234 characters", the size a consent card names. */
function characters(count: number): string {
  return count === 1 ? t("ai.share.char", "1 character") : t("ai.share.chars", "{count} characters", { count: count.toLocaleString("en-US") });
}

/** Which vault content would leave the device, to which host, and how much; nothing goes until Send. */
function ShareCard({ entry, onOpen }: { entry: Extract<Entry, { kind: "share" }>; onOpen: (path: string) => void }) {
  const total = entry.items.reduce((sum, item) => sum + item.size, 0);
  const title = entry.status === "pending" ? t("ai.share.ask", "Send to {host}?", { host: entry.destination })
    : entry.status === "sent" ? t("ai.share.sent", "Sent to {host}", { host: entry.destination })
    : t("ai.share.withheld", "Not sent to {host}", { host: entry.destination });
  return (
    <article className={`ai-share ${entry.status}`} aria-label={title}>
      <header><Icon name="shield" /><b>{title}</b><small>{characters(total)}</small></header>
      {entry.previous && <p className="ai-share-note">{t("ai.share.previous",
        "This conversation was sent to {host} until now. The address changed, so what it holds is asked about again.", { host: entry.previous })}</p>}
      <ul>{entry.items.map((item, index) => <li key={index}>
        <span>{item.label}</span>
        {item.paths.slice(0, 6).map((path) => <button key={path} type="button" className="link" onClick={() => onOpen(path)}>
          {(path.split("/").pop() ?? path).replace(/\.md$/, "")}</button>)}
        {item.paths.length > 6 && <small>+{item.paths.length - 6}</small>}
        <small className="ai-share-size">{characters(item.size)}</small>
      </li>)}</ul>
      {entry.status === "pending" && <footer>
        <button type="button" className="primary" onClick={() => decideShare(entry.id, true)}>{t("ai.share.send", "Send")}</button>
        <button type="button" className="secondary" onClick={() => decideShare(entry.id, false)}>{t("ai.share.keep", "Don't send")}</button>
      </footer>}
    </article>
  );
}

function Message({ entry, host, notePath, follow, onOpen, onChanged }: {
  entry: Entry; host: NoteHost; notePath: string; follow: (target: string) => void; onOpen: (path: string) => void; onChanged?: (path: string) => void;
}) {
  const ctx = useMemo(() => ({
    host, notePath, settings: { relativeDates: false, loadRemote: false }, follow, openPath: (path: string) => onOpen(path),
  }), [host, notePath, follow, onOpen]);
  switch (entry.kind) {
    case "user":
      return <div className="ai-msg user">
        {entry.attached && <span className="ai-attached"><Icon name="file" />{entry.attached.replace(/\.md$/, "")}</span>}
        <p>{entry.text}</p>
      </div>;
    case "assistant":
      return <div className="ai-msg assistant" aria-busy={entry.streaming || undefined}>
        {entry.streaming ? <p className="ai-streaming">{entry.text}</p> : <CardMarkdown text={entry.text} ctx={ctx} />}
      </div>;
    case "activity":
      return <div className="ai-activity"><Icon name="search" /><span>{entry.label}</span>
        {entry.paths.slice(0, 4).map((path) => <button key={path} type="button" className="link" onClick={() => onOpen(path)}>
          {(path.split("/").pop() ?? path).replace(/\.md$/, "")}</button>)}
        {entry.paths.length > 4 && <small>+{entry.paths.length - 4}</small>}
      </div>;
    case "change":
      return <ChangeCard entry={entry} onOpen={onOpen} onChanged={onChanged} />;
    case "share":
      return <ShareCard entry={entry} onOpen={onOpen} />;
    case "error":
      return <p className="ai-error" role="alert">{entry.text}</p>;
  }
}

function Thread({ entries, host, notePath, onOpen, onChanged, compact = false }: {
  entries: Entry[]; host: NoteHost; notePath: string; onOpen: (path: string) => void; onChanged?: (path: string) => void; compact?: boolean;
}) {
  const end = useRef<HTMLDivElement>(null);
  const follow = useMemo(() => (target: string) => {
    void resolvePath(host, target).then((path) => { if (path) onOpen(path); });
  }, [host, onOpen]);
  const last = entries[entries.length - 1];
  useEffect(() => { end.current?.scrollIntoView?.({ block: "end" }); }, [entries.length, last?.kind === "assistant" ? last.text.length : 0]);
  return <div className={`ai-messages${compact ? " compact" : ""}`} role="log" aria-label={t("ai.messages", "Messages")} aria-live="polite">
    {entries.map((entry) => <Message key={entry.id} entry={entry} host={host} notePath={notePath} follow={follow} onOpen={onOpen} onChanged={onChanged} />)}
    <div ref={end} />
  </div>;
}

function Composer({ host, notePath, onChanged, ready, onSetup, compact = false, autoFocus = false }: {
  host: NoteHost; notePath?: string | null; onChanged?: (path: string) => void; ready: boolean; onSetup?: () => void; compact?: boolean; autoFocus?: boolean;
}) {
  const { config } = useAiSetup();
  const { running } = useChat();
  const conversation = currentConversation();
  const key = composerDraftKey(conversation?.id, notePath);
  const [text, setTextState] = useState(() => readComposerDraft(key));
  const setText = (next: string) => { setTextState(next); writeComposerDraft(key, next); };
  useEffect(() => { setTextState(readComposerDraft(key)); }, [key]);
  const [skipNote, setSkipNote] = useState<string | null>(null);
  const attach = ready && config.attachOpenNote && notePath && /\.md$/i.test(notePath) && skipNote !== notePath ? notePath : null;
  async function send(message = text) {
    if (!ready || running || !message.trim()) return;
    setText("");
    const note = attach ? await host.readNote(attach).then((snapshot) => ({ path: snapshot.path, source: snapshot.source }), () => null) : null;
    await sendMessage({ host, text: message, note, changed: onChanged });
  }
  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  }
  return (
    <form className={`ai-composer${compact ? " compact" : ""}`} onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <textarea aria-label={t("ai.message", "Message")} rows={compact ? 1 : 2} value={text} disabled={!ready} autoFocus={autoFocus}
        placeholder={ready ? t("ai.placeholder", "Ask about your notes, or ask for a change…") : t("ai.notConnectedHint", "Connect a model in Settings → AI to chat.")}
        onChange={(event) => setText(event.currentTarget.value)} onKeyDown={onKey} />
      <div className="ai-composer-foot">
        {attach ? <span className="ai-attach-chip"><Icon name="file" />{attach.split("/").pop()?.replace(/\.md$/, "")}
          <button type="button" className="icobtn" aria-label={t("ai.detach", "Don't send the open note")} onClick={() => setSkipNote(attach)}><Icon name="x" /></button>
        </span> : <small>{ready
          ? config.writeMode === "read" ? t("ai.mode.readShort", "Read only") : t("ai.mode.confirmShort", "Changes wait for you")
          : <button type="button" className="link" onClick={onSetup}>{t("ai.setup", "Set up AI")}</button>}</small>}
        {running
          ? <button type="button" className="secondary ai-stop" onClick={stopChat}><Icon name="square" />{t("ai.stop", "Stop")}</button>
          : <button type="submit" className="icobtn ai-send" disabled={!ready || !text.trim()} aria-label={t("ai.send", "Send message")}><Icon name="arrowUp" /></button>}
      </div>
    </form>
  );
}

function ToolsPanel({ host, onSetup }: { host: NoteHost; onSetup?: () => void }) {
  const { config } = useAiSetup();
  const tools = toolSpecs(host, config.writeMode);
  return <div className="ai-tools-list" role="region" aria-label={t("ai.tools", "Tools")}>
    <p>{config.writeMode === "read" ? t("ai.tools.read", "The AI can read and search; changing notes is off.")
      : t("ai.tools.write", "Every change shows up as a card first.")}</p>
    <ul>{tools.map((tool) => <li key={tool.name}><code>{tool.name}</code></li>)}</ul>
    <div className="seg" role="group" aria-label={t("ai.writes", "AI changes")}>
      {(["read", "confirm"] as const).map((mode) => <button key={mode} type="button" aria-pressed={config.writeMode === mode}
        onClick={() => writeAiConfig({ writeMode: mode })}>{mode === "read" ? t("ai.mode.read", "Read only") : t("ai.mode.confirm", "Ask first")}</button>)}
    </div>
    {onSetup && <button type="button" className="link" onClick={onSetup}>{t("ai.settings", "AI settings")}</button>}
  </div>;
}

export function AgentWorkspace({ phone = false, host, notePath = null, onOpen, onChanged }: AgentProps & { phone?: boolean }) {
  const onSetup = useOpenAiSettings();
  const { ready, config } = useAiSetup();
  const chat = useChat();
  const conversation = currentConversation();
  const [history, setHistory] = useState(!phone);
  const [tools, setTools] = useState(false);
  const [query, setQuery] = useState("");
  const historyTitle = t("ai.conversations", "Conversations");
  const mark = new URL("../../../assets/brand/frostflake.svg", import.meta.url).href;
  const shown = chat.conversations.filter((item) => item.entries.length && (!query || item.title.toLowerCase().includes(query.toLowerCase())));
  const open = (path: string) => { onOpen(path); };
  const pick = (id: string | null) => { if (id) selectChat(id); else newChat(); if (phone) setHistory(false); };
  async function starter(prompt: string, withNote: boolean) {
    if (!ready || chat.running) return;
    const note = withNote && notePath && /\.md$/i.test(notePath)
      ? await host.readNote(notePath).then((snapshot) => ({ path: snapshot.path, source: snapshot.source }), () => null) : null;
    await sendMessage({ host, text: prompt, note, changed: onChanged });
  }
  const status = !ready ? disconnected : chat.running ? t("ai.thinking", "Working…") : config.model;
  return (
    <section className={`ai-workspace${phone ? " phone" : ""}${history ? " history-open" : ""}`} aria-label={aiLabel}>
      {history && <aside aria-label={historyTitle} className="ai-history">
        <header className="ai-history-head">
          {phone && <button type="button" className="icobtn" aria-label={t("ai.backToChat", "Back to chat")}
            title={t("ai.backToChat", "Back to chat")} onClick={() => setHistory(false)}><Icon name="chevron" className="ai-back" /></button>}
          <h2>{historyTitle}</h2>
          <button type="button" className="icobtn" aria-label={t("ai.newChat", "New chat")} title={t("ai.newChat", "New chat")}
            disabled={!ready || chat.running} onClick={() => pick(null)}><Icon name="plus" /></button>
        </header>
        <label className="ai-history-search"><Icon name="search" />
          <input aria-label={t("ai.searchChats", "Search conversations")} placeholder={t("ai.searchChats", "Search conversations")}
            value={query} onChange={(event) => setQuery(event.currentTarget.value)} disabled={!chat.conversations.length} />
        </label>
        {shown.length ? <ul className="ai-history-list">
          {shown.map((item) => <li key={item.id} className={item.id === chat.currentId ? "current" : undefined}>
            <button type="button" className="ai-history-item" aria-current={item.id === chat.currentId || undefined}
              disabled={chat.running} onClick={() => pick(item.id)}>{item.title}</button>
            <button type="button" className="icobtn" aria-label={t("ai.deleteChat", "Delete {title}", { title: item.title })}
              disabled={chat.running && item.id === chat.currentId} onClick={() => deleteChat(item.id)}><Icon name="trash" /></button>
          </li>)}
        </ul> : <p className="ai-history-empty">{t("ai.history.empty", "No conversations yet")}</p>}
        <div className="ai-history-foot">
          <small className="ai-history-label">{t("ai.workspaceTools", "Workspace")}</small>
          <button type="button" aria-expanded={tools} onClick={() => setTools(!tools)} disabled={!ready}><Icon name="list" /><span>{t("ai.tools", "Tools")}</span></button>
          {tools && ready && <ToolsPanel host={host} onSetup={onSetup} />}
          {plannedTools.map(({ icon, label }) => <button key={label} type="button" disabled>
            <Icon name={icon} /><span>{label}</span><small className="ai-planned-tag">{t("ai.planned", "Planned")}</small>
          </button>)}
          <button type="button" onClick={onSetup} disabled={!onSetup}><Icon name="gear" /><span>{t("ai.settings", "AI settings")}</span></button>
        </div>
      </aside>}
      <div className="ai-thread">
        <header className="ai-thread-head">
          <button type="button" className="icobtn" aria-label={historyTitle} title={historyTitle}
            aria-expanded={history} onClick={() => setHistory(!history)}><Icon name="panel" /></button>
          <div className="ai-thread-title"><b>{conversation?.title ?? aiLabel}</b><small role="status">{status}</small></div>
          {ready && conversation && <button type="button" className="icobtn" aria-label={t("ai.newChat", "New chat")} title={t("ai.newChat", "New chat")}
            disabled={chat.running} onClick={() => pick(null)}><Icon name="plus" /></button>}
        </header>
        {conversation?.entries.length
          ? <Thread entries={conversation.entries} host={host} notePath={notePath ?? ""} onOpen={open} onChanged={onChanged} />
          : <div className="ai-home">
            <img className="ai-mark" src={mark} alt="" />
            <h2>{t("ai.greeting", "What are we thinking about?")}</h2>
            <p>{ready
              ? t("ai.greetingReady", "Ask about your notes, draft something new, or ask for changes. It searches and reads your vault; every change shows up for you first.")
              : t("ai.greetingSetup", "Connect a model to chat with your notes: a local server such as Ollama, or a provider with your key.")}</p>
            {!ready && onSetup && <button type="button" className="primary" onClick={onSetup}>{t("ai.setup", "Set up AI")}</button>}
            <div className="ai-starters">
              {STARTERS.map((starterItem) => <button key={starterItem.label} type="button" disabled={!ready || chat.running || (starterItem.note && !notePath)}
                onClick={() => void starter(starterItem.prompt, starterItem.note)}>
                <Icon name="chat" /><span>{starterItem.label}</span><Icon name="chevron" />
              </button>)}
            </div>
          </div>}
        <Composer host={host} notePath={notePath} onChanged={onChanged} ready={ready} onSetup={onSetup} />
      </div>
    </section>
  );
}

/** The same conversation in the phone's sheet over a note, with that note attached. */
export function AgentSheetBody({ host, notePath, onOpen, onChanged }: AgentProps) {
  const onSetup = useOpenAiSettings();
  const chat = useChat();
  const conversation = currentConversation();
  async function starter(prompt: string) {
    if (chat.running) return;
    const note = notePath && /\.md$/i.test(notePath)
      ? await host.readNote(notePath).then((snapshot) => ({ path: snapshot.path, source: snapshot.source }), () => null) : null;
    await sendMessage({ host, text: prompt, note, changed: onChanged });
  }
  return <div className="agent-sheet">
    {conversation?.entries.length
      ? <Thread entries={conversation.entries} host={host} notePath={notePath ?? ""} onOpen={onOpen} onChanged={onChanged} compact />
      : <div className="ai-starters">
        {STARTERS.filter((item) => item.note).map((item) => <button key={item.label} type="button" disabled={chat.running || !notePath}
          onClick={() => void starter(item.prompt)}><Icon name="chat" /><span>{item.label}</span></button>)}
      </div>}
    <Composer host={host} notePath={notePath} onChanged={onChanged} ready onSetup={onSetup} compact />
  </div>;
}

/** The chat under the context panel; shown only while a model is set up. */
export function AgentDock({ open, onToggle, onExpand, host, notePath, onOpen, onChanged }: AgentProps & {
  open: boolean; onToggle: () => void; onExpand: () => void;
}) {
  const onSetup = useOpenAiSettings();
  const { config } = useAiSetup();
  const chat = useChat();
  const conversation = currentConversation();
  const expand = t("ai.openWorkspace", "Open AI workspace");
  return (
    <section className="agent-dock panel" aria-label={aiLabel}>
      <div className="agent-header">
        <button type="button" className="agent-toggle" aria-expanded={open} onClick={onToggle}>
          <Icon name="chat" /><b>{aiLabel}</b><small>{chat.running ? t("ai.thinking", "Working…") : config.model}</small><Icon name="chevron" />
        </button>
        <button type="button" className="icobtn" title={expand} aria-label={expand} onClick={onExpand}><Icon name="square" /></button>
      </div>
      {open && <>
        {conversation?.entries.length
          ? <Thread entries={conversation.entries.slice(-12)} host={host} notePath={notePath ?? ""} onOpen={onOpen} onChanged={onChanged} compact />
          : <div className="ai-empty"><Icon name="chat" /><span>{t("ai.dockHint", "Ask anything about your notes.")}</span></div>}
        <Composer host={host} notePath={notePath} onChanged={onChanged} ready onSetup={onSetup} compact />
      </>}
    </section>
  );
}
