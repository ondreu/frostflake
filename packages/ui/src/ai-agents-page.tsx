// Every agent in one list. The app's own have a form and a memory; the ones
// outside it (Claude Code, Codex, Hermes, ...) keep their own settings.
import { useEffect, useState } from "react";
import {
  FROSTY, FROSTY_PROMPT, freshId, memoryHint, memoryLines, MEMORY_LIMIT, readMemory, saveAssistant, saveMemory, trashAssistant, trashUnreadableMemory, UnreadableMemory,
  type Assistant, type Memory,
} from "./ai-assistants";
import {
  addressOf, agentConfig, agentKey, destinationOf, forgetAgentLink, hasAiKey, keyPlace, keyStuck, loadAiKey, PROVIDER_URLS, readAgentLink, readAiConfig, readAiKey,
  shareModeNow, writeAgentLink, writeAiKey, type AgentLink,
} from "./ai-config";
import { agentTitle, seenText, type AgentChat } from "./ai-agents";
import type { AgentCard } from "./ai-files";
import { useAgents } from "./agent-lines";
import { publishConnection, trashConnection } from "./ai-connection";
import { ConnectionAsk } from "./ai-connection-card";
import { DotsMenu } from "./ai-frame";
import { openAi } from "./ai-open";
import { listModels } from "./ai-providers";
import { LocalNote, Segments, useAiSetup } from "./ai-settings";
import { startChat, useAgentSetup, useAssistants, useChat, useProposal } from "./ai-view";
import { problem as words } from "./ai-change";
import { State, type PageProps } from "./ai-pages";
import type { NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";

export function Agents({ host, canWrite, startNew, onStarted, onSetup, onAddAgent }: PageProps) {
  const { cards, chats } = useAgents(host);
  const list = useAssistants(host);
  const [editing, setEditing] = useState<string | "new" | null>(startNew ? "new" : null);
  const [problem, setProblem] = useState("");
  const can = canWrite && !!host.aiFiles;
  useEffect(() => { if (startNew) { setEditing("new"); onStarted?.(); } }, [startNew]);
  const write = (id: string) => { startChat(id); openAi({ page: "chat" }); };
  async function remove(agent: Assistant) {
    setProblem("");
    try {
      await trashAssistant(host, agent);
      if (agent.id !== FROSTY) { await trashConnection(agent.id); await forgetAgentLink(agent.id); }
      setEditing(null);
    } catch (error) { setProblem(words(error)); }
  }
  const current = list.find((item) => item.id === editing);
  const failed = problem && <p className="ai-error" role="alert">{problem}</p>;
  if (current?.unreadable) return <div className="ai-page">
    <div className="ai-page-head"><button type="button" className="icobtn" aria-label={t("assistants.back", "Back to agents")} onClick={() => { setProblem(""); setEditing(null); }}><Icon name="chevron" className="ai-back" /></button><h2>{current.name}</h2></div>
    <p className="ai-error" role="alert">{current.id === FROSTY
      ? t("assistants.brokenFrosty", "Frosty’s file is too large or damaged, so it cannot answer. Move the file to the Trash to go back to the original Frosty. Its memory stays.")
      : t("assistants.broken", "This agent’s file is too large or damaged, so it cannot answer. Repair the file, or move the agent to the Trash.")}</p>
    {failed}
    {can && <div className="ai-page-actions"><button type="button" className="secondary" onClick={() => void remove(current)}>{t("skills.trash", "Move to Trash")}</button></div>}
  </div>;
  if (editing === "new" || current) return <AgentForm key={editing} host={host} agent={current} canWrite={can} onSetup={onSetup} onWrite={write}
    onRemove={(agent) => void remove(agent)} onClose={() => { setProblem(""); setEditing(null); }} problem={failed} />;
  return <div className="ai-page">
    <div className="ai-page-head"><h2>{t("assistants.title", "Agents")}</h2>
      {can && <button type="button" className="primary" onClick={() => setEditing("new")}><Icon name="plus" />{t("assistants.new", "New agent")}</button>}</div>
    <p>{t("assistants.intro", "An agent answers in the chat with its own instructions, model and memory. Outside agents, such as Claude Code, are programs with settings of their own.")}</p>
    {failed}
    <div className="ai-card">{list.map((agent) => <AgentRow key={agent.id} agent={agent} can={can} onEdit={() => setEditing(agent.id)} onWrite={() => write(agent.id)} onRemove={() => void remove(agent)} />)}
      {cards.map((card) => <OutsideRow key={`/${card.name}`} host={host} card={card} chats={chats} canWrite={can} />)}
      {can && <div className="ai-row"><Icon name="plus" /><div><b>{t("agents.add", "Connect an outside agent")}</b><span>{host.localAgents
        ? t("connections.addHint", "A program on this computer such as Claude Code, or an agent on another device.") : t("connections.addThere", "An agent on another device that reads this vault.")}</span></div>
        <button type="button" className="secondary" onClick={onAddAgent}>{t("connections.addButton", "Add…")}</button></div>}
    </div>
  </div>;
}

function AgentRow({ agent, can, onEdit, onWrite, onRemove }: { agent: Assistant; can: boolean; onEdit: () => void; onWrite: () => void; onRemove: () => void }) {
  const { config, ready } = useAgentSetup(agent.id);
  const { running } = useChat();
  const asks = useProposal(agent.id);
  return <div className="ai-row skill">
    <Icon name="chat" />
    <button type="button" className="ai-row-main" onClick={onEdit}><b>{agent.name}</b><span>{agent.unreadable ? t("assistants.brokenRow", "Its file cannot be read") : asks ? t("connection.waits", "Set up on another device. Open it to say whether to use its address here.") : ready
      ? t("assistants.answers", "{model} at {host}", { model: config.model, host: destinationOf(config.baseUrl) }) : t("assistants.notReady", "No model on this device yet")}</span></button>
    <button type="button" className="icobtn" disabled={running || agent.unreadable} aria-label={t("assistants.write", "New chat with {name}", { name: agent.name })} title={t("ai.newChat", "New chat")} onClick={onWrite}><Icon name="plus" /></button>
    <DotsMenu label={t("skills.more", "More for {name}", { name: agent.name })} title={agent.name} items={[
      { id: "edit", label: t("common.edit", "Edit"), icon: "drawing", onSelect: onEdit },
      ...(can && (agent.id !== FROSTY || agent.unreadable) ? [{ id: "remove", label: t("skills.trash", "Move to Trash"), icon: "trash" as const, danger: true, onSelect: onRemove }] : [])]} />
  </div>;
}

/** An agent's connection as it works now: a model kept for another address than the one in Settings is no longer in use. */
function linkNow(id: string): AgentLink {
  const link = readAgentLink(id || "-");
  return link.own || link.baseUrl === addressOf(readAiConfig().baseUrl) ? link : { ...link, model: "" };
}

function AgentForm({ host, agent, canWrite, problem, onSetup, onWrite, onRemove, onClose }: {
  host: NoteHost; agent?: Assistant; canWrite: boolean; problem: React.ReactNode;
  onSetup: () => void; onWrite: (id: string) => void; onRemove: (agent: Assistant) => void; onClose: () => void;
}) {
  const id = agent?.id ?? "";
  const { config: main, ready: mainReady } = useAiSetup();
  const { running } = useChat();
  const [name, setName] = useState(agent?.name ?? "");
  const [prompt, setPrompt] = useState(agent?.prompt ?? "");
  const [saved, setSaved] = useState<AgentLink>(() => linkNow(id));
  const [link, setLink] = useState(saved);
  const [key, setKey] = useState("");
  const [hasKey, setHasKey] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [check, setCheck] = useState("");
  useEffect(() => { if (id) void loadAiKey(`agent:${id}`).then(() => setHasKey(hasAiKey(`agent:${id}`))); }, [id]);
  const change = (patch: Partial<AgentLink>) => { setLink({ ...link, ...patch }); setDone(""); setCheck(""); };
  // A key belongs to the address it was typed for.
  const moved = saved.own && keyPlace(saved) !== keyPlace(link);
  const keyKept = hasKey && !moved;
  const changed = name !== (agent?.name ?? "") || prompt !== (agent?.prompt ?? "") || !!key.trim()
    || (["own", "provider", "baseUrl", "model", "shareMode"] as const).some((field) => link[field] !== saved[field]);

  async function save() {
    setBusy(true); setError(""); setDone("");
    try {
      const target = id || freshId(name);
      if (!agent || name !== agent.name || prompt !== agent.prompt) await saveAssistant(host, { id: target, name, prompt }, agent);
      const address = addressOf(link.own ? link.baseUrl : readAiConfig().baseUrl);
      const agentLink = `agent:${target}` as const;
      const typed = link.own ? key.trim() : "";
      if ((typed || !link.own || moved) && !await writeAiKey(typed, true, agentLink)) throw new Error(keyStuck());
      // A new address starts again with asking.
      writeAgentLink(target, { ...link, baseUrl: address, model: link.model.trim(),
        shareMode: link.own ? link.shareMode : "each", shareAddress: link.own ? address : "" });
      let said = t("assistants.saved", "Saved.");
      try {
        if (await publishConnection(target) === "secret") said = t("connection.secret", "This address holds a password or a key, so it stays on this device only.");
      } catch (failure) { said = t("connection.notSynced", "Saved here. Your other devices were not told: {reason}", { reason: words(failure) }); }
      if (!id) { onClose(); return; }
      setSaved(linkNow(target)); setLink(linkNow(target));
      setKey(""); setHasKey(hasAiKey(agentLink));
      setDone(said);
      setBusy(false);
    } catch (failure) { setError(words(failure)); setBusy(false); }
  }
  async function test() {
    setBusy(true); setCheck("");
    try {
      const config = link.own ? { ...readAiConfig(), provider: link.provider, baseUrl: link.baseUrl } : readAiConfig();
      const found = await listModels(config, link.own ? key.trim() || (keyKept ? readAiKey(`agent:${id}`) : "") : readAiKey());
      setModels(found);
      setCheck(found.length ? t("ai.check.models", "Connected. {count} models available.", { count: String(found.length) }) : t("ai.check.ok", "Connected."));
    } catch (failure) { setCheck(words(failure)); }
    finally { setBusy(false); }
  }

  return <div className="ai-page">
    <div className="ai-page-head"><button type="button" className="icobtn" aria-label={t("assistants.back", "Back to agents")} onClick={onClose}><Icon name="chevron" className="ai-back" /></button>
      <h2>{agent?.name ?? t("assistants.new", "New agent")}</h2>
      {agent && <button type="button" className="secondary" disabled={running} onClick={() => onWrite(agent.id)}>{t("ai.newChat", "New chat")}</button>}</div>
    {agent && <ConnectionAsk agent={agent.id} name={agent.name} onAnswered={() => { setSaved(linkNow(id)); setLink(linkNow(id)); setKey(""); setHasKey(hasAiKey(`agent:${id}`)); }} />}
    <form className="ai-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label className="ai-field"><span>{t("skills.name", "Name")}</span><input value={name} maxLength={60} autoFocus={!agent} readOnly={!canWrite}
        placeholder={t("assistants.nameExample", "Editor")} onChange={(event) => { setName(event.currentTarget.value); setDone(""); }} /></label>
      <label className="ai-field"><span>{t("assistants.prompt", "Instructions")}</span><textarea rows={5} value={prompt} readOnly={!canWrite}
        placeholder={t("assistants.promptExample", "You help me edit my texts. Be strict about clarity and keep my voice.")} onChange={(event) => { setPrompt(event.currentTarget.value); setDone(""); }} />
        <small>{t("assistants.promptHint", "What it is for and how it should behave. They go to the model with every message.")}</small></label>
      {agent?.id === FROSTY && canWrite && prompt !== FROSTY_PROMPT && <button type="button" className="link ai-original" onClick={() => { setPrompt(FROSTY_PROMPT); setDone(""); }}>{t("assistants.original", "Use the original instructions")}</button>}
      <div className="ai-field"><span>{t("assistants.model", "Provider and model")}</span>
        <Segments label={t("assistants.model", "Provider and model")} value={link.own ? "own" : "main"} onChange={(value) => change(value === "own"
          ? { own: true, provider: saved.own ? saved.provider : "openai", baseUrl: saved.own ? saved.baseUrl : "", model: saved.own ? saved.model : "", shareMode: saved.own ? saved.shareMode : "each" }
          : { own: false, model: saved.own ? "" : saved.model })} options={[
          { value: "main", label: t("assistants.main", "Same as in Settings") }, { value: "own", label: t("assistants.own", "Its own") }]} />
        <small>{t("assistants.device2", "The devices you marked as yours in Settings → Sync get the address, the model and the key. The key never goes into the vault and is never shown again.")}</small></div>
      {agent && link.own && !changed && <LocalNote agent={agent.id} />}
      {link.own && <>
        <div className="ai-field"><span>{t("ai.provider", "Provider")}</span>
          <Segments label={t("ai.provider", "Provider")} value={link.provider} onChange={(provider) => change({ provider, model: "", shareMode: "each",
            baseUrl: !link.baseUrl || link.baseUrl === PROVIDER_URLS[link.provider] ? provider === "anthropic" ? PROVIDER_URLS.anthropic : "" : link.baseUrl })} options={[
            { value: "openai", label: t("ai.provider.openai", "OpenAI-compatible") }, { value: "anthropic", label: t("ai.provider.anthropic", "Anthropic") }]} /></div>
        <label className="ai-field"><span>{t("ai.address", "Address")}</span><input value={link.baseUrl} spellCheck={false} autoCapitalize="off" placeholder={PROVIDER_URLS[link.provider]}
          onChange={(event) => change({ baseUrl: event.currentTarget.value, shareMode: "each" })} /></label>
        <label className="ai-field"><span>{t("ai.key", "API key")}</span><input type="password" autoComplete="off" spellCheck={false} value={key}
          placeholder={keyKept ? t("assistants.keyKept", "Saved. Type a new one to replace it.") : link.provider === "anthropic" ? t("ai.key.required", "Required.") : t("ai.key.optional", "Optional; local servers need none.")}
          onChange={(event) => { setKey(event.currentTarget.value); setDone(""); }} />
          {hasKey && moved && <small>{t("assistants.keyMoved", "The address changed. The saved key is not sent there: type the key for the new address.")}</small>}</label>
      </>}
      <label className="ai-field"><span>{t("ai.model", "Model")}</span><input value={link.model} spellCheck={false} autoCapitalize="off" list="ai-agent-models"
        placeholder={link.own ? "" : mainReady ? main.model : ""} onChange={(event) => change({ model: event.currentTarget.value })} />
        <datalist id="ai-agent-models">{models.map((model) => <option key={model} value={model} />)}</datalist>
        {!link.own && <small>{mainReady ? t("assistants.modelHint", "Leave it empty to use {model}, as in Settings.", { model: main.model })
          : <>{t("assistants.noMain", "No model is set up in Settings yet.")} <button type="button" className="link" onClick={onSetup}>{t("ai.setup", "Set up AI")}</button></>}</small>}</label>
      {(link.own || mainReady) && <div className="ai-page-actions"><button type="button" className="secondary" disabled={busy || (link.own && !link.baseUrl.trim())} onClick={() => void test()}>{t("ai.check.run", "Check connection")}</button>
        {check && <small role="status">{check}</small>}</div>}
      {link.own && <div className="ai-field"><span>{t("ai.sends", "Sending notes to the model")}</span>
        <Segments label={t("ai.sends", "Sending notes to the model")} value={link.shareMode} onChange={(shareMode) => change({ shareMode })} options={[
          { value: "each", label: t("ai.sends.each", "Every time") }, { value: "chat", label: t("ai.sends.chat", "Once a chat") }, { value: "never", label: t("ai.never", "Never ask") }]} />
        <small>{t("assistants.sendsHint", "How often it asks before your notes go to this address. Changing notes and searching the web follow Settings.")}</small></div>}
      {error ? <p className="ai-error" role="alert">{error}</p> : problem}
      <div className="ai-page-actions">
        <button type="submit" className="primary" disabled={busy || !changed || !name.trim() || (!agent && !canWrite)}>{t("common.save", "Save")}</button>
        <button type="button" className="secondary" onClick={onClose}>{agent ? t("common.close", "Close") : t("common.cancel", "Cancel")}</button>
        {done && <small role="status">{done}</small>}
        <span className="grow" />
        {agent && agent.id !== FROSTY && canWrite && <button type="button" className="secondary" onClick={() => onRemove(agent)}>{t("skills.trash", "Move to Trash")}</button>}
      </div>
    </form>
    {agent && host.aiFiles && <MemoryEditor host={host} agent={agent} canWrite={canWrite} />}
  </div>;
}

/** An agent outside the app: a program with its own settings, so there is nothing to set here but to write to it or remove it. */
function OutsideRow({ host, card, chats, canWrite }: { host: NoteHost; card: AgentCard; chats: AgentChat[]; canWrite: boolean }) {
  const [open, setOpen] = useState(false);
  const [mine, setMine] = useState<{ program: string; args: string[]; folder: string } | null>(null);
  const [problem, setProblem] = useState("");
  const seen = seenText(card);
  const answered = chats.some((chat) => chat.agent === card.name && chat.events.some((event) => event.from === "agent"));
  useEffect(() => { if (open) void host.localAgents?.read().then((settings) => setMine(settings.agents.find((agent) => agent.name === card.name) ?? null), () => {}); }, [open, host, card.name]);
  async function remove() {
    setProblem("");
    try {
      if (mine) await host.localAgents!.remove(card.name);
      const path = `.frostflake/agents/${card.name}.json`;
      const [file] = await host.aiFiles!.read([path]);
      if (file) await host.aiFiles!.trash(path, file.revision);
    } catch (error) { setProblem(words(error)); }
  }
  return <><div className="ai-row"><Icon name="server" /><div><b>{agentTitle(card, card.name)}</b><span>{t("agents.outside", "Outside agent /{name}. It reads your messages in this vault and writes back.", { name: card.name })}</span></div>
    <State ok={seen.here && answered ? true : null}>{seen.text}</State>
    <button type="button" className="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>{t("connections.manage", "Manage")}</button></div>
    {open && <div className="ai-row-more">
      {mine ? <p>{t("agents.runs", "This computer runs {command} in {folder}.", { command: [mine.program, ...mine.args].join(" "), folder: mine.folder })}</p>
        : <p>{t("agents.elsewhere", "It runs on another device. Remove it there too if it starts by itself.")}</p>}
      {problem && <p className="ai-error" role="alert">{problem}</p>}
      <div className="ai-page-actions"><button type="button" className="secondary" onClick={() => openAi({ chat: `new:${card.name}` })}>{t("agents.write", "Write to it")}</button>
        {canWrite && <button type="button" className="secondary" onClick={() => void remove()}>{t("agents.remove", "Remove agent")}</button>}</div>
    </div>}</>;
}

const gone = () => t("assistants.memoryGone", "The memory is in the Trash. You can put it back from there.");

/** What an agent remembers, as it stands in its file: the user reads, edits and deletes it here. */
function MemoryEditor({ host, agent, canWrite }: { host: NoteHost; agent: Assistant; canWrite: boolean }) {
  const [memory, setMemory] = useState<Memory | null>(null);
  const [text, setText] = useState("");
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [broken, setBroken] = useState(false);
  const { config } = useAgentSetup(agent.id);
  const show = (next: Memory) => { setMemory(next); setText(next.text); };
  const load = () => readMemory(host, agent.id).then((next) => { setBroken(false); show(next); },
    (error) => { setBroken(error instanceof UnreadableMemory); setNote({ text: words(error), bad: true }); });
  useEffect(() => { void load(); }, [host, agent.id]);
  async function save(next: string, said: string) {
    setBusy(true); setNote(null);
    try { show(await saveMemory(host, agent.id, next, memory!.revision)); setNote({ text: said }); }
    catch (error) {
      setNote({ bad: true, text: (error as { kind?: string })?.kind === "conflict"
        ? t("assistants.memoryConflict", "The memory changed on another device or in a chat, so nothing was saved. Copy what you wrote, then load it again.") : words(error) });
    } finally { setBusy(false); }
  }
  async function clear() {
    setBusy(true);
    try { await trashUnreadableMemory(host, agent.id); await load(); setNote({ text: gone() }); }
    // It may have been repaired since: then it is shown. Why it was not deleted is said either way.
    catch (error) { await load(); setNote({ text: words(error), bad: true }); }
    finally { setBusy(false); }
  }
  if (!memory) return note ? <section className="ai-memory" aria-label={t("assistants.memory", "Memory")}>
    <h3>{t("assistants.memory", "Memory")}</h3>
    <p className="ai-error" role="alert">{note.text}</p>
    {broken && canWrite && <div className="ai-page-actions"><button type="button" className="secondary" disabled={busy} onClick={() => void clear()}>{t("assistants.memoryDelete", "Delete memory")}</button></div>}
  </section> : null;
  const count = memoryLines(memory.text).length;
  return <section className="ai-memory" aria-label={t("assistants.memory", "Memory")}>
    <h3>{t("assistants.memory", "Memory")}</h3>
    <p>{memoryHint(agent.name, config.writeMode, shareModeNow(config))}</p>
    <label className="ai-field"><span>{count === 0 ? t("assistants.memoryNone", "Nothing yet. You can also write here yourself, one thing on a line.")
      : count === 1 ? t("assistants.memoryOne", "1 thing") : t("assistants.memoryCount", "{count} things, one on a line", { count: String(count) })}</span>
      <textarea rows={Math.min(14, Math.max(4, count + 1))} value={text} maxLength={MEMORY_LIMIT} readOnly={!canWrite} aria-label={t("assistants.memoryOf", "What {name} remembers", { name: agent.name })}
        onChange={(event) => { setText(event.currentTarget.value); setNote(null); }} /></label>
    {note && <p className={note.bad ? "ai-error" : "ai-quiet"} role={note.bad ? "alert" : "status"}>{note.text}</p>}
    {canWrite && <div className="ai-page-actions">
      <button type="button" className="primary" disabled={busy || text === memory.text} onClick={() => void save(text, t("assistants.saved", "Saved."))}>{t("assistants.memorySave", "Save memory")}</button>
      {note?.bad && <button type="button" className="secondary" onClick={() => { setNote(null); void load(); }}>{t("assistants.memoryLoad", "Load it again")}</button>}
      <span className="grow" />
      {memory.revision !== null && <button type="button" className="secondary" disabled={busy} onClick={() => void save("", gone())}>{t("assistants.memoryDelete", "Delete memory")}</button>}
    </div>}
  </section>;
}
