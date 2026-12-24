// Settings → AI → "Your AI client (MCP)": the user's own AI app works with the
// vault over MCP, with its own model, account and window. The desktop app has
// the server inside; elsewhere the program pkm-mcp serves the folder.
import { useEffect, useState, useSyncExternalStore } from "react";
import { mcpBrief, mcpSnippets, type McpClient } from "./ai-mcp-snippets";
import { vaultFolder, vaultProgram } from "./ai-view";
import { subscribeAiConfig } from "./ai-config";
import { t } from "./i18n";

const CLIENTS: { value: McpClient; label: string }[] = [
  { value: "claude", label: "Claude Code" }, { value: "codex", label: "Codex" }, { value: "json", label: t("ai.mcp.other", "Other (JSON)") },
];

export function McpSetup() {
  const folder = useSyncExternalStore(subscribeAiConfig, vaultFolder, () => null);
  const [app, setApp] = useState<string | null>(null);
  const [client, setClient] = useState<McpClient>("claude");
  const [write, setWrite] = useState(false);
  const [copied, setCopied] = useState("");
  useEffect(() => {
    let active = true;
    void vaultProgram().then((path) => { if (active) setApp(path); });
    return () => { active = false; };
  }, [folder]);
  const setup = { folder: folder ?? "/path/to/vault", write, app: folder ? app : null };
  const short = mcpSnippets(setup)[client];
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => setCopied(t("ai.mcp.copied", "Copied.")), () => setCopied(t("ai.mcp.copyFailed", "Could not copy. Select the text and copy it.")));
  return <div className="ai-mcp">
    <p>{folder ? t("ai.mcp.here", "Paste the instructions into your AI client. It connects itself to this vault: no key, nothing to install.")
      : t("ai.mcp.web", "This vault is kept by the browser, where another program cannot open it. Use the desktop app, or run this on a computer that has the same vault as a folder, for example one it syncs to.")}</p>
    <div className="ai-mcp-row"><span id="ai-mcp-client">{t("ai.mcp.client", "Client")}</span>
      <div className="seg" role="group" aria-labelledby="ai-mcp-client">{CLIENTS.map((item) => <button key={item.value} type="button" aria-pressed={client === item.value}
        onClick={() => { setClient(item.value); setCopied(""); }}>{item.label}</button>)}</div></div>
    <label className="ai-check"><input type="checkbox" checked={write} onChange={(event) => { setWrite(event.currentTarget.checked); setCopied(""); }} />
      <span>{t("ai.mcp.write", "Let it change the vault. Your client then asks, or not, by its own rules; Frostflake does not ask.")}</span></label>
    <div className="ai-page-actions"><button type="button" className="primary" onClick={() => void copy(mcpBrief(client, setup))}>{t("ai.mcp.copyBrief", "Copy instructions for the agent")}</button>
      <button type="button" className="secondary" onClick={() => void copy(short)}>{client === "claude" ? t("ai.mcp.copyCommand", "Copy the command only") : t("ai.mcp.copySetup", "Copy the setup only")}</button>
      <span role="status">{copied}</span></div>
    <pre tabIndex={0} aria-label={t("ai.mcp.setup", "Setup for your client")}>{mcpBrief(client, setup)}</pre>
    {!setup.app && <p>{t("ai.mcp.program", "pkm-mcp is a separate program, built from Frostflake's source. For a client on another device, see docs/mcp-http.md.")}</p>}
  </div>;
}
