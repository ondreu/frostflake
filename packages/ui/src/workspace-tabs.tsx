import { useId, useRef, type KeyboardEvent } from "react";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";

type TabLocation = { id: string; label: string; icon: IconName; path?: string; baseView?: number };
export type Tab = TabLocation & { history?: { entries: TabLocation[]; index: number } };

export function historyTarget(tab: Tab, delta: number) {
  return tab.history?.entries[tab.history.index + delta];
}

export function navigateTab(workspace: Workspace, target: Tab, index?: number): Workspace {
  const active = workspace.tabs.find((tab) => tab.id === workspace.active);
  if (!active) return activateTab(workspace, target);
  if (index === undefined && workspace.tabs.some((tab) => tab !== active && tab.id === target.id)) {
    return activateTab(workspace, target);
  }
  const { history, ...location } = active;
  const { history: ignored, ...destination } = target;
  if (index === undefined && location.path === destination.path) {
    return activateTab(workspace, { ...target, history });
  }
  const entries = history ? history.entries.slice(0, history.index + 1) : location.path ? [location] : [];
  const next = index !== undefined && history
    ? { entries: history.entries, index }
    : { entries: [...entries, destination], index: entries.length };
  const id = workspace.tabs.some((tab) => tab !== active && tab.id === destination.id) ? active.id : destination.id;
  return { tabs: workspace.tabs.map((tab) => tab === active ? { ...destination, id, history: next } : tab), active: id };
}
export const QUICK: Tab = { id: "quick", label: t("workspace.quick", "Quick access"), icon: "spark" };
export const SEARCH: Tab = { id: "search", label: t("workspace.deepSearch", "Deep search"), icon: "search" };
export const AI: Tab = { id: "ai", label: t("workspace.ai", "AI"), icon: "chat" };
/** Shared with the phone dock: Graph is a view, not a document tab. */
export const GRAPH: Tab = { id: "graph", label: t("workspace.graph", "Graph"), icon: "graph" };
export type Workspace = { tabs: Tab[]; active: string };

export function readWorkspace(key: string, home: Tab = QUICK): Workspace {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null") as Workspace | null;
    if (value?.tabs?.length && value.tabs.every((tab) => typeof tab.id === "string" && typeof tab.label === "string") &&
      value.tabs.some((tab) => tab.id === value.active)) return value;
  } catch { /* Use the default workspace. */ }
  return { tabs: [home], active: home.id };
}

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

export function closeTab(workspace: Workspace, id: string, home: Tab = QUICK): Workspace {
  const index = workspace.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return workspace;
  const tabs = workspace.tabs.filter((tab) => tab.id !== id);
  if (!tabs.length) return { tabs: [home], active: home.id };
  return { tabs, active: workspace.active === id ? tabs[Math.min(index, tabs.length - 1)].id : workspace.active };
}

export function WorkspaceTabs({ workspace, onActivate, onClose, onMove, onNew, panelId, settingsOpen }: {
  workspace: Workspace; onActivate: (tab: Tab) => void; onClose: (id: string) => void;
  onMove: (from: number, to: number) => void; onNew: () => void; panelId: string; settingsOpen?: boolean;
}) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);

  function keys(event: KeyboardEvent, index: number) {
    const { tabs } = workspace;
    const delta = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (event.key === "Delete") {
      event.preventDefault();
      onClose(tabs[index].id);
      requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus());
      return;
    }
    const target = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + delta + tabs.length) % tabs.length;
    if (!delta && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    if (event.shiftKey && delta) {
      onMove(index, target);
      return;
    }
    list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[target]?.focus();
  }

  return (
    <div className="workspace-tabs">
      <div className="workspace-tablist" role="tablist" aria-label={t("workspace.tabs", "Document tabs")} ref={list}>
        {workspace.tabs.map((tab, index) => {
          const selected = workspace.active === tab.id;
          const close = tab.id === "settings"
            ? t("workspace.closeSettingsTab", "Close tab: Settings")
            : t("workspace.closeTab", "Close {tab}", { tab: tab.label });
          return (
            <div className="workspace-tab" role="presentation" data-active={selected} key={tab.id}
              data-workspace-tab={tab.id} data-tab-path={tab.path ?? ""}
              data-tab-index={index} data-tab-total={workspace.tabs.length}
              onDragOver={(event) => { if (event.dataTransfer.types.includes("application/x-frostflake-tab")) event.preventDefault(); }}
              onDrop={(event) => {
                const moved = event.dataTransfer.getData("application/x-frostflake-tab");
                const from = workspace.tabs.findIndex((entry) => entry.id === moved);
                if (from >= 0) { event.preventDefault(); onMove(from, index); }
              }}>
              <button type="button" className="workspace-tab-label" role="tab" id={`${id}-${index}`}
                aria-selected={selected} aria-controls={selected ? settingsOpen ? `${panelId}-settings` : panelId : undefined} tabIndex={selected ? 0 : -1}
                draggable={tab.id !== "settings"} onDragStart={(event) => event.dataTransfer.setData("application/x-frostflake-tab", tab.id)}
                title={tab.path ?? tab.label} aria-keyshortcuts="Delete" onClick={() => onActivate(tab)} onKeyDown={(event) => keys(event, index)}>
                <Icon name={tab.icon} /><span>{tab.label}</span>
              </button>
              <button type="button" className="icobtn workspace-tab-close" aria-label={close} title={close}
                tabIndex={selected ? 0 : -1} onClick={() => {
                  onClose(tab.id);
                  requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus());
                }}><Icon name="x" /></button>
            </div>
          );
        })}
      </div>
      <button type="button" className="icobtn workspace-new-tab" onClick={onNew}
        title={t("workspace.newTab", "New tab")} aria-label={t("workspace.newTab", "New tab")}><Icon name="plus" /></button>
    </div>
  );
}
