// "Use this here?": the provider, address and model another device set up,
// with the full address to read and a place for this device's own key.
import { useState, useSyncExternalStore } from "react";
import { aiKeyStorage, aiShared, isLocalServer, localElsewhereText, searchElsewhereText, subscribeAiConfig } from "./ai-config";
import { acceptConnection, acceptSearch, declineConnection, declineSearch, type Proposal, type SearchProposal } from "./ai-connection";
import { SEARCHERS } from "./ai-research";
import { useProposal, useSearchProposal } from "./ai-view";
import { t } from "./i18n";

export function ConnectionAsk({ agent, name, onAnswered }: { agent: string | null; /** The agent it is for. */ name?: string; onAnswered?: () => void }) {
  const proposal = useProposal(agent);
  // Another address is another question: nothing typed for the first one stays.
  return proposal && <Ask key={`${agent}:${proposal.connection.provider}:${proposal.connection.baseUrl}`} proposal={proposal} name={name} onAnswered={onAnswered} />;
}

function Ask({ proposal, name, onAnswered }: { proposal: Proposal; name?: string; onAnswered?: () => void }) {
  const { agent, connection, now } = proposal;
  const [key, setKey] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canRemember = useSyncExternalStore(subscribeAiConfig, () => aiKeyStorage() === "encrypted", () => false);
  const everyVault = useSyncExternalStore(subscribeAiConfig, aiShared, () => false) && agent === null;
  const needsKey = connection.own && connection.provider === "anthropic" && !proposal.withKey;
  const device = proposal.from;
  const title = t("connection.ask", "Use this here?");
  return <form className="ai-ask" aria-label={title} onSubmit={(event) => {
    event.preventDefault();
    if (busy || (needsKey && !key.trim())) return;
    setBusy(true); setError("");
    void acceptConnection(proposal, key.trim(), canRemember && remember).then(onAnswered, (failure) => setError((failure as Error).message)).finally(() => setBusy(false));
  }}>
    <h3>{title}</h3>
    <p>{!connection.own ? t("connection.askMain", "On another device, {name} now uses the provider in Settings instead of its own. Nothing is sent until you answer.", { name: name ?? "" })
      : device ? name ? t("connection.askAgentFrom", "You set up {name} on {device}. This device uses another address, and nothing goes to the new one until you say yes.", { name, device })
        : t("connection.askFrom", "You changed the AI on {device}. This device uses another address, and nothing goes to the new one until you say yes.", { device })
      : name ? t("connection.askAgent", "You set up {name} on another device. Nothing is sent to this address until you say yes.", { name })
      : t("connection.askText", "You set up the AI on another device. Nothing is sent to this address until you say yes.")}</p>
    <dl>
      <dt>{t("ai.address", "Address")}</dt><dd><code>{connection.baseUrl}</code></dd>
      {now && now !== connection.baseUrl && <><dt>{t("connection.now", "Used here now")}</dt><dd><code>{now}</code></dd></>}
      {connection.model && <><dt>{t("ai.model", "Model")}</dt><dd>{connection.model}</dd></>}
    </dl>
    {device && isLocalServer(connection.baseUrl) && <p role="note">{localElsewhereText(device)}</p>}
    {proposal.withKey && <p>{t("connection.withKey", "Its key came along, encrypted. It is used for this address only.")}</p>}
    {connection.own && !proposal.withKey && <label className="ai-field"><span>{t("connection.key", "API key for this address")}</span>
      <input type="password" autoComplete="off" spellCheck={false} value={key} required={needsKey} onChange={(event) => setKey(event.currentTarget.value)} />
      <small>{needsKey ? t("connection.keyNeeded2", "Type the key for this address. It is kept on this device, never in the vault.") : t("connection.keyMaybe2", "It is kept on this device, never in the vault. Leave it empty if the server needs none.")}</small></label>}
    {connection.own && !proposal.withKey && canRemember && <label className="ai-key-remember"><input type="checkbox" checked={remember}
      onChange={(event) => setRemember(event.currentTarget.checked)} />{t("ai.key.remember", "Remember on this device (encrypted)")}</label>}
    {everyVault && <p>{t("connection.everyVault", "All vaults on this device that share one setup will use it.")}</p>}
    {error && <p className="ai-error" role="alert">{error}</p>}
    <div className="ai-page-actions">
      <button type="submit" className="primary" disabled={busy || (needsKey && !key.trim())}>{t("connection.yes", "Use it here")}</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => { declineConnection(proposal); onAnswered?.(); }}>{t("connection.no", "Not on this device")}</button>
    </div>
  </form>;
}

/** The same question for the web search. */
export function SearchAsk() {
  const proposal = useSearchProposal();
  return proposal && <AskSearch key={`${proposal.searcher}:${proposal.searchUrl}`} proposal={proposal} />;
}

const serviceName = (item: { searcher: SearchProposal["searcher"]; searchUrl: string }) => <>{SEARCHERS[item.searcher].name}{item.searchUrl && <> <code>{item.searchUrl}</code></>}</>;

function AskSearch({ proposal }: { proposal: SearchProposal }) {
  const { searcher, searchUrl, now, from, withKey } = proposal;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const title = t("connection.ask", "Use this here?");
  return <form className="ai-ask" aria-label={title} data-kind="search" onSubmit={(event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    void acceptSearch(proposal).catch((failure) => setError((failure as Error).message)).finally(() => setBusy(false));
  }}>
    <h3>{title}</h3>
    <p>{t("connection.askSearch", "You changed the web search on {device}. This device keeps searching with its own service until you say yes.", { device: from })}</p>
    <dl>
      <dt>{t("ai.searcher", "Search service")}</dt><dd>{serviceName(proposal)}</dd>
      <dt>{t("connection.now", "Used here now")}</dt><dd>{serviceName(now)}</dd>
    </dl>
    {isLocalServer(searchUrl) && <p role="note">{searchElsewhereText(from)}</p>}
    {withKey ? <p>{t("connection.searchKey", "Its key came along, encrypted. With a yes it replaces the search key kept here.")}</p>
      : SEARCHERS[searcher].key && <p>{t("connection.searchNoKey", "Its key did not come along. After a yes, type it in Settings → Workspace.")}</p>}
    {error && <p className="ai-error" role="alert">{error}</p>}
    <div className="ai-page-actions">
      <button type="submit" className="primary" disabled={busy}>{t("connection.yes", "Use it here")}</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => declineSearch(proposal)}>{t("connection.no", "Not on this device")}</button>
    </div>
  </form>;
}
