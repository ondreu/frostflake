/**
 * The agent placeholder, shared by the desktop dock under the context panel
 * and the phone's Agent screen: agents connect over MCP, which is not wired
 * up in the app yet (docs/ui-spec.md, Agent).
 */
export function AgentDock() {
  return (
    <div className="agent-dock panel" role="status">
      <span className="agent-mark" aria-hidden="true">A</span>
      <span className="agent-meta"><b>Agent</b><small>Agents connect over MCP (coming)</small></span>
      <span className="agent-state">Not connected</span>
    </div>
  );
}
