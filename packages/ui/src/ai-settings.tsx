import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  addressOf, aiKeyMoved, dropAiKey, editAi, isLocalServer, localElsewhere, localElsewhereText, searchElsewhere, searchElsewhereText, searchKeyMoved, aiKeyRemembered, aiKeyStorage, aiReady, destinationOf, hasAiKey, holdAiKey, keyStuck, loadAiKey, presetOf, presetPatch, PROVIDER_URLS, readAiConfig, readAiKey,
  aiShared, providerPatch, shareAi, shareModeNow, subscribeAiConfig, writeAiConfig, writeAiKey, type AiConfig, type AiKeyName, type AiPreset, type AiProviderKind, type AiSearcher,
} from "./ai-config";
import { chatVault } from "./ai-chat-store";
import { publishConnection } from "./ai-connection";
import { subscribeOwn, ownView, ownMembers } from "./own-devices";
import { ConnectionAsk, SearchAsk } from "./ai-connection-card";
import { openAi, type AiTarget } from "./ai-open";
import { SEARCHERS } from "./ai-research";
import { listModels } from "./ai-providers";
import { vaultHost } from "./ai-view";
import { t } from "./i18n";
import { SetCard, useSettings } from "./settings";
import { inUse, planned, WayPage, Ways } from "./settings-parts";

const ConnectedAgents = lazy(() => import("./ai-connected"));
const ConnectForm = lazy(() => import("./ai-connect").then((module) => ({ default: module.ConnectForm })));

/** The saved AI setup and whether a chat can start; re-renders on any change. */
export function useAiSetup(): { config: AiConfig; hasKey: boolean; ready: boolean } {
  const config = useSyncExternalStore(subscribeAiConfig, () => readAiConfig(), () => readAiConfig());
  const hasKey = useSyncExternalStore(subscribeAiConfig, () => hasAiKey(), () => false);
  useEffect(() => { void loadAiKey(); }, []);
  return { config, hasKey, ready: aiReady(config, hasKey) };
}

function SetRow({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="set-row" data-setting={title}>
      <div className="txt"><b>{title}</b>{hint && <span>{hint}</span>}</div>
      <div className="set-control">{children}</div>
    </div>
  );
}

export function Segments<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void;
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((option) => <button key={option.value} type="button" aria-pressed={value === option.value}
        onClick={() => onChange(option.value)}>{option.label}</button>)}
    </div>
  );
}

const PRESETS: { value: AiPreset; label: string; hint: string }[] = [
  { value: "ask", label: t("ai.mode.confirm", "Ask first"), hint: t("ai.preset.askHint", "Asks before it sends, searches or writes.") },
  { value: "once", label: t("ai.preset.once", "Ask once"), hint: t("ai.preset.onceHint", "Asks once in each chat, then goes on by itself. Every change has Undo.") },
  { value: "free", label: t("ai.preset.free", "Don't ask"), hint: t("ai.preset.freeHint", "Never asks. It sends, searches and writes by itself. The chat shows what it read and searched, and every change has Undo.") },
];

function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return <button type="button" role="switch" className="toggle" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}><i aria-hidden="true" /></button>;
}

/** Saves one key: typed once, then only removed. The value never comes back into the page. */
function KeyField({ name, label, saved, moved, onSaved }: { name: AiKeyName; label: string; saved: boolean; /** One for another address is still saved. */ moved?: boolean; onSaved?: () => void }) {
  const [key, setKey] = useState("");
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState("");
  const write = (value: string) => { setError(""); void (value ? writeAiKey(value, canRemember && remember, name) : dropAiKey(name)).then((done) => { if (!done) setError(keyStuck()); }); };
  const problem = error && <small className="ai-error" role="alert">{error}</small>;
  const canRemember = useSyncExternalStore(subscribeAiConfig, () => aiKeyStorage(name) === "encrypted", () => false);
  const remove = <button type="button" className="secondary" onClick={() => { write(""); onSaved?.(); }}>{saved ? t("ai.key.remove", "Remove key") : t("ai.key.removeOld", "Remove the old key")}</button>;
  if (saved) return <>{remove}{problem}</>;
  return <form className="ai-key-form" onSubmit={(event) => { event.preventDefault(); if (key.trim()) { write(key.trim()); setKey(""); } }}>
    <input type="password" autoComplete="off" spellCheck={false} aria-label={label} value={key}
      onChange={(event) => setKey(event.currentTarget.value)} />
    {canRemember && <label className="ai-key-remember"><input type="checkbox" checked={remember}
      onChange={(event) => setRemember(event.currentTarget.checked)} />{t("ai.key.remember", "Remember on this device (encrypted)")}</label>}
    <button type="submit" className="secondary" disabled={!key.trim()}>{t("ai.key.save", "Save key")}</button>
    {moved && remove}
    {problem}
  </form>;
}

