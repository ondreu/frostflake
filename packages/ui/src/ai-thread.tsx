// The conversation: messages, what the AI read, searched and drew, consent
// questions and change cards; and the same for a conversation with an agent.
import { FileIcon } from "./file-icon";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Phase } from "./ai-agent";
import { decideChange, decideSearch, decideShare, shareAbout, undoChange, type Entry } from "./ai-chat-store";
import { isLocalServer } from "./ai-config";
import { agentTitle, askAgent, cutOff, holdOf, stopAgent, type AgentChat, type OutsideAgent } from "./ai-agents";
import { deviceCode } from "./agent-device";
import { useAgents } from "./agent-lines";
import { isMessage, type AgentEvent } from "./ai-files";
import { resolvePath } from "./ai-change";
import type { CardTo } from "./ai-chart";
import { doingText } from "./ai-doing";
import { foldEvents, foldText, foldTurns } from "./ai-fold";
import { CardMarkdown } from "./canvas-card";
import { isDrawingPath } from "./drawing-model";
import type { NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { shownName } from "./note-names.ts";

const ChartCard = lazy(() => import("./ai-chart"));
const AiArtifact = lazy(() => import("./ai-artifact"));
const ArtifactPreview = lazy(() => import("./ai-artifact").then((module) => ({ default: module.ArtifactPreview })));

const noteName = shownName;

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
  const isMove = !!entry.move;
  // A change written without asking takes one line; the difference is one press away.
  const [open, setOpen] = useState(!entry.auto);
  return (
    <article className={`ai-change ${entry.status}`} aria-label={entry.title}>
      <header>
        <Icon name="file" />
        <b>{entry.title}</b>
        <small role="status">{entry.auto && entry.status === "applied" ? t("ai.change.written", "Written") : status[entry.status]}</small>
      </header>
      {open && (isMove ? <p className="ai-change-move">{entry.preview.before} → {entry.preview.after}</p>
        : entry.page ? <Suspense fallback={null}><ArtifactPreview title={entry.title} source={entry.preview.after} /></Suspense>
        : <Diff before={entry.preview.before} after={entry.preview.after} />)}
      {entry.problem && <p className="ai-change-note">{t("ai.artifact.problem", "The test run still found: {problem}", { problem: entry.problem })}</p>}
      {entry.note && <p className="ai-change-note">{entry.note}</p>}
      <footer>
        {entry.status === "pending" && <>
          <button type="button" className="primary" onClick={() => void decideChange(entry.id, true)}>{t("ai.change.apply", "Apply")}</button>
          <button type="button" className="secondary" onClick={() => void decideChange(entry.id, false)}>{t("ai.change.discard", "Discard")}</button>
        </>}
        {entry.status === "applied" && entry.canUndo && <button type="button" className="secondary"
          onClick={() => void undoChange(entry.id, onChanged)}>{t("ai.change.undo", "Undo")}</button>}
        {entry.auto && <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t("ai.change.hide", "Hide change") : t("ai.change.show", "Show change")}</button>}
        {(entry.status === "applied" || (entry.status === "undone" && !!entry.preview.before)) && !isMove && !entry.noOpen && <button type="button" className="link"
          onClick={() => onOpen(entry.preview.path)}>{/\.md$/i.test(entry.preview.path) && !isDrawingPath(entry.preview.path) ? t("ai.change.open", "Open note") : t("ai.change.openFile", "Open")}</button>}
      </footer>
    </article>
  );
}

/** "1,234 characters", the size a consent card names. */
function characters(count: number): string {
  return count === 1 ? t("ai.share.char", "1 character") : t("ai.share.chars", "{count} characters", { count: count.toLocaleString("en-US") });
}
const kilobytes = (bytes: number) => t("ai.share.kb", "{count} KB", { count: Math.max(1, Math.round(bytes / 1000)).toLocaleString("en-US") });

