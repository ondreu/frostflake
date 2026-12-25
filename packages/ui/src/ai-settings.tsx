import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  addressOf, aiKeyRemembered, aiKeyStorage, aiReady, destinationOf, hasAiKey, loadAiKey, presetOf, presetPatch, PROVIDER_URLS, readAiConfig, readAiKey,
  aiShared, providerPatch, shareAi, shareModeNow, subscribeAiConfig, writeAiConfig, writeAiKey, type AiConfig, type AiKeyName, type AiPreset, type AiProviderKind, type AiSearcher,
} from "./ai-config";
import { chatVault } from "./ai-chat-store";
import { McpSetup } from "./ai-mcp";
import { openAi } from "./ai-open";
import { SEARCHERS } from "./ai-research";
import { listModels } from "./ai-providers";
import { t } from "./i18n";
import { SetCard, useSettings } from "./settings";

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
function KeyField({ name, label, saved, onSaved }: { name: AiKeyName; label: string; saved: boolean; onSaved?: () => void }) {
  const [key, setKey] = useState("");
  const [remember, setRemember] = useState(true);
  const canRemember = useSyncExternalStore(subscribeAiConfig, () => aiKeyStorage(name) === "encrypted", () => false);
  if (saved) return <button type="button" className="secondary" onClick={() => { void writeAiKey("", true, name); onSaved?.(); }}>{t("ai.key.remove", "Remove key")}</button>;
  return <form className="ai-key-form" onSubmit={(event) => { event.preventDefault(); if (key.trim()) { void writeAiKey(key.trim(), canRemember && remember, name); setKey(""); } }}>
    <input type="password" autoComplete="off" spellCheck={false} aria-label={label} value={key}
      onChange={(event) => setKey(event.currentTarget.value)} />
    {canRemember && <label className="ai-key-remember"><input type="checkbox" checked={remember}
      onChange={(event) => setRemember(event.currentTarget.checked)} />{t("ai.key.remember", "Remember on this device (encrypted)")}</label>}
    <button type="submit" className="secondary" disabled={!key.trim()}>{t("ai.key.save", "Save key")}</button>
  </form>;
}

const SEARCHER_LABELS: { value: AiSearcher; label: string }[] = [
  { value: "basic", label: t("ai.searcher.basic", "DuckDuckGo and Wikipedia (no key, short facts)") },
  { value: "tavily", label: "Tavily" }, { value: "exa", label: "Exa" },
  { value: "searxng", label: t("ai.searcher.searxng", "SearXNG (your own server)") },
  { value: "anthropic", label: t("ai.searcher.anthropic", "Anthropic (with the same key)") },
];

