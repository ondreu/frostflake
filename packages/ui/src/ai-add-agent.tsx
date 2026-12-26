// "Add an agent": one that this computer runs, or one that lives elsewhere.
import { useEffect, useId, useState } from "react";
import { askAgent, refreshAgents } from "./ai-agents";
import { AiDialog } from "./ai-frame";
import { AGENTS_FOLDER, isAgentName } from "./ai-files";
import type { NoteHost } from "./host";
import { t } from "./i18n";
import { openAi } from "./ai-open";

const PROGRAMS = [
  { id: "claude", label: "Claude Code", program: "claude", args: ["-p"] },
  { id: "codex", label: "Codex", program: "codex", args: ["exec", "-"] },
  // Its command depends on how it was installed, so the user gives it.
  { id: "hermes", label: "Hermes", program: "", args: [] },
  { id: "other", label: t("agents.other", "Another program"), program: "", args: [] },
];
const slug = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{Mn}/gu, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/, "");

export default function AddAgent({ host, onClose }: { host: NoteHost; onClose: () => void }) {
  const local = host.localAgents;
  const [where, setWhere] = useState<"here" | "there">(local ? "here" : "there");
  const [choice, setChoice] = useState(PROGRAMS[0]);
  const [name, setName] = useState("claude");
  const [place, setPlace] = useState("");
  const [command, setCommand] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [added, setAdded] = useState("");
  const names = useId();
  useEffect(() => { void local?.read().then((settings) => { if (settings.place) setPlace(settings.place); }, () => {}); }, [local]);
  const here = where === "here";
  const ready = isAgentName(name) && (!here || (folder && (choice.program || command.trim())));

  async function add() {
    setBusy(true); setProblem("");
    try {
      if (here) {
        const [program, ...args] = choice.program ? [choice.program, ...choice.args] : command.trim().split(/\s+/);
        if (!await local!.add({ name, label: choice.id === "other" ? "" : choice.label, program, args, folder }, place.trim())) return;
      } else {
        const path = `${AGENTS_FOLDER}/${name}.json`;
        if ((await host.aiFiles!.list(AGENTS_FOLDER)).includes(path)) throw new Error(t("agents.taken", "There already is an agent with this name."));
        await host.aiFiles!.write(path, `${JSON.stringify({ v: 1, label: "", place: place.trim(), seen: 0 })}\n`, null);
      }
      await refreshAgents(host);
      setAdded(name);
    } catch (error) { setProblem((error as Error)?.message ?? String(error)); }
    finally { setBusy(false); }
  }
  async function test() {
    setBusy(true);
    try {
      const chat = await askAgent(host, added, t("agents.testMessage", "Hello. This is a test from Frostflake. Answer in one sentence and change nothing."));
      onClose();
      openAi({ chat });
    } catch (error) { setProblem((error as Error)?.message ?? String(error)); setBusy(false); }
  }

  if (!host.aiFiles) return <AiDialog title={t("agents.add", "Connect an outside agent")} onClose={onClose}><p>{t("agents.noFiles", "This vault cannot keep agent conversations.")}</p></AiDialog>;
  if (added) return <AiDialog title={t("agents.added", "/{name} is added", { name: added })} onClose={onClose}>
    <p>{t("agents.addedText", "You can now write **/{name}** in any note or chat to give it work.", { name: added }).split("**").map((part, index) => index % 2 ? <b key={index}>{part}</b> : part)}</p>
    {!here && <Elsewhere name={added} place={place} />}
    {problem && <p className="ai-error" role="alert">{problem}</p>}
    <div className="ai-dialog-foot"><button type="button" className="primary" disabled={busy} onClick={() => void test()}>{t("agents.test", "Send a test message")}</button>
      <button type="button" className="secondary" onClick={onClose}>{t("common.done", "Done")}</button></div>
  </AiDialog>;
  return <AiDialog title={t("agents.add", "Connect an outside agent")} onClose={onClose}>
    <form className="ai-form" onSubmit={(event) => { event.preventDefault(); if (ready && !busy) void add(); }}>
      {local && <div className="ai-field"><span>{t("agents.where", "Where it runs")}</span><div className="seg" role="group" aria-label={t("agents.where", "Where it runs")}>
        <button type="button" aria-pressed={here} onClick={() => setWhere("here")}>{t("agents.here", "This computer")}</button>
        <button type="button" aria-pressed={!here} onClick={() => setWhere("there")}>{t("agents.there", "Another device")}</button></div></div>}
      {here && <label className="ai-field"><span>{t("agents.program", "Program")}</span><select value={choice.id} onChange={(event) => {
        const next = PROGRAMS.find((item) => item.id === event.currentTarget.value)!;
        if (name === choice.id || !name) setName(next.id === "other" ? "" : next.id);
        setChoice(next);
      }}>{PROGRAMS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>}
      {here && !choice.program && <label className="ai-field"><span>{t("agents.command", "Command")}</span>
        <input value={command} spellCheck={false} autoCapitalize="off" placeholder="/home/me/bin/my-agent --quiet" onChange={(event) => setCommand(event.currentTarget.value)} />
        <small>{t("agents.commandHint", "It reads the message on standard input and prints the answer.")}</small></label>}
      <label className="ai-field"><span>{t("agents.name", "Name")}</span><input value={name} spellCheck={false} autoCapitalize="off" aria-describedby={names}
        onChange={(event) => setName(event.currentTarget.value.toLowerCase().replace(/\s/g, "-"))} onBlur={() => setName(slug(name))} />
        <small id={names}>{t("agents.nameHint", "You can then write **/{name}** in any note or chat to give it work.", { name: name || "claude" }).split("**").map((part, index) => index % 2 ? <b key={index}>{part}</b> : part)}</small></label>
      <label className="ai-field"><span>{here ? t("agents.placeHere", "What you call this computer") : t("agents.placeThere", "What you call that device")}</span>
        <input value={place} placeholder={here ? t("agents.placeHereExample", "Laptop") : t("agents.placeThereExample", "NAS")} onChange={(event) => setPlace(event.currentTarget.value)} /></label>
      {here && <div className="ai-field"><span>{t("agents.folder", "Project folder")}</span><div className="ai-folder"><output>{folder || t("agents.noFolder", "None chosen")}</output>
        <button type="button" className="secondary" onClick={() => void local!.pickFolder(t("agents.folderTitle", "Where should the agent work?")).then((path) => { if (path) setFolder(path); }, (error) => setProblem((error as Error)?.message ?? String(error)))}>{t("agents.choose", "Choose…")}</button></div>
        <small>{t("agents.folderHint", "It starts in this folder with its own settings, permissions and account. Only this computer can change the program and the folder; a synced note cannot.")}</small></div>}
      {!here && <p>{t("agents.thereHint", "Messages for it are kept in your vault and reach it by sync. It answers when that device reads them.")}</p>}
      <p className="ai-warn">{t("agents.trust", "Anyone who can change this vault can give the agent work. Add one only to a vault whose devices are all yours.")}</p>
      {problem && <p className="ai-error" role="alert">{problem}</p>}
      <div className="ai-dialog-foot"><button type="submit" className="primary" disabled={!ready || busy}>{busy ? t("common.adding", "Adding…") : t("agents.addNow", "Add")}</button>
        <button type="button" className="secondary" onClick={onClose}>{t("common.cancel", "Cancel")}</button></div>
    </form>
  </AiDialog>;
}

/** How the other device learns about its new job. */
export function Elsewhere({ name, place }: { name: string; place: string }) {
  const settings = JSON.stringify({ place, agents: [{ name, program: "claude", args: ["-p"], folder: "/path/to/project" }] }, null, 2);
  return <div className="ai-elsewhere">
    <p>{t("agents.setupMcp", "If the agent already uses this vault through MCP, tell it: read your chats with list_chats and read_chat, and answer with append_chat_reply as {name}.", { name })}</p>
    <p>{t("agents.setupRun", "To have the device start the agent by itself when a message comes, save this as agents.json there and run pkm-mcp with it:")}</p>
    <pre>{settings}</pre>
    <pre>pkm-mcp /path/to/vault --agents agents.json</pre>
  </div>;
}
