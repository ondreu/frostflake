// Loaded with the settings and the Agents page.
// The user's own agents that use this vault, wherever they live: when each
// was last here, a switch that cuts it off at once, and Remove.
import { useEffect, useState } from "react";
import { allowDevice, deviceCode, refuseDevice } from "./agent-device";
import { DeviceAsks } from "./agent-device-ask";
import { agentTitle, refreshAgents, seenText, switchAgent } from "./ai-agents";
import { useConnected } from "./use-connected";
import type { ConnectedRow } from "./ai-connected-list";
import { problem as words } from "./ai-change";
import { openAi } from "./ai-open";
import type { LocalAgentList, NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import "./ai.css";
import "./ai-connected.css";

function Toggle({ label, on, disabled, onChange }: { label: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return <button type="button" role="switch" className="toggle" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}><i aria-hidden="true" /></button>;
}

export default function ConnectedAgents({ host, onConnect, onWrite }: { host: NoteHost; onConnect?: () => void; /** Leaves the settings for the chat. */ onWrite?: () => void }) {
  const { rows, local, cards, devices, me, reload } = useConnected(host);
  const [canWrite, setCanWrite] = useState(false);
  useEffect(() => { let active = true; void host.capabilities().then((can) => { if (active) setCanWrite(can.write && !!host.aiFiles); }, () => {}); return () => { active = false; }; }, [host]);
  // The computer here knows devices that have no file in the vault: those the instruction was copied on.
  const known = [...devices.filter((device) => device.by || device.off || cards.some((card) => card.knows.includes(device.id))).map(({ id, name, off }) => ({ id, name, off })),
    ...Object.entries(local?.devices ?? {}).filter(([id]) => !devices.some((device) => device.id === id)).map(([id, { name }]) => ({ id, name, off: false }))];
  const trusted = cards.some((card) => card.knows.includes(me));
  const takeBack = async (id: string) => { await refuseDevice(host, id); if (local?.devices[id]) await host.localAgents!.forgetDevice(id); await refreshAgents(host); reload(); };
  return <div className="ai-connected">
    <DeviceAsks host={host} />
    <div className="ai-card">
      {rows.map((row) => <Row key={`${row.mine ? "" : "/"}${row.name}`} host={host} row={row} local={local} canWrite={canWrite} onChanged={reload} onWrite={onWrite} />)}
      {!rows.length && <div className="ai-row"><Icon name="link" /><div><b>{t("connected.none", "No agent is connected yet")}</b>
        <span>{t("connected.noneHint", "Claude Code, Codex, Hermes or another agent of yours can work with these notes, and you can write to it here from every device.")}</span></div></div>}
      {onConnect && <div className="ai-row ai-row-act"><button type="button" className={rows.length ? "secondary" : "primary"} onClick={onConnect}><Icon name="plus" />{t("agents.add", "Connect your agent")}</button></div>}
    </div>
    {known.length > 0 && <details className="ai-devices"><summary>{t("connected.devices", "Devices that may write to your agents ({count})", { count: String(known.filter((device) => !device.off).length) })}</summary>
      {known.map((device) => <DeviceRow key={device.id} name={device.name} code={device.id} here={device.id === me} off={device.off}
        onChange={!canWrite || (device.off && (!trusted || device.id === me)) ? undefined
          : () => device.off ? allowDevice(host, device.id).then(() => refreshAgents(host)) : takeBack(device.id)} />)}
    </details>}
  </div>;
}

function Row({ host, row, local, canWrite, onChanged, onWrite }: {
  host: NoteHost; row: ConnectedRow; local: LocalAgentList | null; canWrite: boolean; onChanged: () => void; onWrite?: () => void;
}) {
  const { mine, card } = row;
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState("");
  const taken = card?.switch;
  const on = (mine ? mine.on : !card!.off) && !taken?.off;
  // What its own computer turned off comes back only there.
  const locked = !mine && !!card?.off;
  const startable = mine ? !!mine.program && local!.starts : card!.starts !== "never";
  const auto = (mine ? mine.auto : card!.starts === "on") && !taken?.manual;
  const autoLocked = !mine && card!.starts === "off";
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true); setProblem("");
    try { await work(); await refreshAgents(host); onChanged(); } catch (error) { setProblem(words(error)); }
    finally { setBusy(false); }
  };
  const change = (patch: { on?: boolean; auto?: boolean }) => act(() => mine ? host.localAgents!.set(row.name, patch)
    : switchAgent(host, row.name, { ...(patch.on === undefined ? {} : { off: !patch.on }), ...(patch.auto === undefined ? {} : { manual: !patch.auto }) }));
  const remove = () => act(async () => { if (mine) await host.localAgents!.remove(row.name); else await switchAgent(host, row.name, { gone: true }); });
  const title = agentTitle(row, row.name);
  const can = mine || canWrite;
  const seen = seenText({ seen: row.seen });
  return <div className="ai-agent" data-agent={row.name} data-off={!on || undefined}>
    <div className="ai-agent-head"><Icon name="server" />
      <div><b>{title}</b><span>{on ? seen.text : t("connected.off", "Cut off")} · {row.write ? t("connected.write", "May read and change") : t("ai.mode.read", "Read only")}</span></div>
      <Toggle label={t("connected.may", "{name} may use this vault", { name: title })} on={on} disabled={busy || locked || !can} onChange={(next) => void change({ on: next })} /></div>
    {!on && <p className="ai-quiet">{locked ? t("connected.lockedHint", "It was cut off on {place} and can only be let back in there.", { place: row.place })
      : t("connected.offHint", "It gets nothing from this vault and is not started. The switch lets it back in.")}</p>}
    {row.taken && <p className="ai-error" role="alert">{t("connected.taken", "Another device uses the name /{name}, so messages do not reach this one. Remove it and connect it again: it then gets another name.", { name: row.name })}</p>}
    {on && !row.taken && (startable ? <label className="ai-agent-line"><span>{t("connected.auto", "Starts by itself when you write to it")}
      {autoLocked && <small>{t("connected.autoLocked", "Turned off on {place}, and can only be turned on there.", { place: row.place })}</small>}</span>
      <Toggle label={t("connected.autoOf", "Start {name} when a message comes", { name: title })} on={auto} disabled={busy || autoLocked || !can} onChange={(next) => void change({ auto: next })} /></label>
      : <p className="ai-quiet">{mine && !local!.starts ? t("connected.flatpak", "This Frostflake is a Flatpak and cannot start programs of the computer. Open the agent and tell it to look at its messages from Frostflake, or connect it from the AppImage or a package of the same release: that one starts it.")
        : row.write ? t("connected.never", "Nothing starts it. It answers when it runs and looks at its messages.") : t("connected.readOnly", "It works with these notes from its own window. It cannot answer in the chat.")}</p>)}
    {problem && <p className="ai-error" role="alert">{problem}</p>}
    {editing && mine ? <ProgramForm host={host} agent={mine} place={local!.place} onDone={() => { setEditing(false); onChanged(); }} /> : asking ? <div className="ai-page-actions">
      <span>{t("connected.removeAsk", "Remove {name}? It is refused from its next call on. Its conversations stay.", { name: title })}</span>
      <button type="button" className="primary" disabled={busy} onClick={() => void remove()}>{t("connected.remove", "Remove")}</button>
      <button type="button" className="secondary" onClick={() => setAsking(false)}>{t("common.cancel", "Cancel")}</button></div>
      : <div className="ai-page-actions">
        {on && card && (row.write || startable) && <button type="button" className="secondary" onClick={() => { onWrite?.(); openAi({ chat: `new:${row.name}` }); }}>{t("agents.write", "Write to it")}</button>}
        {mine && local!.starts && <button type="button" className="secondary" onClick={() => setEditing(true)}>{t("connected.program", "Program and folder…")}</button>}
        {can && <button type="button" className="secondary" onClick={() => setAsking(true)}>{t("connected.remove", "Remove")}</button>}</div>}
  </div>;
}