/** Which vault content would leave the device, to which host, and how much; nothing goes until Send. Once decided, the card is gone. */
function ShareCard({ entry, onOpen }: { entry: Extract<Entry, { kind: "share" }>; onOpen: (path: string) => void }) {
  const about = shareAbout(entry.id);
  const [always, setAlways] = useState(false);
  const total = entry.items.reduce((sum, item) => sum + item.size, 0);
  const images = entry.items.reduce((sum, item) => sum + (item.image ?? 0), 0);
  const size = [total || !images ? characters(total) : "", images ? kilobytes(images) : ""].filter(Boolean).join(", ");
  const title = t("ai.share.ask", "Send to {host}?", { host: entry.destination });
  return (
    <article className="ai-share pending" aria-label={title}>
      <header><Icon name="shield" /><b>{title}</b><small>{size}</small></header>
      {entry.previous && <p className="ai-share-note">{t("ai.share.previous",
        "This conversation was sent to {host} until now. The address changed, so what it holds is asked about again.", { host: entry.previous })}</p>}
      <ul>{entry.items.map((item, index) => <li key={index}>
        <span>{item.label}</span>
        {item.paths.slice(0, 6).map((path) => <button key={path} type="button" className="link" data-note-path={path} onClick={() => onOpen(path)}>{noteName(path)}</button>)}
        {item.paths.length > 6 && <small>+{item.paths.length - 6}</small>}
        <small className="ai-share-size">{item.image ? kilobytes(item.image) : characters(item.size)}</small>
        {!!item.lines?.length && <div className="ai-share-lines"><span>{item.more ? t("ai.share.newLines", "New since your last yes:") : t("ai.share.lines", "This is what it says:")}</span>
          <ul tabIndex={0} aria-label={item.label}>{item.lines.map((line, at) => <li key={at}>{line}</li>)}</ul></div>}
        {!!item.missing?.length && <details className="ai-share-missing"><summary>{item.missing.length === 1
          ? t("ai.share.missingOne", "1 note does not fit and is not sent") : t("ai.share.missing", "{count} notes do not fit and are not sent", { count: String(item.missing.length) })}</summary>
          <span>{item.missing.slice(0, 100).map(noteName).join(", ")}{item.missing.length > 100 ? "…" : ""}</span></details>}
      </li>)}</ul>
      {about?.once && !entry.previous && <p className="ai-share-note">{t("ai.share.onceOnly",
        "After Send, this chat asks again only when the agent’s memory or your rules have something new.")}</p>}
      {isLocalServer(about?.address ?? "") && <label className="ai-check"><input type="checkbox" checked={always} onChange={(event) => setAlways(event.currentTarget.checked)} />
        <span>{t("ai.share.always", "Always send to this server. It runs on this device.")}</span></label>}
      <footer>
        <button type="button" className="primary" onClick={() => decideShare(entry.id, true, always)}>{t("ai.share.send", "Send")}</button>
        <button type="button" className="secondary" onClick={() => decideShare(entry.id, false)}>{t("ai.share.keep", "Don't send")}</button>
      </footer>
    </article>
  );
}

function SearchCard({ entry }: { entry: Extract<Entry, { kind: "search" }> }) {
  if (entry.status !== "pending") return <div className="ai-activity"><Icon name="globe" /><span>{entry.status === "allowed"
    ? t("ai.search.done", "Searched the web with {host}: {query}", { host: entry.destination, query: entry.query })
    : t("ai.search.no", "Did not search the web for: {query}", { query: entry.query })}</span></div>;
  return <article className="ai-share pending" aria-label={t("ai.search.ask", "Search the web?")}>
    <header><Icon name="globe" /><b>{t("ai.search.ask", "Search the web?")}</b><small>{entry.destination}</small></header>
    <p className="ai-share-query">{entry.query}</p>
    <p className="ai-share-note">{t("ai.search.hint", "Only this question goes to {host}.", { host: entry.destination })}</p>
    <footer>
      <button type="button" className="primary" onClick={() => decideSearch(entry.id, true)}>{t("search.submit", "Search")}</button>
      <button type="button" className="secondary" onClick={() => decideSearch(entry.id, false)}>{t("ai.search.dont", "Don't search")}</button>
    </footer>
  </article>;
}

type Shared = CardTo & { notePath: string };

function useMarkdown({ host, notePath, onOpen }: Shared) {
  return useMemo(() => {
    const follow = (target: string) => { void resolvePath(host, target).then((path) => { if (path) onOpen(path); }); };
    return { host, notePath, settings: { relativeDates: false, loadRemote: false }, follow, openPath: (path: string) => onOpen(path) };
  }, [host, notePath, onOpen]);
}

