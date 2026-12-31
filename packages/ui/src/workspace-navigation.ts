import type { IconName } from "./icons";
import type { FileKind } from "./object-shell-model.ts";

type TabLocation = { id: string; label: string; icon: IconName; path?: string; baseView?: number; /** A list of files that no base in the vault holds. */ files?: FileKind; /** The list of the notes with this tag. */ tag?: string; workbook?: { start: number; hash: string } };
export type Tab = TabLocation & { history?: { entries: TabLocation[]; index: number } };

export function historyTarget(tab: Tab, delta: number) {
  return tab.history?.entries[tab.history.index + delta];
}

/** What a tab shows that Back can return to: a file, a list of files, or the notes with a tag. */
export const place = (tab: Pick<TabLocation, "path" | "files" | "tag">): string | undefined =>
  tab.path ?? (tab.files ? `files:${tab.files}` : tab.tag ? `tag:${tab.tag}` : undefined);

/** The page a new tab starts with. Any number of tabs may show it; another view is known by its own name. */
const HOME = /^(quick|hearth)(?=:|$)/;

export function navigateTab(workspace: Workspace, target: Tab, index?: number): Workspace {
  const active = workspace.tabs.find((tab) => tab.id === workspace.active);
  if (!active) return activateTab(workspace, target);
  if (index === undefined && !place(active)) {
    const open = workspace.tabs.find((tab) => place(tab) === place(target) && !tab.workbook);
    if (open) return activateTab(workspace, open);
  }
  if (index !== undefined && !place(target) && !HOME.test(target.id)) {
    const open = workspace.tabs.find((tab) => tab !== active && tab.id === target.id);
    if (open) return activateTab(workspace, open);
  }
  const { history, ...location } = active;
  const { history: ignored, ...destination } = target;
  if (index === undefined && place(location) === place(destination) && !location.workbook) {
    const updated = history && {
      ...history,
      entries: history.entries.map((entry, at) => at === history.index ? destination : entry),
    };
    return activateTab(workspace, { ...destination, id: active.id, history: updated });
  }
  const entries = history ? history.entries.slice(0, history.index + 1) : [location];
  const next = index !== undefined && history
    ? { entries: history.entries, index }
    : { entries: [...entries, destination], index: entries.length };
  const taken = (id: string) => workspace.tabs.some((tab) => tab !== active && tab.id === id);
  let { id } = destination;
  // A tab may still have the name of what it showed before. A view is known by
  // its own (Flake, Tasks): a file in its place must not keep that one.
  if (taken(id) && place(active) && place(destination)) id = active.id;
  for (let count = 2; taken(id); count += 1) id = `${destination.id}:${count}`;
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

/** Another file takes the place of `from` in its tab, and in that tab's history. */
export function replacePlace(workspace: Workspace, from: string, target: Tab): Workspace {
  const old = workspace.tabs.find((tab) => tab.path === from && !tab.workbook);
  if (!old) return workspace;
  const { history: ignored, ...location } = target;
  const id = workspace.tabs.some((tab) => tab !== old && tab.id === target.id) ? old.id : target.id;
  const history = old.history && { ...old.history, entries: old.history.entries.map((entry, at) => at === old.history!.index ? location : entry) };
  return { tabs: workspace.tabs.map((tab) => tab === old ? { ...location, id, history } : tab), active: workspace.active === old.id ? id : workspace.active };
}

/**
 * The file of the open tab is gone: the tab shows what came before it, or
 * closes where that is open already. Null when nothing came before it.
 */
export function leaveGone(workspace: Workspace, path: string): Workspace | null {
  const active = workspace.tabs.find((tab) => tab.id === workspace.active);
  if (!active?.history || active.path !== path) return null;
  const there = (entry: TabLocation) => entry.path !== path;
  const before = active.history.entries.slice(0, active.history.index).filter(there);
  const target = before.at(-1);
  if (!target) return null;
  const others = workspace.tabs.filter((tab) => tab !== active);
  const open = others.find((tab) => !tab.workbook && (place(target) ? place(tab) === place(target) : !HOME.test(target.id) && tab.id === target.id));
  if (open) return { tabs: others, active: open.id };
  const history = { entries: [...before, ...active.history.entries.slice(active.history.index + 1).filter(there)], index: before.length - 1 };
  return navigateTab({ ...workspace, tabs: workspace.tabs.map((tab) => tab === active ? { ...active, history } : tab) }, target, history.index);
}

/** The tab a file was opened from: the very one, or the one with the note its history names. */
export function openerOf(tabs: readonly Tab[], tab: Tab, opener: string | null): Tab | undefined {
  const before = historyTarget(tab, -1);
  return tabs.find((other) => other !== tab && other.id === opener)
    ?? (before?.path ? tabs.find((other) => other !== tab && other.path === before.path && !other.workbook) : undefined);
}

/** The tab that was closed last and is not open again, put back where it was; the list loses it and those above it. */
export function reopenTab(workspace: Workspace, closed: { tab: Tab; index: number }[]): { workspace: Workspace; tab: Tab } | null {
  for (let last = closed.pop(); last; last = closed.pop()) {
    const { tab, index } = last;
    if (workspace.tabs.some((each) => each.id === tab.id || (tab.path !== undefined && each.path === tab.path))) continue;
    const tabs = [...workspace.tabs];
    tabs.splice(index, 0, tab);
    return { workspace: { tabs, active: tab.id }, tab };
  }
  return null;
}