const SEARCHER_LABELS: { value: AiSearcher; label: string }[] = [
  { value: "basic", label: t("ai.searcher.basic", "DuckDuckGo and Wikipedia (no key, short facts)") },
  { value: "tavily", label: "Tavily" }, { value: "exa", label: "Exa" },
  { value: "searxng", label: t("ai.searcher.searxng", "SearXNG (your own server)") },
  { value: "anthropic", label: t("ai.searcher.anthropic", "Anthropic (with the same key)") },
];

/** While an address or a model is typed, the user's other devices hear nothing of it. */
function useTyping() {
  const now = useRef(false);
  const set = (on: boolean) => { if (now.current !== on) { now.current = on; editAi(on); } };
  useEffect(() => () => set(false), []);
  return { on: () => set(true), off: () => set(false) };
}

/** Whether the user's own other devices get this setup. */
const useOwnDevices = (): string => useSyncExternalStore(subscribeOwn, () => { const { map } = ownView(); return map ? ownMembers(map).map((device) => device.name).join(", ") : ""; }, () => "");
const useTooLong = () => useSyncExternalStore(subscribeOwn, () => ownView().tooLong, () => 0);
/** An address that means another device's own computer. */
export function LocalNote({ agent }: { agent: string | null }) {
  const device = useSyncExternalStore(subscribeAiConfig, () => localElsewhere(agent), () => null);
  return device === null ? null : <p className="ai-settings-note" data-tone="trouble" role="note">{localElsewhereText(device)}</p>;
}