/** What this computer starts for the agent. The system asks once more, outside the page. */
function ProgramForm({ host, agent, place, onDone }: { host: NoteHost; agent: { name: string; label: string; program: string; args: string[]; folder: string }; place: string; onDone: () => void }) {
  // One on each line, so that an argument with spaces stays one.
  const [command, setCommand] = useState([agent.program, ...agent.args].join("\n").trim());
  const [folder, setFolder] = useState(agent.folder);
  const [called, setCalled] = useState(place);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    const [program, ...args] = command.split("\n").filter((line) => line.trim());
    setBusy(true); setProblem("");
    try { if (await host.localAgents!.add({ name: agent.name, label: agent.label, program: program.trim(), args, folder }, called.trim())) onDone(); }
    catch (error) { setProblem(words(error)); }
    finally { setBusy(false); }
  }
  return <form className="ai-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <label className="ai-field"><span>{t("connected.command", "Program, and each argument on its own line")}</span><textarea rows={Math.min(9, command.split("\n").length + 1)} value={command} spellCheck={false} autoCapitalize="off" onChange={(event) => setCommand(event.currentTarget.value)} />
      <small>{t("agents.commandHint", "It reads the message on standard input and prints the answer.")}</small></label>
    <div className="ai-field"><span>{t("agents.folder", "Folder it works in")}</span><div className="ai-folder"><output>{folder || t("agents.noFolder", "None chosen")}</output>
      <button type="button" className="secondary" onClick={() => void host.localAgents!.pickFolder(t("agents.folderTitle", "Where should the agent work?")).then((path) => { if (path) setFolder(path); }, (error) => setProblem(words(error)))}>{t("agents.choose", "Choose…")}</button></div>
      <small>{t("agents.folderHint", "It uses that folder's own settings and permissions. A folder in the vault is refused, because its settings would sync.")}</small></div>
    <label className="ai-field"><span>{t("agents.placeHere", "What you call this computer")}</span><input value={called} maxLength={60} onChange={(event) => setCalled(event.currentTarget.value)} /></label>
    {problem && <p className="ai-error" role="alert">{problem}</p>}
    <div className="ai-page-actions"><button type="submit" className="primary" disabled={busy || !command.trim() || !folder}>{t("common.save", "Save")}</button>
      <button type="button" className="secondary" onClick={onDone}>{t("common.cancel", "Cancel")}</button></div>
  </form>;
}

function DeviceRow({ name, code, here, off, onChange }: { name: string; code: string; here: boolean; off: boolean; onChange?: () => Promise<void> }) {
  const [problem, setProblem] = useState("");
  return <div className="ai-row"><Icon name="lock" /><div><b>{name || t("connected.device", "A device")}{here ? ` (${t("connected.thisDevice", "this device")})` : ""}</b>
    <span>{deviceCode(code)}{off ? ` · ${t("connected.refused", "Not allowed")}` : ""}</span>
    {problem && <span className="ai-error" role="alert">{problem}</span>}</div>
    {onChange && <button type="button" className="secondary" onClick={() => void onChange().catch((error) => setProblem(words(error)))}>{off ? t("device.allow", "Allow") : t("connected.takeBack", "Take back")}</button>}</div>;
}