function Message({ entry, ctx, to }: { entry: Entry; ctx: ReturnType<typeof useMarkdown>; to: Shared }) {
  const { onOpen, onChanged } = to;
  switch (entry.kind) {
    case "user":
      return <div className="ai-msg user">
        {(entry.attached || entry.attachments?.length || entry.skill) && <span className="ai-chips">
          {entry.skill && <span className="ai-attached"><Icon name="spark" />{entry.skill}</span>}
          {[...entry.attached ? [noteName(entry.attached)] : [], ...entry.attachments ?? []].map((name, index) =>
            <span key={index} className="ai-attached"><Icon name="file" />{name}</span>)}
        </span>}
        {entry.text !== entry.skill && <p>{entry.text}</p>}
      </div>;
    case "assistant":
      return <div className="ai-msg assistant" aria-busy={entry.streaming || undefined}>
        <CardMarkdown text={entry.text} ctx={ctx} writing={entry.streaming} />
      </div>;
    case "activity":
      return <div className="ai-activity"><Icon name={entry.links ? "globe" : "search"} /><span>{entry.label}</span>
        {entry.paths.slice(0, 4).map((path) => <button key={path} type="button" className="link" data-note-path={path} onClick={() => onOpen(path)}>{noteName(path)}</button>)}
        {entry.paths.length > 4 && <small>+{entry.paths.length - 4}</small>}
        {entry.links?.slice(0, 6).map((link) => <a key={link.url} href={link.url} target="_blank" rel="noreferrer noopener">{link.title || link.url}</a>)}
      </div>;
    case "search":
      return <SearchCard entry={entry} />;
    case "chart":
      return <Suspense fallback={null}><ChartCard chart={entry.chart} to={to} /></Suspense>;
    case "artifact":
      return <Suspense fallback={null}><AiArtifact title={entry.title} source={entry.source} problem={entry.problem} to={to} /></Suspense>;
    case "change":
      return <ChangeCard entry={entry} onOpen={onOpen} onChanged={onChanged} />;
    case "share":
      return entry.status === "pending" ? <ShareCard entry={entry} onOpen={onOpen} /> : null;
    case "error":
      return <p className="ai-error" role="alert">{entry.text}</p>;
  }
}

/**
 * Keeps the newest message in view while it grows, whatever makes it grow: more
 * text, a diagram that was drawn, a card. Someone who scrolled up to read is
 * never pulled back, until they send a message themselves (`mine` changes).
 */
function Log({ mine, compact, children }: { mine: string; compact: boolean; children: React.ReactNode }) {
  const log = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const stay = useRef(true);
  const top = useRef(0);
  const follow = () => { const box = log.current; if (box && stay.current) { box.scrollTop = box.scrollHeight; top.current = box.scrollTop; } };
  useLayoutEffect(() => { stay.current = true; follow(); }, [mine]);
  useLayoutEffect(() => {
    const watch = new ResizeObserver(follow);
    watch.observe(log.current!);
    watch.observe(inner.current!);
    return () => watch.disconnect();
  }, []);
  return <div ref={log} className={`ai-messages${compact ? " compact" : ""}`} role="log" aria-label={t("ai.messages", "Messages")} aria-live="polite"
    onScroll={(event) => {
      const box = event.currentTarget;
      // Growing alone also moves the end away: only going up means the reader left it.
      if (box.scrollHeight - box.scrollTop - box.clientHeight < 40) stay.current = true;
      else if (box.scrollTop < top.current - 1) stay.current = false;
      top.current = box.scrollTop;
    }}><div ref={inner} className="ai-messages-inner">{children}</div></div>;
}

/** What the reply is doing. Its line is always there, so nothing moves when it fills or empties. */
export function Doing({ phase, name, provider }: { phase?: Phase; name: string; provider: string }) {
  return <p className={`ai-doing${phase ? ` ${phase.at}` : ""}`} role="status">{phase && <><i aria-hidden="true" /><span>{doingText(phase, name, provider)}</span></>}</p>;
}

