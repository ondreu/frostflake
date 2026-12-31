// "Connect your agent": pick it, copy one instruction, and it is in the list.
import { useEffect, useId, useRef, useState } from "react";
import { deviceName, thisDevice } from "./agent-device";
import { connectCommand, connectInstruction, type AgentKind } from "./agent-instruction";
import { agentTitle, holdOf } from "./ai-agents";
import { useConnected } from "./use-connected";
import type { ConnectedRow } from "./ai-connected-list";
import { AiDialog } from "./ai-frame";
import { openAi } from "./ai-open";
import { vaultFolder, vaultProgram } from "./ai-view";
import type { AgentProgram, NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import "./ai.css";
import "./ai-connected.css";

const KINDS: { value: AgentKind; label: string }[] = [
  { value: "claude", label: "Claude Code" }, { value: "codex", label: "Codex" }, { value: "hermes", label: "Hermes" }, { value: "other", label: t("connect.other", "Another") },
];

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }) {
  const id = useId();
  return <div className="ai-field"><span id={id}>{label}</span><div className="seg" role="group" aria-labelledby={id}>{options.map((item) =>
    <button key={item.value} type="button" aria-pressed={value === item.value} onClick={() => onChange(item.value)}>{item.label}</button>)}</div></div>;
}

const keyOf = (row: ConnectedRow) => `${row.name}|${row.place}|${!!row.mine}`;

/** `onWrite`: leaves whatever the form is in, for the chat. */
export function ConnectForm({ host, onWrite }: { host: NoteHost; onWrite: () => void }) {
  const folder = vaultFolder();
  const { rows, local, me } = useConnected(host);
  const [app, setApp] = useState<AgentProgram | null>(null);
  const [device, setDevice] = useState<string | null | undefined>(undefined);
  const [kind, setKind] = useState<AgentKind>("claude");
  const [there, setThere] = useState(false);
  const [write, setWrite] = useState(true);
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [copied, setCopied] = useState<"" | "yes" | "failed">("");
  /** Who was there when the instruction was copied. */
  const before = useRef<string[]>([]);
  const since = useRef(Date.now());
  useEffect(() => {
    let active = true;
    void vaultProgram().then((path) => { if (active) setApp(path); });
    void thisDevice().then((own) => { if (active) setDevice(own?.key ?? null); });
    return () => { active = false; };
  }, []);
  const canHere = !!folder && !!app;
  const here = canHere && !there;
  const choice = { kind, name, command, write, here: here ? app : null, instead: local?.runner, vault: folder?.split(/[\\/]/).filter(Boolean).pop() ?? "", device: device ?? null };
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => { since.current = Date.now(); before.current = rows.map(keyOf); setCopied("yes"); },
    () => setCopied("failed"));
  const change = <T,>(set: (value: T) => void) => (value: T) => { set(value); setCopied(""); };
  // Connecting says "here now"; a clock that differs a little must not hide it.
  const arrived = copied === "yes" ? rows.find((row) => row.fresh > since.current - 5_000 && (!before.current.includes(keyOf(row)) || (kind === "other" ? row.label === name.trim() : row.name === kind))) : undefined;
  if (arrived) {
    const hold = arrived.card ? holdOf(arrived.card, me) : null;
    return <div className="ai-form ai-connect" role="status">
      <p className="ai-arrived"><Icon name="check" /><b>{t("connect.done", "{name} is connected.", { name: agentTitle(arrived, arrived.name) })}</b></p>
      <p>{hold?.text ?? t("connect.doneText", "Choose it in the chat, or write /{name} in a note, from any device that has this vault.", { name: arrived.name })}</p>
      <div className="ai-page-actions"><button type="button" className="primary" onClick={() => { onWrite(); openAi({ chat: `new:${arrived.name}` }); }}>{t("agents.write", "Write to it")}</button>
        <button type="button" className="secondary" onClick={() => setCopied("")}>{t("connect.another", "Connect another")}</button></div>
    </div>;
  }
  return <div className="ai-form ai-connect">
    <Choice label={t("connect.which", "Which agent")} value={kind} options={KINDS} onChange={change(setKind)} />
    {kind === "other" && <>
      <label className="ai-field"><span>{t("connect.name", "Its name")}</span><input value={name} maxLength={40} placeholder={t("connect.nameExample", "My agent")} onChange={(event) => change(setName)(event.currentTarget.value)} /></label>
      <label className="ai-field"><span>{t("connect.command", "Command that starts it (optional)")}</span>
        <input value={command} spellCheck={false} autoCapitalize="off" placeholder="my-agent --quiet" onChange={(event) => change(setCommand)(event.currentTarget.value)} />
        <small>{t("connect.commandHint", "It reads the message on standard input and prints its answer. Without a command it answers only when it runs by itself.")}</small></label>
    </>}
    {canHere && <Choice label={t("connect.where", "Where it runs")} value={there ? "there" : "here"} onChange={(value) => change(setThere)(value === "there")} options={[
      { value: "here", label: t("agents.here", "This computer") }, { value: "there", label: t("connect.there", "Another computer or NAS") }]} />}
    {!here && <p className="ai-quiet">{t("connect.thereHint", "The vault has to be a folder on the computer where the agent runs, for example by sync.")}</p>}
    <Choice label={t("connect.access", "What it may do in this vault")} value={write ? "write" : "read"} onChange={(value) => change(setWrite)(value === "write")} options={[
      { value: "read", label: t("ai.mode.read", "Read only") }, { value: "write", label: t("connect.write", "Read and change") }]} />
    {here && local?.starts === false && !app!.keeps && <p className="ai-warn" role="note">{t("connect.flatpak", "This Frostflake is a Flatpak. The agent can use your notes, but a Flatpak cannot start programs of the computer, so writing to it in the chat does not start it. For that, install Frostflake as an AppImage or a package from the same release and connect the agent there.")}</p>}
    {here && app!.keeps && <p className="ai-quiet">{t("connect.helper", "This also sets up a small helper that runs in the background and starts the agent when you write to it. It is updated and removed together with Frostflake.")}</p>}
    {device === null && <p className="ai-warn" role="note">{t("connect.noKey", "This page can keep no key, so messages from here cannot start the agent. Copy the instruction from the app, or from a browser that keeps this vault and is opened over https.")}</p>}
    <div className="ai-page-actions">
      <button type="button" className="primary" disabled={device === undefined} onClick={() => void copy(connectInstruction(choice))}><Icon name="copy" />{t("connect.copy", "Copy the instruction")}</button>
      <button type="button" className="secondary" disabled={device === undefined} onClick={() => void copy(connectCommand(choice))}>{t("connect.copyCommand", "Only the command")}</button></div>
    <p className="ai-connect-wait" role="status">{copied === "yes" ? t("connect.copied", "Copied. Paste it into your agent. It shows up here as soon as it is connected.")
      : copied && t("connect.copyFailed", "Could not copy. Open the instruction below, select it and copy it.")}</p>
    <details><summary>{t("connect.show", "Show the instruction")}</summary><pre tabIndex={0}>{connectInstruction(choice)}</pre></details>
    <p className="ai-quiet">{t("connect.trust", "Messages start the agent only when they come from a device you allowed; this one ({device}) is allowed with the instruction. Which program runs, and in which folder, is decided only on the agent's own computer.", { device: deviceName() })}</p>
  </div>;
}

export default function ConnectAgent({ host, onClose }: { host: NoteHost; onClose: () => void }) {
  return <AiDialog title={t("agents.add", "Connect your agent")} onClose={onClose}><ConnectForm host={host} onWrite={onClose} /></AiDialog>;
}
