// What the user gives their own AI client so that it opens this vault over
// MCP: words an agent can carry out by itself, or the bare setup. It may
// change notes unless the user wants it read-only.
export type McpClient = "claude" | "codex" | "json";

/** One shell word, whatever the folder is called. */
const word = (text: string) => /^[\w@%+=:,./~-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`;

export type McpSetupOf = {
  folder: string;
  write: boolean;
  /** The Frostflake app on this computer, which has the server inside. "flatpak" when only that can start it. Without it the separate program pkm-mcp is named. */
  app?: string | null;
};

/** The program and its arguments. pkm-mcp by itself needs a folder for the records behind Undo; the app has its own. */
function start({ folder, write, app }: McpSetupOf) {
  const args = [...app === "flatpak" ? ["run", "cz.frostflake.desktop"] : [], ...app ? ["mcp"] : [], folder, ...write ? [] : ["--read-only"]];
  return { command: app || "pkm-mcp", args, env: write && !app ? { PKM_BATCH_STATE: "/path/to/private/folder" } : undefined };
}

export function mcpSnippets(setup: McpSetupOf): Record<McpClient, string> {
  const { command, args, env } = start(setup);
  return {
    // For every project of the user, not only the folder it is typed in.
    claude: `claude mcp add --scope user frostflake${env ? ` --env ${word(`PKM_BATCH_STATE=${env.PKM_BATCH_STATE}`)}` : ""} -- ${[command, ...args].map(word).join(" ")}`,
    codex: `[mcp_servers.frostflake]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}${env ? `\nenv = { PKM_BATCH_STATE = ${JSON.stringify(env.PKM_BATCH_STATE)} }` : ""}`,
    json: JSON.stringify({ mcpServers: { frostflake: { command, args, ...env ? { env } : {} } } }, null, 2),
  };
}

/** Instructions an agent can follow from start to end without asking what they are for. */
export function mcpBrief(client: McpClient, setup: McpSetupOf): string {
  const step = {
    claude: "1. Run this command once:",
    codex: "1. Add this to ~/.codex/config.toml. Keep what is there; if [mcp_servers.frostflake] exists, replace that part only:",
    json: "1. Add this server to your own MCP configuration. Keep the servers that are there:",
  }[client];
  const check = {
    claude: "2. Run `claude mcp get frostflake`. It must say Connected.",
    codex: "2. Run `codex mcp list`. It must list frostflake.",
    json: "2. Check with your client that the server frostflake starts and lists its tools.",
  }[client];
  const { command, args, env } = start(setup);
  return `Connect yourself to my notes in Frostflake over MCP. Do all of this yourself:

${step}

${mcpSnippets(setup)[client]}

${check}
3. Tell me to start a new session if your tools load only at the start. There, call the tool vault_rules first, then list_notes, and tell me in one sentence what the vault holds.

What you need to know:
- You start the server yourself, over standard input and output. There is no service, port, key or account to set up.
- ${setup.app ? "The server is part of the Frostflake app, so there is nothing to install or build, and no sudo is needed. The app does not have to be open." : "The program pkm-mcp must be on the PATH. Building it from Frostflake's source needs no sudo: cargo build --release -p pkm-mcp."}${env ? "\n- Make a private folder of my own outside the vault and put its path in place of /path/to/private/folder. The records behind Undo are kept there." : ""}
- ${setup.write ? "You may change notes. Do it only with the server's tools, so that nothing I write meanwhile is lost, and only when I ask for it." : "You can read the vault and not change it. That is my choice; if a task needs changes, ask me to allow them in Frostflake under Settings, AI."}
- If it does not start, run \`${[command, ...args].map(word).join(" ")}\` once and show me what it prints. Do not try another way around it.
`;
}
