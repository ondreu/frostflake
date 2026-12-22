// The AI workspace's pages beside the chat: Skills, Connections and Agent work.
import { useEffect, useState } from "react";
import { agentTitle, seenText, type AgentChat } from "./ai-agents";
import { isMessage, type AgentCard, type AgentState } from "./ai-files";
import { JobStatus, useAgents } from "./agent-lines";
import { STATE_TEXT } from "./agent-states";
import { destinationOf, isLocalServer, noteAiStatus, readAiConfig, readAiKey, readAiStatus } from "./ai-config";
import { listModels } from "./ai-providers";
import { SEARCHERS, searchReady } from "./ai-research";
import { useAiSetup } from "./ai-settings";
import { saveSkill, trashSkill, type Skill } from "./ai-skills";
import { modelReady, runSkill, useSkills, useWho } from "./ai-view";
import type { NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { openAi, type AiPage } from "./ai-open";
import { SheetMenu } from "./phone-sheet";

export type PageProps = {
  page: Exclude<AiPage, "chat">; host: NoteHost; notePath?: string | null; canWrite: boolean;
  onOpen: (path: string) => void; onChanged?: (path: string) => void; onSetup: () => void; onAddAgent: () => void;
};
const words = (error: unknown) => (error as Error)?.message ?? String(error);
const strong = (text: string) => text.split("**").map((part, index) => index % 2 ? <b key={index}>{part}</b> : part);

export default function AiPages(props: PageProps) {
  if (props.page === "skills") return <Skills {...props} />;
  if (props.page === "work") return <Work {...props} />;
  return <Connections {...props} />;
}

function Skills({ host, notePath, canWrite, onChanged }: PageProps) {
  const skills = useSkills(host);
  const who = useWho();
  const [editing, setEditing] = useState<Skill | "new" | null>(null);
  const [menu, setMenu] = useState<Skill | null>(null);
  const [problem, setProblem] = useState("");
  const phone = !!document.querySelector(".phone-shell");
  const can = canWrite && !!host.aiFiles;
  const runnable = modelReady() || !!who.agent;
  const isNote = !!notePath && /\.md$/i.test(notePath);
  function run(skill: Pick<Skill, "name" | "instruction">) {
    setProblem("");
    openAi({ page: "chat" });
    void runSkill(host, skill, { notePath, changed: onChanged }).catch((error) => { openAi({ page: "skills" }); setProblem(words(error)); });
  }
  const trash = (skill: Skill) => { setMenu(null); setEditing(null); void trashSkill(host, skill).catch((error) => setProblem(words(error))); };
  const failed = problem && <p className="ai-error" role="alert">{problem}</p>;
  if (editing) return <SkillForm key={editing === "new" ? "new" : editing.path} host={host} skill={editing === "new" ? undefined : editing} canWrite={can}
    tryOn={runnable && isNote ? notePath!.split("/").pop()!.replace(/\.md$/i, "") : null} onTry={run} onTrash={trash} onClose={() => setEditing(null)} problem={failed} />;
  return <div className="ai-page">
    <div className="ai-page-head"><h2>{t("ai.skills", "Skills")}</h2>
      {can && <button type="button" className="primary" onClick={() => setEditing("new")}><Icon name="plus" />{t("skills.new", "New skill")}</button>}</div>
    <p>{t("skills.intro", "A skill is an instruction you keep and run again, on a note or on selected text. They are kept in this vault and sync to your other devices.")}</p>
    {failed}
    {skills.length > 0 ? <div className="ai-card">{skills.map((skill) => <div className="ai-row skill" key={skill.path}>
      <Icon name="spark" />
      <button type="button" className="ai-row-main" onClick={() => setEditing(skill)}><b>{skill.name}</b><span>{skill.description || skill.instruction.slice(0, 90)}</span></button>
      <button type="button" className="icobtn" disabled={!runnable} aria-label={t("skills.run", "Run {name}", { name: skill.name })} title={t("skills.runShort", "Run")} onClick={() => run(skill)}><Icon name="play" /></button>
      <div className="ai-plus"><button type="button" className="icobtn" aria-label={t("skills.more", "More for {name}", { name: skill.name })} aria-haspopup="menu" aria-expanded={menu === skill} onClick={() => setMenu(menu === skill ? null : skill)}><Icon name="dots" /></button>
        {menu === skill && !phone && <div className="ai-menu down" role="menu" onKeyDown={(event) => { if (event.key === "Escape") setMenu(null); }}
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setMenu(null); }}>
          <button type="button" role="menuitem" autoFocus onClick={() => { setMenu(null); setEditing(skill); }}><Icon name="drawing" /><span>{t("common.edit", "Edit")}</span></button>
          {can && <button type="button" role="menuitem" onClick={() => trash(skill)}><Icon name="trash" /><span>{t("skills.trash", "Move to Trash")}</span></button>}</div>}</div>
    </div>)}</div>
      : <p className="ai-quiet">{t("skills.empty", "No skills yet. Write one for something you ask often, such as making a note shorter.")}</p>}
    <p className="ai-quiet">{strong(t("skills.outro", "Run one here on the open note, from a note's menu, or by typing **/** in the message box. Whether it writes at once or waits for Apply follows your AI settings."))}</p>
    {menu && phone && <SheetMenu title={menu.name} onClose={() => setMenu(null)} items={[
      { id: "edit", label: t("common.edit", "Edit"), icon: "drawing", onSelect: () => { setEditing(menu); setMenu(null); } },
      ...(can ? [{ id: "trash", label: t("skills.trash", "Move to Trash"), icon: "trash" as const, danger: true, onSelect: () => trash(menu) }] : [])]} />}
  </div>;
}