/** How much the AI asks, step by step or all at once. */
function WhenItAsks({ config, host }: { config: AiConfig; host: string }) {
  const preset = presetOf(config);
  const share = shareModeNow(config);
  const hasSearchKey = useSyncExternalStore(subscribeAiConfig, () => hasAiKey("search"), () => false);
  useEffect(() => { void loadAiKey("search"); }, []);
  const needsKey = config.searcher === "tavily" || config.searcher === "exa";
  return <SetCard title={t("ai.card.asks", "When it asks")}>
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
    {config.searchMode !== "off" && <SetRow title={t("ai.searcher", "Search service")} hint={config.searcher === "anthropic"
      ? config.provider === "anthropic" ? t("ai.searcher.anthropicHint", "Anthropic bills searches separately.") : t("ai.searcher.anthropicNo", "Works only when the provider above is Anthropic.")
      : needsKey ? hasSearchKey ? t("ai.searcher.saved", "The key is saved. It is never shown again.") : t("ai.searcher.keyHint", "Needs your key from {name}.", { name: SEARCHERS[config.searcher].name })
      : config.searcher === "searxng" ? t("ai.searcher.searxngHint", "Its address. It must allow JSON answers.") : t("ai.searcher.basicHint", "Good for short facts. For real research choose a service with a key.")}>
      <div className="ai-searcher"><select aria-label={t("ai.searcher", "Search service")} value={config.searcher} onChange={(event) => writeAiConfig({ searcher: event.currentTarget.value as AiSearcher })}>
        {SEARCHER_LABELS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select>
        {config.searcher === "searxng" && <input className="ai-settings-input" aria-label={t("ai.searcher.address", "SearXNG address")} value={config.searchUrl} spellCheck={false}
          placeholder="https://search.example.org" onChange={(event) => writeAiConfig({ searchUrl: event.currentTarget.value })} />}
        {needsKey && <KeyField name="search" label={t("ai.searcher.key", "Search service key")} saved={hasSearchKey} />}</div>
    </SetRow>}
    <SetRow title={t("ai.typing", "Show it writing in the note")} hint={t("ai.typing.hint", "A cursor marked AI moves and types. Off shows the finished text at once.")}>
      <Switch label={t("ai.typing", "Show it writing in the note")} on={config.showTyping} onChange={(showTyping) => writeAiConfig({ showTyping })} />
    </SetRow>
  </SetCard>;
}

/** Settings → AI: which model this device talks to, and what it may change. */
export function AiSettings() {
  const { config, hasKey, ready } = useAiSetup();
  const { close } = useSettings();
  const remembered = useSyncExternalStore(subscribeAiConfig, () => aiKeyRemembered(), () => false);
  const canRemember = useSyncExternalStore(subscribeAiConfig, () => aiKeyStorage() === "encrypted", () => false);
  const shared = useSyncExternalStore(subscribeAiConfig, aiShared, () => true);
  const own = config.provider === "mcp";
  const [models, setModels] = useState<string[] | null>(null);
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  function setProvider(provider: AiProviderKind) {
    writeAiConfig(providerPatch(provider, config));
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
    } catch (error) {
      setCheck({ ok: false, text: (error as Error)?.message ?? String(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ai-settings">
      <p className="ai-settings-note">{t("ai.settings.privacy",
        "The AI runs on the provider you choose. Before notes go to it, the chat lists which ones and how much, unless you choose below that it need not ask. Everything on this page is kept on this device only and is never synced.")}</p>
      <SetCard title={t("ai.card.connection", "Connection")}>
      {chatVault() && <SetRow title={t("ai.shared", "Same provider and key in all vaults")} hint={shared
        ? t("ai.shared.onHint", "Every vault on this device uses this setup. Chats are always kept apart for each vault.")
        : t("ai.shared.offHint", "This vault has its own setup. Turning this on forgets its address and key and uses the shared one.")}>
        <Switch label={t("ai.shared", "Same provider and key in all vaults")} on={shared} onChange={(on) => { setModels(null); setCheck(null); void shareAi(on); }} />
      </SetRow>}
      <SetRow title={t("ai.provider", "Provider")} hint={own ? t("ai.provider.mcpHint", "Your own AI app, such as Claude Code, works with this vault through MCP.") : config.provider === "anthropic"
        ? t("ai.provider.anthropicHint", "The Anthropic API with your key.")
        : t("ai.provider.openaiHint", "Any OpenAI-compatible server: Ollama, LM Studio, llama.cpp, vLLM, OpenRouter, or one on your NAS.")}>
        <Segments label={t("ai.provider", "Provider")} value={config.provider} onChange={setProvider} options={[
          { value: "openai", label: t("ai.provider.openai", "OpenAI-compatible") },
          { value: "anthropic", label: t("ai.provider.anthropic", "Anthropic") },
          { value: "mcp", label: t("ai.provider.mcp", "Your AI client (MCP)") },
        ]} />
      </SetRow>
      {own ? <McpSetup /> : <>
      <SetRow title={t("ai.address", "Address")} hint={config.provider === "openai"
        ? t("ai.address.openaiHint", "Up to /v1. The server must allow requests from this app (for Ollama: OLLAMA_ORIGINS).")
        : undefined}>
        <input className="ai-settings-input" aria-label={t("ai.address", "Address")} value={config.baseUrl} spellCheck={false}
          placeholder={PROVIDER_URLS[config.provider]} onChange={(event) => writeAiConfig({ baseUrl: event.currentTarget.value })} />
      </SetRow>
      <SetRow title={t("ai.key", "API key")} hint={hasKey
        ? remembered ? t("ai.key.saved", "Saved on this device, encrypted. It is never shown again.")
          : t("ai.key.session", "Kept until this tab closes. It is never shown again.")
        : <>{config.provider === "openai" ? t("ai.key.optional", "Optional; local servers need none.") : t("ai.key.required", "Required.")}
          {" "}{canRemember ? "" : t("ai.key.memoryOnly", "This browser keeps it only until the tab closes.")}</>}>
        <KeyField name="provider" label={t("ai.key", "API key")} saved={hasKey} onSaved={() => setCheck(null)} />
      </SetRow>
      <SetRow title={t("ai.model", "Model")} hint={t("ai.model.hint", "As the provider names it. Check the connection to pick from its list.")}>
        <div className="ai-model">
          <input className="ai-settings-input" aria-label={t("ai.model", "Model")} value={config.model} spellCheck={false}
            list="ai-model-list" onChange={(event) => writeAiConfig({ model: event.currentTarget.value })} />
          {models && <datalist id="ai-model-list">{models.map((model) => <option key={model} value={model} />)}</datalist>}
        </div>
      </SetRow>
      <SetRow title={t("ai.check", "Test it")} hint={check?.text}>
        <button type="button" className="secondary" disabled={busy || !config.baseUrl} onClick={() => void testConnection()}>
          {busy ? t("ai.check.busy", "Checking…") : t("ai.check.run", "Check connection")}
        </button>
      </SetRow>
      </>}
      </SetCard>
      {!own && <WhenItAsks config={config} host={destinationOf(config.baseUrl)} />}
      <SetCard title={t("ai.card.more", "More")}>
      {!own && <SetRow title={t("ai.attach", "Send the open note")} hint={t("ai.attach.hint", "Attach the note you are reading to each message. You can remove it per message.")}>
        <Switch label={t("ai.attach", "Send the open note")} on={config.attachOpenNote} onChange={(attachOpenNote) => writeAiConfig({ attachOpenNote })} />
      </SetRow>}
      <SetRow title={t("ai.workspaceTools", "Workspace")} hint={t("ai.workspace.hint", "Your agents and their memory, your saved instructions, what the chat can reach, and outside agents such as Claude Code.")}>
        <div className="ai-page-actions">
          <button type="button" className="secondary" onClick={() => { close(); openAi({ page: "connections" }); }}>{t("ai.connections", "Connections")}</button>
          <button type="button" className="secondary" onClick={() => { close(); openAi({ page: "agents" }); }}>{t("assistants.title", "Agents")}</button>
          <button type="button" className="secondary" onClick={() => { close(); openAi({ page: "skills" }); }}>{t("ai.skills", "Skills")}</button>
          <button type="button" className="secondary" onClick={() => { close(); openAi({ page: "chat", addAgent: true }); }}>{t("agents.add", "Connect an outside agent")}</button>
        </div>
      </SetRow>
      </SetCard>
      <p className="ai-settings-state" role="status">{own ? t("ai.state.mcp", "Your own client answers in its own window. To chat here, choose one of the other two.") : ready
        ? t("ai.state.ready", "Ready: the AI workspace and the dock can chat.")
        : t("ai.state.missing", "Add an address and a model{key} to start chatting.", { key: config.provider === "anthropic" && !hasKey ? t("ai.state.andKey", " and a key") : "" })}</p>
    </div>
  );
}
