import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  aiKeyRemembered, aiKeyStorage, aiReady, hasAiKey, loadAiKey, PROVIDER_URLS, readAiConfig, readAiKey, subscribeAiConfig, writeAiConfig, writeAiKey,
  type AiConfig, type AiProviderKind, type AiWriteMode,
} from "./ai-config";
import { listModels } from "./ai-providers";
import { t } from "./i18n";
import { SetCard } from "./settings";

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

function Segments<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void;
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((option) => <button key={option.value} type="button" aria-pressed={value === option.value}
        onClick={() => onChange(option.value)}>{option.label}</button>)}
    </div>
  );
}

const MODES: { value: AiWriteMode; label: string; hint: string }[] = [
  { value: "read", label: t("ai.mode.read", "Read only"), hint: t("ai.mode.readHint", "The AI reads and searches; it cannot change anything.") },
  { value: "confirm", label: t("ai.mode.confirm", "Ask first"), hint: t("ai.mode.confirmHint", "Each change is shown and written only when you apply it.") },
];

/** Settings → AI: which model this device talks to, and what it may change. */
export function AiSettings() {
  const { config, hasKey, ready } = useAiSetup();
  const [key, setKey] = useState("");
  const [remember, setRemember] = useState(true);
  const remembered = useSyncExternalStore(subscribeAiConfig, () => aiKeyRemembered(), () => false);
  const canRemember = useSyncExternalStore(subscribeAiConfig, () => aiKeyStorage() === "encrypted", () => false);
  const [models, setModels] = useState<string[] | null>(null);
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const mode = MODES.find((item) => item.value === config.writeMode) ?? MODES[1];

  function setProvider(provider: AiProviderKind) {
    const keepUrl = config.baseUrl && config.baseUrl !== PROVIDER_URLS[config.provider];
    writeAiConfig({ provider, baseUrl: keepUrl ? config.baseUrl : PROVIDER_URLS[provider], model: "" });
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
        "The AI runs on the provider you choose. Before any note content goes to it, the chat shows which notes and how much, and sends nothing until you press Send. Changes are written only when you apply them. Everything here is kept on this device only and is never synced.")}</p>
      <SetCard title={t("ai.card.connection", "Connection")}>
      <SetRow title={t("ai.provider", "Provider")} hint={config.provider === "anthropic"
        ? t("ai.provider.anthropicHint", "The Anthropic API with your key.")
        : t("ai.provider.openaiHint", "Any OpenAI-compatible server: Ollama, LM Studio, llama.cpp, vLLM, OpenRouter, or one on your NAS.")}>
        <Segments label={t("ai.provider", "Provider")} value={config.provider} onChange={setProvider} options={[
          { value: "openai", label: t("ai.provider.openai", "OpenAI-compatible") },
          { value: "anthropic", label: t("ai.provider.anthropic", "Anthropic") },
        ]} />
      </SetRow>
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
        {hasKey
          ? <button type="button" className="secondary" onClick={() => { void writeAiKey(""); setCheck(null); }}>{t("ai.key.remove", "Remove key")}</button>
          : <form className="ai-key-form" onSubmit={(event) => { event.preventDefault(); if (key.trim()) { void writeAiKey(key.trim(), canRemember && remember); setKey(""); } }}>
            <input type="password" autoComplete="off" spellCheck={false} aria-label={t("ai.key", "API key")} value={key}
              onChange={(event) => setKey(event.currentTarget.value)} />
            {canRemember && <label className="ai-key-remember"><input type="checkbox" checked={remember}
              onChange={(event) => setRemember(event.currentTarget.checked)} />{t("ai.key.remember", "Remember on this device (encrypted)")}</label>}
            <button type="submit" className="secondary" disabled={!key.trim()}>{t("ai.key.save", "Save key")}</button>
          </form>}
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
      </SetCard>
      <SetCard title={t("ai.card.notes", "Your notes")}>
      <SetRow title={t("ai.writes", "AI changes")} hint={mode.hint}>
        <Segments label={t("ai.writes", "AI changes")} value={config.writeMode} onChange={(writeMode) => writeAiConfig({ writeMode })}
          options={MODES.map(({ value, label }) => ({ value, label }))} />
      </SetRow>
      <SetRow title={t("ai.attach", "Send the open note")} hint={t("ai.attach.hint", "Attach the note you are reading to each message. You can remove it per message.")}>
        <button type="button" role="switch" className="toggle" aria-checked={config.attachOpenNote}
          aria-label={t("ai.attach", "Send the open note")}
          onClick={() => writeAiConfig({ attachOpenNote: !config.attachOpenNote })}><i aria-hidden="true" /></button>
      </SetRow>
      </SetCard>
      <p className="ai-settings-state" role="status">{ready
        ? t("ai.state.ready", "Ready: the AI workspace and the dock can chat.")
        : t("ai.state.missing", "Add an address and a model{key} to start chatting.", { key: config.provider === "anthropic" && !hasKey ? t("ai.state.andKey", " and a key") : "" })}</p>
    </div>
  );
}
