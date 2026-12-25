// What the running reply is doing, in words.
import type { Phase } from "./ai-agent.ts";
import { t } from "./i18n.ts";

/** Tools whose own name would say little; the rest read as looking or changing. */
const TOOLS: Record<string, string> = {
  search_notes: t("ai.doing.search", "Searching your notes…"),
  read_note: t("ai.doing.read", "Reading a note…"),
  list_folder: t("ai.doing.folder", "Looking through your folders…"),
  web_search: t("ai.doing.web", "Searching the web…"),
  read_page: t("ai.doing.page", "Reading a web page…"),
  show_chart: t("ai.doing.chart", "Drawing a chart…"),
  show_artifact: t("ai.doing.artifact", "Building a page…"),
  create_artifact: t("ai.doing.artifact", "Building a page…"),
  create_note: t("ai.doing.create", "Writing a new note…"),
  replace_in_note: t("ai.doing.change", "Preparing a change…"),
  append_to_note: t("ai.doing.change", "Preparing a change…"),
  move_note: t("ai.doing.change", "Preparing a change…"),
  undo_last_change: t("ai.doing.undo", "Taking a change back…"),
  remember: t("ai.doing.remember", "Making a note for its memory…"),
  forget: t("ai.doing.remember", "Making a note for its memory…"),
  load_tools: t("ai.doing.tools", "Getting the right tools…"),
};

export function doingText(phase: Phase, name: string, provider: string): string {
  switch (phase.at) {
    case "waiting": return t("ai.doing.waiting", "Waiting for an answer from {provider}…", { provider });
    case "thinking": return t("ai.doing.thinking", "{name} is thinking…", { name });
    case "writing": return t("ai.doing.writing", "{name} is writing…", { name });
    case "asking": return t("ai.doing.asking", "Waiting for you");
    case "tool": return TOOLS[phase.name] ?? t("ai.doing.tool", "Using a tool: {tool}…", { tool: phase.name.replace(/_/g, " ") });
  }
}
