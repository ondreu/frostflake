import { useState } from "react";
import { Icon } from "./icons";
import { t } from "./i18n";

export const aiLabel = t("ai.title", "AI");
export const disconnected = t("ai.notConnected", "Not connected");
const plannedFeatures = [
  t("ai.tools", "Tools"), t("ai.skills", "Skills"), t("ai.connections", "Connections"), t("ai.context", "Context"),
];

function DisconnectedChat() {
  return <>
    <div className="ai-empty" role="status"><Icon name="chat" /><span>{disconnected}</span></div>
    <div className="ai-composer">
      <input disabled aria-label={t("ai.message", "Message")} placeholder={t("ai.message", "Message")} />
      <button type="button" className="icobtn" disabled aria-label={t("ai.send", "Send message")}><Icon name="arrowUp" /></button>
    </div>
  </>;
}

export function AgentWorkspace({ phone = false }: { phone?: boolean }) {
  const [history, setHistory] = useState(!phone);
  const historyTitle = t("ai.conversations", "Conversations");
  return (
    <section className="ai-workspace" aria-label={aiLabel}>
      {history && <aside aria-label={historyTitle} className="ai-history">
        <h2>{historyTitle}</h2><p>{t("ai.history.empty", "No conversations")}</p>
        <section className="ai-planned" aria-label={t("ai.plannedFeatures", "Planned AI features")}>
          <h3>{t("feature.planned", "Planned")}</h3>
          {plannedFeatures.map((label) => <button key={label} type="button" disabled>{label}</button>)}
        </section>
      </aside>}
      <div className="ai-thread">
        <header>
          <button type="button" className="icobtn" aria-label={historyTitle} title={historyTitle}
            aria-expanded={history} onClick={() => setHistory(!history)}><Icon name="panel" /></button>
          <h1>{aiLabel}</h1>
        </header>
        <DisconnectedChat />
      </div>
    </section>
  );
}

export function AgentDock({ open, onToggle, onExpand }: {
  open: boolean; onToggle: () => void; onExpand: () => void;
}) {
  const expand = t("ai.openWorkspace", "Open AI workspace");
  return (
    <section className="agent-dock panel" aria-label={aiLabel}>
      <div className="agent-header">
        <button type="button" className="agent-toggle" aria-expanded={open} onClick={onToggle}>
          <Icon name="chat" /><b>{aiLabel}</b><small>{disconnected}</small><Icon name="chevron" />
        </button>
        <button type="button" className="icobtn" title={expand} aria-label={expand} onClick={onExpand}><Icon name="square" /></button>
      </div>
      {open && <DisconnectedChat />}
    </section>
  );
}
