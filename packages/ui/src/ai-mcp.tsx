// Settings → AI → "Your AI client (MCP)": the user's own AI app works with the
// vault through pkm-mcp, with its own model, account and window.
import { useState, useSyncExternalStore } from "react";
import { mcpSnippets, type McpClient } from "./ai-mcp-snippets";
import { vaultFolder } from "./ai-view";
import { subscribeAiConfig } from "./ai-config";
import { t } from "./i18n";

const CLIENTS: { value: McpClient; label: string }[] = [
  { value: "claude", label: "Claude Code" }, { value: "codex", label: "Codex" }, { value: "json", label: t("ai.mcp.other", "Other (JSON)") },
];

export function McpSetup() {
  const folder = useSyncExternalStore(subscribeAiConfig, vaultFolder, () => null);
  const [client, setClient] = useState<McpClient>("claude");
  const [write, setWrite] = useState(false);
  const [copied, setCopied] = useState("");
  const text = mcpSnippets({ folder: folder ?? "/path/to/vault", write })[client];
  const copy = () => navigator.clipboard.writeText(text).then(() => setCopied(t("ai.mcp.copied", "Copied.")), () => setCopied(t("ai.mcp.copyFailed", "Could not copy. Select the text and copy it.")));
  return <div className="ai-mcp">
    <p>{folder ? t("ai.mcp.here", "Your client starts the program pkm-mcp on this computer, and that opens this vault. No key is needed here.")
      : t("ai.mcp.web", "This vault is kept by the browser, where another program cannot open it. Run this on a computer or server that has the same vault as a folder, for example one it syncs to.")}</p>
    <div className="ai-mcp-row"><span id="ai-mcp-client">{t("ai.mcp.client", "Client")}</span>
      <div className="seg" role="group" aria-labelledby="ai-mcp-client">{CLIENTS.map((item) => <button key={item.value} type="button" aria-pressed={client === item.value}
        onClick={() => { setClient(item.value); setCopied(""); }}>{item.label}</button>)}</div></div>
    <label className="ai-check"><input type="checkbox" checked={write} onChange={(event) => { setWrite(event.currentTarget.checked); setCopied(""); }} />
      <span>{t("ai.mcp.write", "Let it change the vault. Your client then asks, or not, by its own rules; Frostflake does not ask.")}</span></label>
    {write && <p>{t("ai.mcp.state", "Create a private folder outside the vault first and put its path in place of /path/to/private/folder. The records behind Undo are kept there, and pkm-mcp does not start without it.")}</p>}
    <pre tabIndex={0} aria-label={t("ai.mcp.setup", "Setup for your client")}>{text}</pre>
    <div className="ai-page-actions"><button type="button" className="secondary" onClick={() => void copy()}>{t("ai.mcp.copy", "Copy")}</button>
      <span role="status">{copied}</span></div>
    <p>{t("ai.mcp.program", "pkm-mcp is a separate program. Build it from Frostflake's source with cargo build --release -p pkm-mcp and put it on the PATH. For a client on another device, see docs/mcp-http.md.")}</p>
  </div>;
}