function SkillForm({ host, skill, canWrite, tryOn, onTry, onTrash, onClose, problem }: {
  host: NoteHost; skill?: Skill; canWrite: boolean; tryOn: string | null; problem: React.ReactNode;
  onTry: (skill: Pick<Skill, "name" | "instruction">) => void; onTrash: (skill: Skill) => void; onClose: () => void;
}) {
  const [name, setName] = useState(skill?.name ?? "");
  const [description, setDescription] = useState(skill?.description ?? "");
  const [instruction, setInstruction] = useState(skill?.instruction ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const changed = name !== (skill?.name ?? "") || description !== (skill?.description ?? "") || instruction !== (skill?.instruction ?? "");
  async function save() {
    setBusy(true); setError("");
    try { await saveSkill(host, { name, description, instruction }, skill); onClose(); } catch (failure) { setError(words(failure)); setBusy(false); }
  }
  return <form className="ai-page ai-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <div className="ai-page-head"><button type="button" className="icobtn" aria-label={t("skills.back", "Back to skills")} onClick={onClose}><Icon name="chevron" className="ai-back" /></button>
      <h2>{skill ? skill.name : t("skills.new", "New skill")}</h2></div>
    <label className="ai-field"><span>{t("skills.name", "Name")}</span><input value={name} maxLength={80} autoFocus={!skill} readOnly={!canWrite} placeholder={t("skills.nameExample", "Make it shorter")} onChange={(event) => setName(event.currentTarget.value)} /></label>
    <label className="ai-field"><span>{t("skills.description", "What it does, in one line")}</span><input value={description} maxLength={200} readOnly={!canWrite} onChange={(event) => setDescription(event.currentTarget.value)} /></label>
    <label className="ai-field"><span>{t("skills.instruction", "Instruction")}</span><textarea rows={8} value={instruction} readOnly={!canWrite} onChange={(event) => setInstruction(event.currentTarget.value)} /></label>
    {name.trim() && <p className="ai-quiet">{strong(t("skills.kept", "Kept with this vault, in **{path}**.", { path: `.frostflake/skills/${name.trim()}.md` }))}</p>}
    {error ? <p className="ai-error" role="alert">{error}</p> : problem}
    <div className="ai-page-actions">
      {canWrite && <button type="submit" className="primary" disabled={busy || !changed || !name.trim() || !instruction.trim()}>{t("common.save", "Save")}</button>}
      {tryOn && <button type="button" className="secondary" disabled={!instruction.trim()} onClick={() => onTry({ name: name.trim() || t("skills.new", "New skill"), instruction })}>{t("skills.try", "Try on {note}", { note: tryOn })}</button>}
      <button type="button" className="secondary" onClick={onClose}>{t("common.cancel", "Cancel")}</button>
      <span className="grow" />
      {skill && canWrite && <button type="button" className="secondary" onClick={() => onTrash(skill)}>{t("skills.trash", "Move to Trash")}</button>}
    </div>
  </form>;
}

const ago = (at: number) => { const text = seenText({ name: "", label: "", place: "", seen: at }).text; return text.replace(/^Seen /, ""); };

function State({ ok, children }: { ok: boolean | null; children: React.ReactNode }) {
  return <span className={`ai-state ${ok ? "ok" : ok === false ? "bad" : "no"}`}>{ok ? <Icon name="check" /> : ok === false ? <Icon name="alert" /> : null}{children}</span>;
}

function Connections({ host, onSetup, onAddAgent, canWrite }: PageProps) {
  const { config, ready, hasKey } = useAiSetup();
  const { cards, chats } = useAgents(host);
  const [checking, setChecking] = useState(false);
  const status = readAiStatus(config);
  const [reached, setReached] = useState("");
  useEffect(() => setReached(""), [config.baseUrl, config.model]);
  async function check() {
    setChecking(true); setReached("");
    try {
      const models = await listModels(readAiConfig(), readAiKey());
      const known = !models.length || models.some((model) => model === config.model || model.startsWith(`${config.model}:`));
      noteAiStatus({ problem: known ? undefined : t("connections.noModel", "The server answers, but it has no model called {model}.", { model: config.model }) }, config);
      setReached(known ? t("connections.reached", "The server answers and has this model.") : "");
    } catch (error) { noteAiStatus({ problem: words(error) }, config); }
    finally { setChecking(false); }
  }
  const host_ = destinationOf(config.baseUrl);
  const where = isLocalServer(config.baseUrl) ? t("connections.here", "{host}, on this device", { host: host_ }) : host_;
  const searching = searchReady(config);
  const service = config.searcher === "basic" ? t("connections.basic", "Looks up short facts at DuckDuckGo and Wikipedia, and reads pages.")
    : t("connections.searches", "Searches with {name} and reads the pages it finds.", { name: SEARCHERS[config.searcher].name });
  return <div className="ai-page">
    <div className="ai-page-head"><h2>{t("ai.connections", "Connections")}</h2></div>
    <p>{t("connections.intro", "Who answers in the chat, what it can reach, and whether it works right now.")}</p>
    <h3>{t("connections.who", "Who answers")}</h3>
    <div className="ai-card">
      <div className="ai-row"><Icon name="spark" /><div><b>{ready ? config.model : t("connections.model", "Model")}</b>
        <span>{!ready ? t("connections.noModelYet", "No model is set up. The chat needs one, or an agent.") : status.problem ? status.problem
          : `${where}. ${status.answered ? t("connections.answered", "Answered {when}.", { when: ago(status.answered) }) : reached || t("connections.notUsed", "It has not answered here yet.")}`}</span></div>
        {ready && <State ok={status.problem ? false : status.answered ? true : null}>{status.problem ? t("connections.bad", "Does not work") : status.answered ? t("connections.works", "Works") : t("connections.untried", "Not tried yet")}</State>}
        {ready ? <button type="button" className="secondary" disabled={checking} onClick={() => void check()}>{checking ? t("ai.check.busy", "Checking…") : t("connections.again", "Check again")}</button>
          : <button type="button" className="secondary" onClick={onSetup}>{t("ai.setup", "Set up AI")}</button>}</div>
      {cards.map((card) => <AgentRow key={card.name} host={host} card={card} chats={chats} canWrite={canWrite} />)}
      {host.aiFiles && canWrite && <div className="ai-row"><Icon name="plus" /><div><b>{t("agents.add", "Add an agent")}</b><span>{host.localAgents
        ? t("connections.addHint", "A program on this computer such as Claude Code, or an agent on another device.") : t("connections.addThere", "An agent on another device that reads this vault.")}</span></div>
        <button type="button" className="secondary" onClick={onAddAgent}>{t("connections.addButton", "Add…")}</button></div>}
    </div>
    <h3>{t("connections.reach", "What it can reach")}</h3>
    <div className="ai-card">
      <div className="ai-row"><Icon name="file" /><div><b>{t("connections.notes", "Your notes in this vault")}</b><span>{t("connections.notesHint", "Search, read, links, tags and tasks.")}{" "}
        {config.writeMode === "read" ? t("connections.readOnly", "It cannot change anything.") : config.writeMode === "auto" ? t("connections.auto", "It writes at once, with Undo.") : t("connections.asks", "Changes wait for you.")}</span></div>
        <button type="button" className="secondary" onClick={onSetup}>{t("connections.change", "Change")}</button></div>
      <div className="ai-row"><Icon name="globe" /><div><b>{t("connections.web", "The web")}</b><span>{config.searchMode === "off" ? t("connections.webOff", "Off. The chat does not search.")
        : !searching ? t("connections.webKey", "{name} needs its key or address in Settings.", { name: SEARCHERS[config.searcher].name }) : service}</span></div>
        {config.searchMode !== "off" && <State ok={searching && status.searched ? true : null}>{searching && status.searched ? t("connections.works", "Works") : t("connections.untried", "Not tried yet")}</State>}
        <button type="button" className="secondary" onClick={onSetup}>{t("connections.change", "Change")}</button></div>
      <div className="ai-row"><Icon name="image" /><div><b>{t("connections.images", "Images")}</b><span>{status.images === "no" ? t("connections.imagesNo", "{model} cannot read images.", { model: config.model })
        : t("connections.imagesHint", "Depends on the model. If it cannot read images, the chat says so.")}</span></div>
        <State ok={status.images === "yes" ? true : null}>{status.images === "yes" ? t("connections.works", "Works") : status.images === "no" ? t("connections.no", "No") : t("connections.untried", "Not tried yet")}</State></div>
    </div>
    <h3>{t("connections.not", "Not possible")}</h3>
    <div className="ai-card"><div className="ai-row"><Icon name="x" /><div><b>{t("connections.other", "Mail, calendar and other services")}</b><span>{t("connections.otherHint", "The chat has no access to them.")}</span></div></div></div>
    {hasKey && <p className="ai-quiet">{t("connections.key", "Keys are kept on this device and never shown.")}</p>}
  </div>;
}

function AgentRow({ host, card, chats, canWrite }: { host: NoteHost; card: AgentCard; chats: AgentChat[]; canWrite: boolean }) {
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
  return <><div className="ai-row"><Icon name="server" /><div><b>{agentTitle(card, card.name)}</b><span>{t("connections.agent", "/{name}. Reads your messages in this vault and writes back.", { name: card.name })}</span></div>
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

const COLUMNS: { title: string; states: AgentState[] }[] = [
  { title: STATE_TEXT.needs_you, states: ["needs_you", "failed"] }, { title: STATE_TEXT.working, states: ["working"] },
  { title: STATE_TEXT.waiting, states: ["waiting"] }, { title: STATE_TEXT.done, states: ["done", "stopped"] },
];

function Work({ host, onOpen, onAddAgent, canWrite }: PageProps) {
  const { cards, chats } = useAgents(host);
  const jobs = chats.map((chat) => ({ chat, note: chat.events.find(isMessage)?.note?.path }));
  const notes = new Set(jobs.flatMap((job) => job.note ?? [])).size;
  return <div className="ai-page wide">
    <div className="ai-page-head"><h2>{t("agents.work", "Agent work")}</h2>
      <small>{jobs.length ? t("agents.workCount", "{jobs} from {notes}", {
        jobs: jobs.length === 1 ? t("agents.oneJob", "1 job") : t("agents.jobs", "{count} jobs", { count: String(jobs.length) }),
        notes: notes === 1 ? t("agents.oneNote", "1 note") : t("agents.notes", "{count} notes", { count: String(notes) }) }) : ""}</small></div>
    {!jobs.length ? <><p>{cards.length ? strong(t("agents.workEmpty", "Nothing yet. Write **/{name}** and the job on a line of any note, then press Send under it.", { name: cards[0].name }))
      : t("agents.none", "An agent such as Claude Code can take work straight from a note and answer here.")}</p>
      {!cards.length && canWrite && <div className="ai-page-actions"><button type="button" className="primary" onClick={onAddAgent}>{t("agents.add", "Add an agent")}</button></div>}</>
      : <div className="ai-board">{COLUMNS.map((column) => {
        const here = jobs.filter((job) => column.states.includes(job.chat.state)).slice(0, 50);
        return <section key={column.title} aria-label={column.title} className={here.length ? undefined : "none"}><h3>{column.title}<small>{here.length}</small></h3>
          {here.map(({ chat, note }) => <article key={chat.id}><b>{chat.title}</b>
            {note && <button type="button" className="link" onClick={() => onOpen(note)}><Icon name="file" />{note.split("/").pop()!.replace(/\.md$/i, "")}</button>}
            <div className="agent-line"><JobStatus host={host} chat={chat} title={cards.find((card) => card.name === chat.agent)?.label || chat.agent} /></div></article>)}
        </section>;
      })}</div>}
  </div>;
}
