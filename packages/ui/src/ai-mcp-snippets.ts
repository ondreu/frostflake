// What the user pastes into their own AI client so that it opens this vault
// through pkm-mcp. Read-only unless changes are allowed.
export type McpClient = "claude" | "codex" | "json";

/** One shell word, whatever the folder is called. */
const word = (text: string) => /^[\w@%+=:,./~-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`;

/**
 * Writing needs a private folder outside the vault for the records behind
 * Undo; without it pkm-mcp offers only a few of its write tools.
 */
export function mcpSnippets({ folder, write, state = "/path/to/private/folder" }: { folder: string; write: boolean; state?: string }): Record<McpClient, string> {
  const args = [folder, ...write ? ["--allow-write"] : []];
  const env = write ? { PKM_BATCH_STATE: state } : undefined;
  return {
    claude: `claude mcp add frostflake${env ? ` --env ${word(`PKM_BATCH_STATE=${state}`)}` : ""} -- pkm-mcp ${args.map(word).join(" ")}`,
    codex: `[mcp_servers.frostflake]\ncommand = "pkm-mcp"\nargs = ${JSON.stringify(args)}${env ? `\nenv = { PKM_BATCH_STATE = ${JSON.stringify(state)} }` : ""}`,
    json: JSON.stringify({ mcpServers: { frostflake: { command: "pkm-mcp", args, ...env ? { env } : {} } } }, null, 2),
  };
}
