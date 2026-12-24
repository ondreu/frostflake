// What the model reads once, when it loads a group of tools: the facts that
// are too long for a tool's description. MCP clients get the same texts from
// the server's help tool.
import type { GroupName } from "./ai-tool-specs.ts";
import { FORMULA_HELP } from "./formula-functions.ts";

const HELP: Partial<Record<GroupName, string>> = {
  tables: FORMULA_HELP,
};

export const helpFor = (groups: readonly GroupName[]): string[] => [...new Set(groups.flatMap((group) => HELP[group] ?? []))];
