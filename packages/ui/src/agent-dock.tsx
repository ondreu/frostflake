import { useState } from "react";
import { Icon } from "./icons";
import { t } from "./i18n";

export const aiLabel = t("ai.title", "AI");
export const disconnected = t("ai.notConnected", "Not connected");
/** The workspace bar of the design kit; none of it exists until an agent can connect (docs/ui-spec.md, "Agent"). */
const plannedTools: { icon: "list" | "file" | "link" | "gear"; label: string }[] = [
  { icon: "list", label: t("ai.tools", "Tools") },
  { icon: "file", label: t("ai.skills", "Skills") },
  { icon: "link", label: t("ai.connections", "Connections") },
  { icon: "gear", label: t("ai.settings", "AI settings") },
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
  const mark = new URL("../../../assets/brand/frostflake.svg", import.meta.url).href;
  const starters = [
    t("ai.starter.summarize", "Summarize the open note"),
    t("ai.starter.related", "Find related notes"),
    t("ai.starter.plan", "Plan my day"),
    t("ai.starter.capture", "Capture a thought"),
  ];
  return (
    <section className={`ai-workspace${phone ? " phone" : ""}${history ? " history-open" : ""}`} aria-label={aiLabel}>
      {history && <aside aria-label={historyTitle} className="ai-history">
        <header className="ai-history-head">
          {phone && <button type="button" className="icobtn" aria-label={t("ai.backToChat", "Back to chat")}
            title={t("ai.backToChat", "Back to chat")} onClick={() => setHistory(false)}><Icon name="chevron" className="ai-back" /></button>}
          <h2>{historyTitle}</h2>
          <button type="button" className="icobtn" aria-label={t("ai.newChat", "New chat")} disabled><Icon name="plus" /></button>
        </header>
        <label className="ai-history-search"><Icon name="search" />
          <input aria-label={t("ai.searchChats", "Search conversations")} placeholder={t("ai.searchChats", "Search conversations")} disabled />
        </label>
        <p className="ai-history-empty">{t("ai.history.empty", "No conversations yet")}</p>
        <div className="ai-history-foot">
          <small className="ai-history-label">{t("ai.workspaceTools", "Workspace")}</small>
          {plannedTools.map(({ icon, label }) => <button key={label} type="button" disabled>
            <Icon name={icon} /><span>{label}</span><small className="ai-planned-tag">{t("ai.planned", "Planned")}</small>
          </button>)}
        </div>
      </aside>}
      <div className="ai-thread">
        <header className="ai-thread-head">
          <button type="button" className="icobtn" aria-label={historyTitle} title={historyTitle}
            aria-expanded={history} onClick={() => setHistory(!history)}><Icon name="panel" /></button>
          <div className="ai-thread-title"><b>{aiLabel}</b><small role="status">{disconnected}</small></div>
          <span className="ai-status"><i aria-hidden="true" />{t("ai.offline", "Local only")}</span>
        </header>
        <div className="ai-home">
          <img className="ai-mark" src={mark} alt="" />
          <h2>{t("ai.greeting", "What are we thinking about?")}</h2>
          <p>{t("ai.greetingHint", "Chatting with an agent connected over MCP is planned. Until then nothing here reads or sends your notes.")}</p>
          <div className="ai-starters">
            {starters.map((label) => <button key={label} type="button" disabled>
              <Icon name="chat" /><span>{label}</span><Icon name="chevron" />
            </button>)}
          </div>
        </div>
        <div className="ai-composer">
          <textarea disabled aria-label={t("ai.message", "Message")} placeholder={t("ai.notConnectedHint", "AI is not connected in this build.")} rows={2} />
          <div className="ai-composer-foot">
            <small>{t("ai.context", "Uses the open note and its links")}</small>
            <button type="button" className="icobtn" disabled aria-label={t("ai.send", "Send message")}><Icon name="arrowUp" /></button>
          </div>
        </div>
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