/** Settings → Workspace: where the agents, skills and connections are, and how much the AI asks. */
export function AiWorkspaceSettings() {
  const { config } = useAiSetup();
  const { close } = useSettings();
  const host = destinationOf(config.baseUrl);
  const preset = presetOf(config);
  const share = shareModeNow(config);
  const typing = useTyping();
  const hasSearchKey = useSyncExternalStore(subscribeAiConfig, () => hasAiKey("search"), () => false);
  useEffect(() => { void loadAiKey("search"); }, []);
  const needsKey = config.searcher === "tavily" || config.searcher === "exa";
  const elsewhere = useSyncExternalStore(subscribeAiConfig, searchElsewhere, () => null);
  const searchMoved = useSyncExternalStore(subscribeAiConfig, searchKeyMoved, () => false);
  const door = (title: string, hint: string, target: AiTarget) => <SetRow title={title} hint={hint}>
    <button type="button" className="secondary" aria-label={t("settings.openNamed", "Open {name}", { name: title })} onClick={() => { close(); openAi(target); }}>{t("common.open", "Open")}</button>
  </SetRow>;
  return <>
  <SetCard title={t("ai.card.workspace", "AI in this vault")}>
    {door(t("assistants.title", "Agents"), t("ai.doors.agents", "Who answers in the chat: instructions, memory and model, and agents outside the app."), { page: "agents" })}
    {door(t("ai.skills", "Skills"), t("ai.doors.skills", "Instructions you keep and run on a note or on selected text."), { page: "skills" })}
    {door(t("ai.connections", "Connections"), t("ai.doors.connections", "What the chat can reach, and whether it works."), { page: "connections" })}
  </SetCard>
  <SetCard title={t("ai.card.asks", "When it asks")}>
    <SetRow title={t("ai.preset", "How much it asks")} hint={PRESETS.find((item) => item.value === preset)?.hint ?? t("ai.preset.own", "Your own choice below.")}>
      <Segments label={t("ai.preset", "How much it asks")} value={preset ?? "" as AiPreset} options={PRESETS} onChange={(value) => writeAiConfig(presetPatch(value, config))} />
    </SetRow>
    <SetRow title={t("ai.sends", "Sending notes to the model")} hint={t("ai.sends.hint", "{host}. A new address starts again with Ask first.", { host: host || t("ai.sends.none", "No address yet") })}>
      <Segments label={t("ai.sends", "Sending notes to the model")} value={share} onChange={(shareMode) => writeAiConfig({ shareMode, shareAddress: addressOf(config.baseUrl) })} options={[
        { value: "each", label: t("ai.sends.each", "Every time") }, { value: "chat", label: t("ai.sends.chat", "Once a chat") }, { value: "never", label: t("ai.never", "Never ask") }]} />
    </SetRow>
    <SetRow title={t("ai.writes", "Changing notes")} hint={t("ai.writes.hint", "Undo works in every mode.")}>
      <Segments label={t("ai.writes", "Changing notes")} value={config.writeMode} onChange={(writeMode) => writeAiConfig({ writeMode })} options={[
        { value: "read", label: t("ai.mode.read", "Read only") }, { value: "confirm", label: t("ai.mode.confirm", "Ask first") }, { value: "auto", label: t("ai.mode.auto", "Write at once") }]} />
    </SetRow>
    <SetRow title={t("ai.searches", "Searching the web")} hint={t("ai.searches.hint", "The search service sees the question it searches for.")}>
      <Segments label={t("ai.searches", "Searching the web")} value={config.searchMode} onChange={(searchMode) => writeAiConfig({ searchMode })} options={[
        { value: "off", label: t("common.off", "Off") }, { value: "ask", label: t("ai.mode.confirm", "Ask first") }, { value: "never", label: t("ai.never", "Never ask") }]} />
    </SetRow>
    <SearchAsk />
    {elsewhere !== null && config.searchMode !== "off" && <p className="ai-settings-note" data-tone="trouble" role="note">{searchElsewhereText(elsewhere)}</p>}
    {config.searchMode !== "off" && <SetRow title={t("ai.searcher", "Search service")} hint={config.searcher === "anthropic"
      ? config.provider === "anthropic" ? t("ai.searcher.anthropicHint", "Anthropic bills searches separately.") : t("ai.searcher.anthropicNo", "Works only when the provider in Settings → AI is Anthropic.")
      : needsKey ? searchMoved ? t("ai.searcher.moved", "The saved key is for the service you had before, and is not sent to {name}. Type the key for {name}.", { name: SEARCHERS[config.searcher].name })
        : hasSearchKey ? t("ai.searcher.saved", "The key is saved. It is never shown again.") : t("ai.searcher.keyHint", "Needs your key from {name}.", { name: SEARCHERS[config.searcher].name })
      : config.searcher === "searxng" ? t("ai.searcher.searxngHint", "Its address. It must allow JSON answers.") : t("ai.searcher.basicHint", "Good for short facts. For real research choose a service with a key.")}>
      <div className="ai-searcher"><select aria-label={t("ai.searcher", "Search service")} value={config.searcher} onChange={(event) => writeAiConfig({ searcher: event.currentTarget.value as AiSearcher })}>
        {SEARCHER_LABELS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select>
        {config.searcher === "searxng" && <input className="ai-settings-input" aria-label={t("ai.searcher.address", "SearXNG address")} value={config.searchUrl} spellCheck={false} onFocus={typing.on} onBlur={typing.off}
          placeholder="https://search.example.org" onChange={(event) => writeAiConfig({ searchUrl: event.currentTarget.value })} />}
        {needsKey && <KeyField name="search" label={t("ai.searcher.key", "Search service key")} saved={hasSearchKey} moved={searchMoved} />}</div>
    </SetRow>}
    <SetRow title={t("ai.attach", "Send the open note")} hint={t("ai.attach.hint", "Attach the note you are reading to each message. You can remove it per message.")}>
      <Switch label={t("ai.attach", "Send the open note")} on={config.attachOpenNote} onChange={(attachOpenNote) => writeAiConfig({ attachOpenNote })} />
    </SetRow>
    <SetRow title={t("ai.typing", "Show it writing in the note")} hint={t("ai.typing.hint", "A cursor marked AI moves and types. Off shows the finished text at once.")}>
      <Switch label={t("ai.typing", "Show it writing in the note")} on={config.showTyping} onChange={(showTyping) => writeAiConfig({ showTyping })} />
    </SetRow>
  </SetCard>
  </>;
}

/** Settings → AI: who answers, as three choices. Each opens only its own settings. */
export function AiSettings() {
  const { config, ready } = useAiSetup();
  const [way, setWay] = useState<"key" | "mcp" | null>(null);
  const { close } = useSettings();
  const host = vaultHost();
  const own = config.provider === "mcp";
  const title = t("ai.way.key", "Your own key"), mcp = t("ai.way.agent", "Your own agent");
  const back = t("ai.way.back", "Back to AI");
  if (way === "key") return <div className="ai-settings"><WayPage title={title} back={back} parts="key" onBack={() => setWay(null)}><KeySettings /></WayPage></div>;
  if (way === "mcp") return <div className="ai-settings"><WayPage title={mcp} back={back} parts="mcp" onBack={() => setWay(null)}>
    <SetCard>
      <SetRow title={t("ai.mcpOnly", "Use only my own AI app")} hint={t("ai.mcpOnlyHint", "Frostflake’s own chat stays off. Its address and key are kept.")}>
        <Switch label={t("ai.mcpOnly", "Use only my own AI app")} on={own} onChange={(on) => writeAiConfig(providerPatch(on ? "mcp" : config.lastProvider, config))} />
      </SetRow>
    </SetCard>
    {host?.aiFiles && <Suspense fallback={null}><SetCard title={t("agents.add", "Connect your agent")}><ConnectForm host={host} onWrite={close} /></SetCard></Suspense>}
  </WayPage></div>;
  return (
    <div className="ai-settings">
      <ConnectionAsk agent={null} />
      <LocalNote agent={null} />
      <Ways label={t("ai.ways", "Who answers")} onChoose={(id) => setWay(id as "key" | "mcp")} ways={[
        { id: "frostflake", icon: "spark", title: t("ai.way.frostflake", "Frostflake AI"), hint: t("ai.way.frostflakeHint", "No key and nothing to set up."), disabled: true, tag: planned },
        { id: "key", icon: "key", title, parts: "key", on: ready, tag: ready ? inUse : undefined,
          hint: ready ? t("ai.way.keyNow", "{model} at {host}", { model: config.model, host: destinationOf(config.baseUrl) }) : t("ai.way.keyHint", "Chat here with a provider you pay, or with a server of your own such as Ollama.") },
        { id: "mcp", icon: "link", title: mcp, parts: "mcp", on: own, tag: own ? inUse : undefined, hint: t("ai.way.mcpHint", "Connect Claude Code, Codex, Hermes or another one. It works with this vault, and you can write to it in the chat.") },
      ]} />
      {host?.aiFiles && <section className="ai-set-agents" data-setting={t("connected.list", "Connected agents")}><h3>{t("connected.list", "Connected agents")}</h3>
        <Suspense fallback={null}><ConnectedAgents host={host} onConnect={() => setWay("mcp")} onWrite={close} /></Suspense></section>}
      <p className="ai-settings-note">{t("ai.settings.privacy2",
        "Before notes go to a provider, the chat shows which ones. How much it asks is in Settings → Workspace.")}</p>
    </div>
  );
}

/** The provider, address, key and model the chat uses on this device. */
function KeySettings() {
  const { config, hasKey, ready } = useAiSetup();
  const remembered = useSyncExternalStore(subscribeAiConfig, () => aiKeyRemembered(), () => false);
  const canRemember = useSyncExternalStore(subscribeAiConfig, () => aiKeyStorage() === "encrypted", () => false);
  const shared = useSyncExternalStore(subscribeAiConfig, aiShared, () => true);
  const moved = useSyncExternalStore(subscribeAiConfig, aiKeyMoved, () => false);
  const own = config.provider === "mcp";
  const tooLong = useTooLong();
  const others = useOwnDevices();
  const [models, setModels] = useState<string[] | null>(null);
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [kept, setKept] = useState("");
  /** What was there when the user started to type: only a change is written for the other devices. */
  const before = useRef("");
  const written = () => { const { provider, baseUrl, model } = readAiConfig(); return JSON.stringify([provider, baseUrl, model]); };
  async function tell(onlyNew = false) {
    try {
      const said = await publishConnection(null, onlyNew);
      setKept(said === "secret" ? t("connection.secret", "This address holds a password or a key, so it stays on this device only.") : "");
    } catch (error) { setKept(t("connection.notSynced", "Saved here. Your other devices were not told: {reason}", { reason: (error as Error)?.message ?? String((error as { kind?: string })?.kind ?? error) })); }
  }
  const typing = useTyping();
  const field = { onFocus: () => { typing.on(); holdAiKey(); before.current = written(); }, onBlur: () => { typing.off(); if (before.current !== written()) void tell(); } };

  function setProvider(provider: AiProviderKind) {
    holdAiKey();
    writeAiConfig(providerPatch(provider, readAiConfig()));
    setModels(null); setCheck(null);
  }

  async function testConnection() {
    setBusy(true); setCheck(null);
    try {
      const found = await listModels(readAiConfig(), readAiKey());
      setModels(found);
      setCheck({ ok: true, text: found.length
        ? t("ai.check.models", "Connected. {count} models available.", { count: String(found.length) })
        : t("ai.check.ok", "Connected.") });
      void tell(true);
    } catch (error) {
      setCheck({ ok: false, text: (error as Error)?.message ?? String(error) });
    } finally {
      setBusy(false);
    }
  }

  return <>
      <SetCard>
      <SetRow title={t("ai.provider", "Provider")} hint={own ? t("ai.provider.off", "The chat is off, because you use only your own AI app. Choose a provider to turn it on.") : config.provider === "anthropic"
        ? t("ai.provider.anthropicHint", "The Anthropic API with your key.")
        : t("ai.provider.openaiHint", "Any OpenAI-compatible server: Ollama, LM Studio, llama.cpp, vLLM, OpenRouter, or one on your NAS.")}>
        <Segments label={t("ai.provider", "Provider")} value={config.provider} onChange={setProvider} options={[
          { value: "openai", label: t("ai.provider.openai", "OpenAI-compatible") },
          { value: "anthropic", label: t("ai.provider.anthropic", "Anthropic") },
        ]} />
      </SetRow>
      {!own && <>
      <SetRow title={t("ai.address", "Address")} hint={config.provider === "openai"
        ? t("ai.address.openaiHint", "Up to /v1. The server must allow requests from this app (for Ollama: OLLAMA_ORIGINS).")
        : undefined}>
        <input className="ai-settings-input" aria-label={t("ai.address", "Address")} value={config.baseUrl} spellCheck={false} {...field}
          placeholder={PROVIDER_URLS[config.provider as "openai" | "anthropic"]} onChange={(event) => writeAiConfig({ baseUrl: event.currentTarget.value })} />
      </SetRow>
      <SetRow title={t("ai.key", "API key")} hint={hasKey
        ? remembered ? t("ai.key.saved", "Saved on this device, encrypted. It is never shown again.")
          : t("ai.key.session", "Kept until this tab closes. It is never shown again.")
        : moved ? t("assistants.keyMoved", "The address changed. The saved key is not sent there: type the key for the new address.")
        : <>{config.provider === "openai" ? t("ai.key.optional", "Optional; local servers need none.") : t("ai.key.required", "Required.")}
          {" "}{canRemember ? "" : t("ai.key.memoryOnly", "This browser keeps it only until the tab closes.")}</>}>
        <KeyField name="provider" label={t("ai.key", "API key")} saved={hasKey} moved={moved} onSaved={() => setCheck(null)} />
      </SetRow>
      <SetRow title={t("ai.model", "Model")} hint={t("ai.model.hint", "As the provider names it. Check the connection to pick from its list.")}>
        <div className="ai-model">
          <input className="ai-settings-input" aria-label={t("ai.model", "Model")} value={config.model} spellCheck={false} {...field}
            list="ai-model-list" onChange={(event) => writeAiConfig({ model: event.currentTarget.value })} />
          {models && <datalist id="ai-model-list">{models.map((model) => <option key={model} value={model} />)}</datalist>}
        </div>
      </SetRow>
      <SetRow title={t("ai.check", "Test it")} hint={check?.text}>
        <button type="button" className="secondary" disabled={busy || !config.baseUrl} onClick={() => void testConnection()}>
          {busy ? t("ai.check.busy", "Checking…") : t("ai.check.run", "Check connection")}
        </button>
      </SetRow>
      {chatVault() && <SetRow title={t("ai.shared", "Same provider and key in all vaults")} hint={shared
        ? t("ai.shared.onHint", "Every vault on this device uses this setup. Chats are always kept apart for each vault.")
        : t("ai.shared.offHint", "This vault has its own setup. Turning this on forgets its address and key and uses the shared one.")}>
        <Switch label={t("ai.shared", "Same provider and key in all vaults")} on={shared} onChange={(on) => { setModels(null); setCheck(null); void shareAi(on); }} />
      </SetRow>}
      </>}
      </SetCard>
      {!own && <p className="ai-settings-state" role="status">{kept || (ready
        ? t("ai.state.ready", "Ready: the AI workspace and the dock can chat.")
        : t("ai.state.missing", "Add an address and a model{key} to start chatting.", { key: config.provider === "anthropic" && !hasKey ? t("ai.state.andKey", " and a key") : "" }))}</p>}
      <LocalNote agent={null} />
      {tooLong > 0 && <p className="ai-settings-note">{t("ai.chatsTooLong", "Chats that stay only here, because they are too long to go to your other devices: {count}.", { count: String(tooLong) })}</p>}
      {others && isLocalServer(config.baseUrl) && localElsewhere(null) === null && <p className="ai-settings-note" role="note">{t("ai.localHere",
        "This address means “this device”, so the model answers only here. On {others} it does not work; for them, enter this device's address in your network instead of localhost.", { others })}</p>}
      <p className="ai-settings-note">{others
        ? t("ai.key.syncsOwn", "Your devices ({others}) get this setup and its key, encrypted on the way and on each device. Removing the key here removes it there. What the AI may do is said on each device.", { others })
        : t("ai.key.syncs2", "The key stays on this device and never goes into the vault. Devices you mark as yours in Settings → Sync get the setup and its key.")}</p>
  </>;
}
