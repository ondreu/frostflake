// What the model reads once, when it loads a group of tools: the facts that
// are too long for a tool's description. MCP clients get the same texts from
// the server's help tool.
import { BASES, DIAGRAMS, DRAWINGS, HEARTH, WRITING } from "./ai-help-texts.ts";
import type { GroupName } from "./ai-tool-specs.ts";
import { FORMULA_HELP } from "./formula-functions.ts";

const HELP: Partial<Record<GroupName, string>> = {
  writing: WRITING, tables: FORMULA_HELP, bases: BASES, diagrams: DIAGRAMS, canvas: DRAWINGS,
  home: `${HEARTH}\n- Before you write a page for a card, load the group artifacts for the rules of a page. After adding or changing a card, use try_card; only then may you say it works, and say what you could not try.`,
};

export const helpFor = (groups: readonly GroupName[]): string[] => [...new Set(groups.flatMap((group) => HELP[group] ?? []))];
