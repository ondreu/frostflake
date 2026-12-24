// Which of the workspace's tabs are open notes on the phone. The dock has the
// home pages and AI, and a table on the whole screen lies over its note.
import type { Tab, Workspace } from "./workspace-navigation";

const HOME_PAGE = /^(quick|hearth|ai)(:|$)/;
const isBlank = (tab: Tab) => !tab.path && !tab.files && HOME_PAGE.test(tab.id);

export const openTabs = ({ tabs }: Workspace): Tab[] => tabs.filter((tab) => !isBlank(tab) && !tab.workbook);

/** One empty tab is enough: it is taken again, and others left behind go. */
export function blankTab(workspace: Workspace, home: Tab): Workspace {
  const blank = workspace.tabs.find((tab) => isBlank(tab) && !tab.id.startsWith("ai")) ?? home;
  return { tabs: [...workspace.tabs.filter((tab) => !isBlank(tab)), blank], active: blank.id };
}

/** Without `id`; the open note after it, or before it, is next. Null when no other is open. */
export function nextOpen(workspace: Workspace, id: string): Tab | null {
  const open = openTabs(workspace);
  const at = open.findIndex((tab) => tab.id === id);
  const rest = open.filter((tab) => tab.id !== id);
  return rest[Math.min(Math.max(at, 0), rest.length - 1)] ?? null;
}
