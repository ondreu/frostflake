import type { AgentState } from "./ai-files";
import { t } from "./i18n";

export const STATE_TEXT: Record<AgentState, string> = {
  waiting: t("agents.state.waiting", "Waiting"),
  working: t("agents.state.working", "Working"),
  needs_you: t("agents.state.needsYou", "Needs you"),
  done: t("agents.state.done", "Done"),
  failed: t("agents.state.failed", "Did not finish"),
  stopped: t("agents.state.stopped", "Stopped"),
};
