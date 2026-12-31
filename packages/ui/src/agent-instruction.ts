// The one instruction that connects the user's own agent: they copy it, give
// it to the agent (or paste its command into a terminal), and `connect` does
// the rest on the computer where the agent lives
// (crates/pkm-agents/src/connect_command.rs).

import type { AgentProgram } from "./host";

export type AgentKind = "claude" | "codex" | "hermes" | "other";

export type ConnectChoice = {
  kind: AgentKind;
  /** For `other`: its name, and what starts it. */
  name?: string; command?: string;
  write: boolean;
  /** The vault's folder and the program with `connect` in it, when the agent is on this computer. */
  here: AgentProgram | null;
  /** This installation, whose agent of the same name the new one takes the place of. */
  instead?: string;
  /** What the user calls the vault, for an agent that has to find its folder. */
  vault: string;
  /** This device's public key, so that its messages start the agent. */
  device: string | null;
};

/** One shell word, whatever it holds. */
const word = (text: string) => /^[\w@%+=:,./~-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`;
export const FOLDER = "VAULT_FOLDER";

/** The command alone, for a terminal. */
export function connectCommand({ kind, name, command, write, here, device, instead }: ConnectChoice): string {
  const start = here?.command ?? ["pkm-mcp"];
  const agent = kind === "other" ? name?.trim() || "my-agent" : kind;
  const words = [...start, "connect", agent, here ? here.folder : FOLDER, ...write ? [] : ["--read-only"],
    ...device ? ["--for", device] : [], ...!here || here.keeps ? ["--keep-running"] : [],
    ...here?.keeps && instead ? ["--instead", instead] : []].map(word).join(" ");
  // What starts it is already a command: it goes in as it was typed.
  return kind === "other" && command?.trim() ? `${words} -- ${command.trim()}` : words;
}

/** What the user gives the agent. It can carry this out from start to end by itself. */
export function connectInstruction(choice: ConnectChoice): string {
  const command = connectCommand(choice);
  const end = "It needs no administrator rights. If it fails, show me what it printed and do not look for another way.";
  if (choice.here) return `Connect yourself to my notes in Frostflake. Run this command once, then do what it prints:

${command}

${end}
`;
  return `Connect yourself to my notes in Frostflake.

1. Find the folder of my vault${choice.vault ? ` "${choice.vault}"` : ""} on this computer. It has a folder .frostflake inside.
2. Run this command once, with the path of that folder in place of ${FOLDER}:

${command}

3. Do what it prints.

If this computer has no pkm-mcp but has the Frostflake app, use the app's program with the word mcp in its place, for example: pkm-desktop mcp connect ..., or Frostflake.AppImage mcp connect ... If it has neither, build it from https://github.com/ondreu/frostflake with: cargo build --release -p pkm-mcp

${end}
`;
}
