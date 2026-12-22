import type { IconName } from "./icons";

type TabLocation = { id: string; label: string; icon: IconName; path?: string; baseView?: number; workbook?: { start: number; hash: string } };
export type Tab = TabLocation & { history?: { entries: TabLocation[]; index: number } };

export function historyTarget(tab: Tab, delta: number) {
  return tab.history?.entries[tab.history.index + delta];
}

export function navigateTab(workspace: Workspace, target: Tab, index?: number): Workspace {
  const active = workspace.tabs.find((tab) => tab.id === workspace.active);
  if (!active) return activateTab(workspace, target);
  if (index === undefined && !active.path && workspace.tabs.some((tab) => tab.path === target.path && !tab.workbook)) {
    return activateTab(workspace, workspace.tabs.find((tab) => tab.path === target.path && !tab.workbook)!);
  }
  const { history, ...location } = active;
  const { history: ignored, ...destination } = target;
  if (index === undefined && location.path === destination.path && !location.workbook) {
    const updated = history && {
      ...history,
      entries: history.entries.map((entry, at) => at === history.index ? destination : entry),
    };
    return activateTab(workspace, { ...destination, id: active.id, history: updated });
  }
  const entries = history ? history.entries.slice(0, history.index + 1) : location.path ? [location] : [];
  const next = index !== undefined && history
    ? { entries: history.entries, index }
    : { entries: [...entries, destination], index: entries.length };
  const id = workspace.tabs.some((tab) => tab !== active && tab.id === destination.id) ? active.id : destination.id;
  return { tabs: workspace.tabs.map((tab) => tab === active ? { ...destination, id, history: next } : tab), active: id };
}
export type Workspace = { tabs: Tab[]; active: string };

export function applyHomeChoice(workspace: Workspace, home: Tab): Workspace {
  const convert = (id: string) => id.replace(/^(quick|hearth)(?=:|$)/, home.id);
  const tabs = workspace.tabs.map((tab) => {
    const id = convert(tab.id);
    return id === tab.id ? tab : { ...home, id };
  });
  return { tabs: tabs.filter((tab, index) => tabs.findIndex((other) => other.id === tab.id) === index), active: convert(workspace.active) };
}

export function activateTab(workspace: Workspace, tab: Tab): Workspace {
  const existing = workspace.tabs.some(({ id }) => id === tab.id);
  return {
    tabs: existing ? workspace.tabs.map((entry) => entry.id === tab.id ? { ...tab, history: tab.history ?? entry.history } : entry) : [...workspace.tabs, tab],
    active: tab.id,
  };
}
