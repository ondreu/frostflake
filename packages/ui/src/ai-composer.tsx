// The message box: what goes along (the open note, notes, a folder, images),
// a skill to run, and "/" for skills and agents.
import { lazy, Suspense, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { agentTitle, cutOff, holdOf, askAgent } from "./ai-agents";
import { attachmentKey, attachmentName, imageAttachment, type Attachment } from "./ai-attachments";
import type { AttachKind } from "./ai-attach";
import { chatVault, currentConversation, sendMessage, stopChat } from "./ai-chat-store";
import { shareModeNow } from "./ai-config";
import { FROSTY } from "./ai-assistants";
import { agentLine } from "./ai-files";
import { onOpenAiBeside, takeAiDraft } from "./ai-open";
import { chosenAgent, setWho, useAssistant, useChat, useSkills, useWho } from "./ai-view";
import { useAgents } from "./agent-lines";
import type { NoteHost } from "./host";
import { Icon } from "./icons";
import type { IconName } from "./icons";
import { t } from "./i18n";
import { SheetMenu } from "./phone-sheet";
import { useDailySettings, useInboxDevice } from "./ai-daily";
import { slashSkill, type Skill } from "./ai-skills";
import { shownName } from "./note-names.ts";

const AttachPicker = lazy(() => import("./ai-attach"));

/** Unsent text and attachments live outside the mounted component, per conversation; they stay when another note is opened. */
type Draft = { text: string; attachments: Attachment[]; skill: Pick<Skill, "name" | "instruction" | "asks"> | null };
const EMPTY: Draft = { text: "", attachments: [], skill: null };
const drafts = new Map<string, Draft>();

export function Composer({ host, notePath, onChanged, ready, compact = false }: {
  host: NoteHost; notePath?: string | null; onChanged?: (path: string) => void; ready: boolean; compact?: boolean;
}) {
  const { assistant, config } = useAssistant(host);
  const { running } = useChat();
  const { cards, chats, me, loaded: agentsLoaded } = useAgents(host);
  const skills = useSkills(host);
  const who = useWho();
  const conversation = currentConversation();
  const daily = useDailySettings();
  const inbox = useInboxDevice();
  const key = `${chatVault()}|${who.agent ? `agent:${who.agent}:${who.chat ?? "new"}` : conversation ? `chat:${conversation.id}` : "new"}`;
  const [draft, setDraftState] = useState<Draft>(() => drafts.get(key) ?? EMPTY);
  const setDraft = (patch: Partial<Draft>) => {
    const next = { ...(drafts.get(key) ?? EMPTY), ...patch };
    if (next.text || next.attachments.length || next.skill) drafts.set(key, next); else drafts.delete(key);
    setDraftState(next);
  };
  useEffect(() => { setDraftState(drafts.get(key) ?? EMPTY); }, [key]);
  useEffect(() => {
    const take = () => { const wanted = takeAiDraft(); if (!wanted) return; if (!drafts.get(key)?.text) setDraft({ text: wanted }); box.current?.focus(); };
    take();
    return onOpenAiBeside(take);
  }, [key]);
  const { text, attachments, skill } = draft;
  const [skipNote, setSkipNote] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [picker, setPicker] = useState<AttachKind | null>(null);
  const [active, setActive] = useState(0);
  const [closed, setClosed] = useState("");
  const [problem, setProblem] = useState("");
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const plus = useRef<HTMLDivElement>(null);
  const list = useId();
  const agent = who.agent ? cards.find((card) => card.name === who.agent) : undefined;
  const agentName = who.agent ? agent?.label || who.agent : "";
  const job = agentLine(text, cards.map((card) => card.name));
  const forAgent = !!who.agent || !!job?.job;
  const asked = who.agent ? agent : cards.find((card) => card.name === job?.name && job.job);
  const no = who.agent && !agent && agentsLoaded ? t("agents.goneNow", "{name} is not connected to this vault any more.", { name: who.agent }) : asked ? cutOff(asked) : null;
  // What stands in the way is said before the message is written, not after.
  const hold = !no && asked && !(who.chat && chats.find((item) => item.id === who.chat)?.state === "waiting") ? holdOf(asked, me) : null;
  const attach = config.attachOpenNote && notePath && /\.md$/i.test(notePath) && skipNote !== notePath ? notePath : null;
  const chat = who.chat ? chats.find((item) => item.id === who.chat) : undefined;

  useEffect(() => {
    if (!menu) return;
    const away = (event: PointerEvent) => { if (!plus.current?.contains(event.target as Node)) setMenu(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [menu]);

  // "/" at the start offers skills and agents until a name is finished.
  const typed = /^\/([^\n]{0,40})$/.exec(text)?.[1];
  const choices: { id: string; icon: IconName; label: string; hint: string; pick: () => void }[] = typed === undefined || closed === text || job ? [] : [
    ...skills.filter((item) => item.name.toLowerCase().includes(typed.toLowerCase())).map((item) => ({ id: `skill:${item.name}`, icon: "spark" as const, label: `/${item.name}`, hint: item.description,
      pick: () => setDraft({ text: "", skill: { name: item.name, instruction: item.instruction, ...(item.asks ? { asks: item.asks } : {}) } }) })),
    ...cards.filter((card) => !cutOff(card)).filter((card) => `${card.name} ${card.label}`.toLowerCase().includes(typed.toLowerCase())).map((card) => ({ id: `agent:${card.name}`, icon: "server" as const,
      label: `/${card.name}`, hint: [card.label, card.place].filter(Boolean).join(", "), pick: () => setDraft({ text: `/${card.name} ` }) })),
  ].slice(0, 12);
  useEffect(() => setActive(0), [typed]);
  const choose = (index: number) => { choices[index]?.pick(); box.current?.focus(); };

  // `/translate Czech` runs the skill with what follows it, without picking it from the list first.
  const typedSkill = skill || job ? null : slashSkill(text, skills);
  const can = !(forAgent && no) && (ready || forAgent) && (!!text.trim() || !!skill) && !sending;
  async function send() {
    if (!can || (running && !forAgent)) return;
    setProblem("");
    const run = skill ?? typedSkill?.skill ?? null;
    const words = typedSkill ? typedSkill.rest : text;
    const note = attach ? await host.readNote(attach).then((snapshot) => ({ path: snapshot.path, source: snapshot.source }), () => null) : null;
    if (forAgent) {
      const name = who.agent ?? job!.name;
      const said = who.agent ? [run?.instruction, words.trim()].filter(Boolean).join("\n\n") : job!.job;
      setSending(true);
      try {
        // The note goes along once; later messages of the chat are about the same one.
        const known = chat?.events.some((event) => event.note?.path === note?.path);
        const id = await askAgent(host, name, said, { ...(who.agent && who.chat ? { chat: who.chat } : {}), note: known ? null : note });
        setDraft(EMPTY);
        setWho({ agent: name, chat: id });
      } catch (error) { setProblem((error as Error)?.message ?? t("agents.notSent", "The message could not be sent.")); }
      finally { setSending(false); }
      return;
    }
    setDraft(EMPTY);
    await sendMessage({ host, agent: chosenAgent(), text: words, note, attachments, skill: run, daily, inbox, changed: onChanged });
  }

  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (choices.length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setActive((active + (event.key === "ArrowDown" ? 1 : choices.length - 1)) % choices.length);
        return;
      }
      // A whole name is a whole command, unless the skill has something to ask for.
      if (event.key === "Enter" && typedSkill && !typedSkill.skill.asks && !event.shiftKey) { event.preventDefault(); void send(); return; }
      if (event.key === "Enter" || event.key === "Tab") { event.preventDefault(); choose(Math.min(active, choices.length - 1)); return; }
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setClosed(text); return; }
    }
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); }
    if (event.key === "Backspace" && !text && skill) setDraft({ skill: null });
  }

  const addItems = (items: Attachment[]) => {
    const now = drafts.get(key)?.attachments ?? [];
    const have = new Set(now.map(attachmentKey));
    setDraft({ attachments: [...now, ...items.filter((item) => !have.has(attachmentKey(item)))] });
  };
  async function fromDevice(files: FileList | File[]) {
    setProblem("");
    for (const item of Array.from(files).slice(0, 6)) {
      try { addItems([await imageAttachment(item, item.name || "image")]); } catch (error) { setProblem((error as Error).message); }
    }
  }
  const phone = !!document.querySelector(".phone-shell");
  const kinds: { id: string; icon: IconName; label: string; hint?: string; onSelect: () => void }[] = [
    { id: "notes", icon: "file", label: phone ? t("ai.attach.notesShort", "Notes") : t("ai.attach.notes", "Notes…"), hint: t("ai.attach.notesHint", "Pick one or more"), onSelect: () => setPicker("note") },
    { id: "folder", icon: "folder", label: phone ? t("ai.attach.folderShort", "Folder") : t("ai.attach.folder", "Folder…"), hint: t("ai.attach.folderHint", "All notes in it"), onSelect: () => setPicker("folder") },
    { id: "device", icon: phone ? "image" : "upload", label: phone ? t("ai.attach.photo", "Photo or image") : t("ai.attach.device", "Image from this device…"), hint: t("ai.attach.photoHint", "From this phone"), onSelect: () => file.current?.click() },
    { id: "vault", icon: "image", label: phone ? t("ai.attach.vaultShort", "Image from the vault") : t("ai.attach.vault", "Image from the vault…"), onSelect: () => setPicker("image") },
  ];
  const chip = (id: string, icon: IconName, name: string, remove: string, onRemove: () => void) => <span key={id} className="ai-attach-chip"><Icon name={icon} /><span>{name}</span>
    <button type="button" className="icobtn" aria-label={remove} onClick={onRemove}><Icon name="x" /></button></span>;
  const share = shareModeNow(config);
  const free = config.writeMode === "auto" && share === "never" && config.searchMode !== "ask";
  const foot = forAgent ? t("agents.composerHint", "Goes to {name} through your vault", { name: agentTitle(asked, who.agent ?? job?.name ?? "") })
    : config.writeMode === "read" ? t("ai.mode.readShort", "Read only")
    : free ? t("ai.mode.freeShort", "Works without asking") : config.writeMode === "auto" ? t("ai.mode.autoShort", "Writes at once, with Undo") : t("ai.mode.confirmShort", "Changes wait for you");
  const placeholder = who.agent ? t("agents.placeholder", "Message {name}…", { name: agentName })
    : skill ? skill.asks ?? t("skills.add", "Add something, or just send") : assistant.id === FROSTY ? t("ai.placeholder", "Ask about your notes, or ask for a change…") : t("assistants.placeholder", "Ask {name}…", { name: assistant.name });

  return (
    <form className={`ai-composer${compact ? " compact" : ""}`} onSubmit={(event) => { event.preventDefault(); void send(); }}
      onDragOver={(event) => { if (!forAgent && Array.from(event.dataTransfer.items).some((item) => item.type.startsWith("image/"))) event.preventDefault(); }}
      onDrop={(event) => { const files = Array.from(event.dataTransfer.files).filter((item) => item.type.startsWith("image/")); if (!forAgent && files.length) { event.preventDefault(); void fromDevice(files); } }}>
      {choices.length > 0 && <ul id={list} className="ai-choices" role="listbox" aria-label={t("ai.choices", "Skills and agents")}>
        {choices.map((item, index) => <li key={item.id} id={`${list}-${index}`} role="option" aria-selected={index === active}
          onPointerDown={(event) => { event.preventDefault(); choose(index); }} onPointerEnter={() => setActive(index)}>
          <Icon name={item.icon} /><b>{item.label}</b><small>{item.hint}</small></li>)}
      </ul>}
      {(skill || attach || (!forAgent && attachments.length > 0)) && <div className="ai-chips">
        {skill && chip("skill", "spark", skill.name, t("skills.detach", "Don't run {name}", { name: skill.name }), () => setDraft({ skill: null }))}
        {attach && !(forAgent && chat?.events.some((event) => event.note?.path === attach)) && chip("open", "file", shownName(attach), t("ai.detach", "Don't send the open note"), () => setSkipNote(attach))}
        {!forAgent && attachments.map((item) => chip(attachmentKey(item), item.kind === "folder" ? "folder" : item.kind === "image" ? "image" : "file", attachmentName(item),
          t("ai.detachItem", "Don't send {name}", { name: attachmentName(item) }), () => setDraft({ attachments: attachments.filter((other) => other !== item) })))}
      </div>}
      <textarea ref={box} aria-label={t("ai.message", "Message")} rows={compact ? 1 : 2} value={text} placeholder={placeholder}
        role={choices.length ? "combobox" : undefined} aria-expanded={choices.length ? true : undefined} aria-controls={choices.length ? list : undefined}
        aria-activedescendant={choices.length ? `${list}-${active}` : undefined}
        onPaste={(event) => { const files = Array.from(event.clipboardData.files).filter((item) => item.type.startsWith("image/")); if (files.length && !forAgent) { event.preventDefault(); void fromDevice(files); } }}
        onChange={(event) => setDraft({ text: event.currentTarget.value })} onKeyDown={onKey} />
      {problem && <p className="ai-error" role="alert">{problem}</p>}
      {forAgent && (no || hold) && !(who.chat && chat && ["waiting", "working"].includes(chat.state)) && <p className="ai-hold">{no ?? hold!.text}</p>}
      <div className="ai-composer-foot">
        {!forAgent && <div className="ai-plus" ref={plus} onKeyDown={(event) => { if (event.key === "Escape" && menu) { event.stopPropagation(); setMenu(false); } }}>
          <button type="button" className="icobtn" aria-label={t("ai.attach.open", "Attach")} title={t("ai.attach.open", "Attach")} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Icon name="plus" /></button>
          {menu && !phone && <div className="ai-menu" role="menu" aria-label={t("ai.attach.open", "Attach")}>
            {kinds.map((item) => <button key={item.id} type="button" role="menuitem" onClick={() => { setMenu(false); item.onSelect(); }}><Icon name={item.icon} /><span>{item.label}</span></button>)}
          </div>}
          <input ref={file} type="file" accept="image/*" multiple hidden onChange={(event) => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; void fromDevice(files); }} />
        </div>}
        <small>{foot}</small>
        {running && !forAgent
          ? <button type="button" className="secondary ai-stop" onClick={stopChat}><Icon name="square" />{t("ai.stop", "Stop")}</button>
          : <button type="submit" className="icobtn ai-send" disabled={!can} aria-label={t("ai.send", "Send message")}><Icon name="arrowUp" /></button>}
      </div>
      {menu && phone && <SheetMenu title={t("ai.attach.open", "Attach")} items={kinds.map((item) => ({ ...item, onSelect: () => { setMenu(false); item.onSelect(); } }))} onClose={() => setMenu(false)} />}
      {picker && <Suspense fallback={null}><AttachPicker host={host} kind={picker} current={attachments} onAdd={addItems} onClose={() => setPicker(null)} /></Suspense>}
    </form>
  );
}