/** The steps of a finished turn, under one line. */
function Fold({ text, children }: { text: string; children: () => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return <div className="ai-fold">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="chevron" className={open ? "open" : ""} /><span>{text}</span></button>
    {open && <div className="ai-fold-body">{children()}</div>}
  </div>;
}

export function Thread({ entries, phase, name, provider, compact = false, ...to }: Shared & { entries: Entry[]; phase?: Phase; name: string; provider: string; compact?: boolean }) {
  const ctx = useMarkdown(to);
  const mine = entries.filter((entry) => entry.kind === "user").at(-1)?.id ?? "";
  const message = (entry: Entry) => <Message key={entry.id} entry={entry} ctx={ctx} to={to} />;
  return <><Log mine={mine} compact={compact}>{foldTurns(entries, !!phase).map((row) => "fold" in row
    ? <Fold key={row.id} text={foldText(row.fold)}>{() => row.fold.map(message)}</Fold> : message(row.one))}</Log>
    <Doing phase={phase} name={name} provider={provider} /></>;
}

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** The conversation with an agent: its messages travel as files of the vault. */
export function AgentThread({ chat, card, name, compact = false, ...to }: Shared & { chat: AgentChat; card?: OutsideAgent; name: string; compact?: boolean }) {
  const ctx = useMarkdown(to);
  const { live, me, loaded } = useAgents(to.host);
  const [stopping, setStopping] = useState("");
  const [again, setAgain] = useState("");
  const [, tick] = useState(0);
  const rows = chat.events.filter((event) => isMessage(event) || (event.from === "agent" && event.text));
  const open = chat.state === "waiting" || chat.state === "working";
  // How long it waits, and when the agent's computer was last here, change without a new file.
  useEffect(() => { if (!open) return; const timer = setInterval(() => tick((count) => count + 1), 10_000); return () => clearInterval(timer); }, [open]);
  const picked = chat.events.find((event) => event.from === "agent" && event.re === chat.message.id);
  const writing = open ? live.find((item) => item.chat === chat.id && item.re === chat.message.id)?.text : undefined;
  const who = agentTitle(card, name);
  const hold = card && open ? holdOf(card, me, Date.now() - chat.message.at) : null;
  const cut = card ? cutOff(card) : null;
  const trouble = !open ? null : !card ? loaded ? t("agents.goneNow", "{name} is not connected to this vault any more.", { name }) : null
    : cut ?? (chat.state === "waiting" || hold?.kind === "away" ? hold?.text ?? null : null);
  const end = <div className="ai-agent-end" role="status">
    {trouble && <p className="ai-hold">{trouble}{hold?.kind === "ask" && <> {t("agents.yourCode", "This device’s code:")} <strong>{deviceCode(me)}</strong></>}</p>}
    <p className="ai-tick">
      {open && <Icon name={chat.state === "waiting" ? "clock" : "check"} />}
      <span>{chat.state === "waiting" && (trouble ? t("agents.waits", "Your message to {name} waits. You can close the app.", { name: who })
        : t("agents.waitingFor", "Waiting for {name}. You can close the app, the answer will be here.", { name: who }))}
      {chat.state === "working" && (cut ? t("agents.stopping", "Stopping…") : writing ? t("agents.writing", "{name} is writing", { name: who }) : t("agents.pickedUp", "Picked up by {name}, {time}", { name: who, time: clock(picked?.at ?? chat.updated) }))}
      {chat.state === "stopped" && t("agents.stoppedNow", "Stopped.")}
      {chat.state === "failed" && t("agents.failed", "{name} did not finish this.", { name: who })}</span>
      {open && !(cut && chat.state === "working") && <button type="button" className="link" disabled={stopping === chat.message.id}
        onClick={() => { setStopping(chat.message.id); void stopAgent(to.host, chat).catch(() => setStopping("")); }}>
        {stopping === chat.message.id ? t("agents.stopping", "Stopping…") : t("ai.stop", "Stop")}</button>}
      {(chat.state === "failed" || chat.state === "stopped") && card && !cutOff(card) && <button type="button" className="link" disabled={again === chat.message.id}
        onClick={() => { setAgain(chat.message.id); void askAgent(to.host, chat.agent, chat.message.text, { chat: chat.id }).catch(() => setAgain("")); }}>{t("agents.again", "Try again")}</button>}
    </p>
  </div>;
  return <Log mine={rows.filter((event) => event.from === "user").at(-1)?.id ?? ""} compact={compact}>
    {foldEvents(rows).map((row) => "fold" in row ? <Fold key={row.id} text={foldText(row.fold)}>{() => row.fold.map(line)}</Fold> : line(row.one))}
    {writing && <div className="ai-msg assistant ai-live" aria-live="off"><CardMarkdown text={writing} ctx={ctx} /></div>}
    {end}
  </Log>;
  function line(event: AgentEvent) {
    return event.from === "user" ? <div key={event.id} className="ai-msg user">
      {event.note && <button type="button" className="ai-attached" onClick={() => to.onOpen(event.note!.path)}><FileIcon path={event.note.path} />{noteName(event.note.path)}</button>}
      <p>{event.text}</p>
    </div> : <div key={event.id} className="ai-msg assistant"><CardMarkdown text={event.text} ctx={ctx} />
      <small className="ai-tick">{who}, {clock(event.at)}</small></div>;
  }
}
